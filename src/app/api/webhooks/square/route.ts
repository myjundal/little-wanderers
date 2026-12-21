import { isPosMembershipOrder, syncPosMembership } from '@/lib/pos-memberships';
// ./src/app/api/webhooks/square/route.ts
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

import { reconcilePartyCheckout, partyCheckoutFromBooking } from '@/lib/party-deposit';
import { NextRequest } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { verifySquareWebhook } from '@/lib/square-webhook';
import { verifyOpenPlayPayment, type OpenPlayPayment } from '@/lib/soft-opening-payments';
import { verifySeriesPayment, type SeriesSale } from '@/lib/class-series-payments';
import { squareEnvironment } from '@/lib/square-client';
import { getLatestHouseholdIdForUser } from '@/lib/households';
import { syncFoundingSubscription } from '@/lib/founding-square';
import { waitUntil } from '@vercel/functions';
import { sendDueMembershipNotifications } from '@/lib/membership-notifications';
import { reconcileAdmissionEmailInvoice } from '@/lib/admission-email-invoices';
import { reconcileFinalPartyInvoiceEvent } from '@/lib/party-final-invoices';
import { verifyAdmissionPos, type PosSale } from '@/lib/square-admission-pos';
import { squareRequest, type SquareOrder } from '@/lib/square-client';
import { reconcileClassCheckout, type ClassCheckout } from '@/lib/class-checkout';
import { verifyClassCounterPos } from '@/lib/class-counter-pos';
import { isGiftCardPayment, notifyGiftCardRedemption, notifyGiftCardOrder } from '@/lib/gift-card-notifications';

const SUPA = () =>
  createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );

export async function POST(req: NextRequest) {
  // Read raw body FIRST (signature is over raw text)
  const raw = await req.text();

  const notificationUrl = process.env.SQUARE_WEBHOOK_URL?.trim() || req.url;
  const sigOk = verifySquareWebhook(raw, req.headers.get('x-square-hmacsha256-signature'), process.env.SQUARE_WEBHOOK_SIGNATURE_KEY, notificationUrl);
  if (!sigOk) return new Response('invalid signature', { status: 401 });

  let payload;
  try { payload = JSON.parse(raw); } catch { return new Response('invalid JSON', { status: 400 }); }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return new Response('invalid event', { status: 400 });
  const supa = SUPA();

  // Reconcile founding subscriptions before the legacy receipt log. A database failure
  // must remain retryable, and provider state makes duplicate/out-of-order events safe.
  const foundingSubscriptionId = payload?.data?.object?.subscription?.id ?? payload?.data?.object?.invoice?.subscription_id;
  if (typeof foundingSubscriptionId === 'string') {
    try {
      if (await syncFoundingSubscription(supa, foundingSubscriptionId)) return new Response('ok', { status: 200 });
    } catch { return new Response('membership reconciliation pending', { status: 503 }); }
  }

  const eventType = payload?.type ?? '';
  // Gift-card activity events also cover purchases made on Square's hosted
  // eGift page. Use the same order key as payment events to send only once.
  if (eventType === 'gift_card.activity.created') {
    const activity = payload?.data?.object?.gift_card_activity;
    if (activity?.type === 'REDEEM' && activity.redeem_activity_details?.payment_id) {
      try { await notifyGiftCardRedemption(supa, activity.redeem_activity_details.payment_id); }
      catch { return new Response('Gift card payment verification pending', { status: 503 }); }
    }
    const details = activity?.type === 'ACTIVATE' ? activity.activate_activity_details : activity?.type === 'LOAD' ? activity.load_activity_details : null;
    if (details?.order_id) {
      try {
        const { order } = await squareRequest<{ order: SquareOrder }>(`/v2/orders/${encodeURIComponent(details.order_id)}`);
        if (order.id !== details.order_id) throw new Error('Gift card order mismatch');
        await notifyGiftCardOrder(supa, order);
      } catch { return new Response('Gift card notification pending', { status: 503 }); }
    }
    return new Response('Gift card activity received', { status: 200 });
  }
  if (eventType.startsWith('invoice.') && payload?.data?.object?.invoice) {
    try { if (await reconcileFinalPartyInvoiceEvent(supa,payload.data.object.invoice)) return new Response('Final party invoice verified',{status:200}); }
    catch { return new Response('Final party invoice verification pending',{status:503}); }
  }
  const admissionInvoiceOrder = payload?.data?.object?.invoice?.order_id;
  if (eventType.startsWith('invoice.') && typeof admissionInvoiceOrder === 'string') {
    const sale = await supa.from('admission_pos_sales').select('*').eq('environment',squareEnvironment()).eq('order_id',admissionInvoiceOrder).maybeSingle();
    if (sale.error) return new Response('Admission invoice lookup pending',{status:503});
    if (sale.data) {
      try {
        const invoice = await reconcileAdmissionEmailInvoice(supa,sale.data as PosSale);
        if (invoice) return new Response('Admission invoice verified',{status:200});
      } catch { return new Response('Admission invoice verification pending',{status:503}); }
    }
  }
  const partyInvoiceId = payload?.data?.object?.invoice?.id;
  if (typeof partyInvoiceId === 'string' && eventType.startsWith('invoice.')) {
    const party = await supa.from('party_bookings').select('*').eq('square_environment', squareEnvironment()).eq('square_invoice_id', partyInvoiceId).maybeSingle();
    if (party.error) return new Response('Party invoice lookup pending', { status: 503 });
    if (party.data) {
      try { await reconcilePartyCheckout(supa, partyCheckoutFromBooking(party.data)); return new Response('Party invoice verified', { status: 200 }); }
      catch { return new Response('Party invoice verification pending', { status: 503 }); }
    }
  }
  // The installed staff app can be suspended while Square returns to Safari.
  // Settle the admission on the server independently of either browser session.
  // Run before event logging so failed verification remains retryable by Square.
  const posPayment = payload?.data?.object?.payment;
  if (['payment.created', 'payment.updated'].includes(eventType) && posPayment?.status === 'COMPLETED' && posPayment.order_id) {
    const complete = async (message: string) => {
      if (posPayment.id && isGiftCardPayment(posPayment)) await notifyGiftCardRedemption(supa, posPayment.id);
      return new Response(message, { status: 200 });
    };
    try {
      let reference = typeof posPayment.note === 'string' ? posPayment.note : '';
      if (!reference.startsWith('LW admission ') && !reference.startsWith('LW class ')) {
        const { order } = await squareRequest<{ order: SquareOrder }>(`/v2/orders/${encodeURIComponent(posPayment.order_id)}`);
        if (order.id !== posPayment.order_id) throw new Error('Payment order mismatch');
        await notifyGiftCardOrder(supa, order);
        if (isPosMembershipOrder(order)) { await syncPosMembership(supa, order.id); return await complete('Membership payment verified'); }
        reference = order.line_items?.find(item => item.note?.startsWith('LW admission ') || item.note?.startsWith('LW class '))?.note ?? '';
      }
      const classMatch = /^LW class ([0-9a-f-]{36})$/i.exec(reference);
      if (classMatch) {
        const sale = await supa.from('square_checkout_attempts').select('*').eq('id',classMatch[1]).eq('kind','class').eq('environment',squareEnvironment()).maybeSingle();
        if (sale.error || !sale.data?.payload?.counter_pos) throw new Error('Class counter payment not found');
        await verifyClassCounterPos(supa,sale.data as ClassCheckout,posPayment.order_id);
        return await complete('Class counter payment verified');
      }
      const match = /^LW admission ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(reference);
      if (match) {
        const { data: sale, error } = await supa.from('admission_pos_sales').select('*')
          .eq('id', match[1]).eq('environment', squareEnvironment()).maybeSingle();
        if (error) throw error;
        if (sale) {
          try {
            if (sale.order_id===posPayment.order_id) {
              const invoice = await reconcileAdmissionEmailInvoice(supa,sale as PosSale);
              if (invoice) return await complete('Admission invoice verified');
            }
            await verifyAdmissionPos(supa, sale as PosSale, posPayment.order_id);
          }
          catch (error) {
            // Staff can replace the launched admission item with a membership in Square.
            // The provider-verified catalog receipt then covers entry instead.
            const membership = await syncPosMembership(supa, posPayment.order_id);
            if (membership.status === 'not_membership') throw error;
            return await complete('Membership payment verified');
          }
          return await complete('Admission payment verified');
        }
      }
      await complete('Square payment verified');
    } catch { return new Response('Admission receipt verification pending', { status: 503 }); }
  }
  if (['payment.created', 'payment.updated', 'invoice.payment_made'].includes(eventType)) {
    const eventOrder = payload?.data?.object?.payment?.order_id ?? payload?.data?.object?.invoice?.order_id;
    if (eventOrder) {
      const party = await supa.from('party_bookings').select('*').eq('square_environment', squareEnvironment()).eq('square_order_id', eventOrder).maybeSingle();
      if (party.error) return new Response('Party checkout lookup pending', { status: 503 });
      if (party.data) {
        try { await reconcilePartyCheckout(supa, partyCheckoutFromBooking(party.data)); return new Response('Party deposit verified', { status: 200 }); }
        catch { return new Response('Party deposit verification pending', { status: 503 }); }
      }
      const { data: checkout, error: checkoutError } = await supa.from('square_checkout_attempts').select('*')
        .eq('kind', 'class').eq('environment', squareEnvironment()).eq('order_id', eventOrder).maybeSingle();
      if (checkoutError) return new Response('Class checkout lookup pending', { status: 503 });
      if (checkout) {
        try {
          await reconcileClassCheckout(supa, checkout as ClassCheckout);
          return new Response('Class checkout verified', { status: 200 });
        } catch { return new Response('Class checkout verification pending', { status: 503 }); }
      }
      const {data: visit, error: visitError} = await supa.from('open_play_reservations').select('*').eq('payment_environment',squareEnvironment()).eq('square_order_id',eventOrder).maybeSingle();
      if (visitError) return new Response('Reservation payment lookup pending',{status:503});
      if (visit) { try { await verifyOpenPlayPayment(supa,visit as OpenPlayPayment); return new Response('Reservation payment verified',{status:200}); } catch { return new Response('Reservation payment verification pending',{status:503}); } }

      const { data: classSale, error: classSaleError } = await supa.from('class_series_sales').select('*').eq('environment', squareEnvironment()).eq('square_order_id', eventOrder).maybeSingle();
      if (classSaleError) return new Response('Unable to find class payment', { status: 500 });
      if (classSale) {
        try {
          await verifySeriesPayment(supa, classSale as SeriesSale);
          return new Response('class payment verified', { status: 200 });
        } catch { return new Response('Class payment verification pending', { status: 500 }); }
      }
    }
  }

  // -------- idempotency guard --------
  const eventId: string | null =
    payload?.event_id ?? payload?.id ?? payload?.data?.id ?? null;

  if (eventId) {
    const { error: logError } = await supa.from('webhook_log').insert({
      provider: 'square',
      event_id: eventId,
      payload,
    });

    if (logError) {
      if (logError.code === '23505' || logError.message.toLowerCase().includes('duplicate')) {
        return new Response('duplicate', { status: 200 });
      }

      return new Response(logError.message, { status: 500 });
    }
  } else {
    // no event id → still log without unique guard
    await supa.from('webhook_log').insert({
      provider: 'square',
      payload,
    });
  }

  // -------- route events --------
  const type: string = payload?.type ?? payload?.event_type ?? '';
  const sub = payload?.data?.object?.subscription ?? null;
  const payment = payload?.data?.object?.payment ?? null;
  const customerId: string | null =
    payload?.data?.object?.customer?.id ??
    sub?.customer_id ??
    null;

  // resolve household via square_customers mapping
  let householdId: string | null = null;
  if (customerId) {
    const { data: mapRows, error: mapErr } = await supa
      .from('square_customers')
      .select('household_id')
      .eq('square_customer_id', customerId)
      .limit(1);

    if (!mapErr && mapRows && mapRows.length > 0) {
      householdId = mapRows[0].household_id;
    }
  }

  // If we still don't know household, try a best-effort email match (optional fallback)
  if (!householdId) {
    const email: string | undefined =
      payload?.data?.object?.customer?.email_address ??
      payload?.data?.object?.buyer_email_address ??
      undefined;
    if (email) {
      // find user by email, then their latest household
      const { data: users } = await supa
        .from('auth.users') /* only works with service role + PG schema exposed */
        .select('id')
        .ilike('email', email)
        .limit(1);

      const userId = users?.[0]?.id ?? null;
      if (userId) {
        householdId = await getLatestHouseholdIdForUser(supa, userId);
      }
    }
  }

  // ---- subscription updates → household-level membership upsert ----
  if (type.includes('subscription.updated') && householdId) {
    const renewsAt: string | undefined = sub?.charged_through_date;

    await supa.from('memberships').upsert(
      {
        household_id: householdId,
        square_subscription_id: sub?.id ?? null,
        square_environment: squareEnvironment(),
        renews_at: renewsAt ? new Date(renewsAt).toISOString() : null,
      },
      { onConflict: 'household_id' }
    );
    waitUntil(sendDueMembershipNotifications(supa).catch(() => null));
  }

  // ---- one-time payment completed → passes issue (stub) ----
  if (type.includes('payment.updated') && payment?.status === 'COMPLETED' && householdId) {
    // TODO:
    // - read order line items from payload?.data?.object?.order_id (you may need to fetch order by id)
    // - if item is '5-Pack', increment passes for household
  }

  return new Response('ok', { status: 200 });
}
