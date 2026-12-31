import type { SupabaseClient } from '@supabase/supabase-js';
import { squareConfig, squareEnvironment, squareRequest, assertUsd, paymentFlowEnabled, type SquareOrder } from '@/lib/square-client';
import { getPartyDateKey, toPartyDateTimeIso } from '@/lib/party-config';
import { verifyAdmissionPos, type PosSale } from '@/lib/square-admission-pos';
import { getAdmissionPrepayments } from '@/lib/admission-prepayments';

const provider = 'family-gift-card-consent';
type Consent = { version: 1; enabled: boolean; household_id: string; gift_card_id: string; customer_id: string;
  person_ids: string[]; max_visit_cents: number; consent_text: string; consent_at: string; consent_phone: string };
type Journal = { version: 1; household_id: string; gift_card_id: string; customer_id: string; amount_cents: number; sale_id: string };
type Card = { id: string; state?: string; balance_money?: { amount?: number; currency?: string }; customer_ids?: string[] };
const checked = <T>(result: { data: T; error: unknown }) => { if (result.error) throw new Error('Saved gift card needs review. Refresh before taking another payment.'); return result.data as NonNullable<T>; };

/** Private consent records never contain a full card number. Only authenticated
 * check-in POSTs invoke this; display/read-only endpoints never charge a card. */
export async function autoPayFamilyGiftCard(admin: SupabaseClient, family: string, actor: string) {
  if (squareEnvironment() !== 'production') return { status: 'not_configured' };
  const config = squareConfig();
  const record = checked(await admin.from('webhook_log').select('payload').eq('provider', provider).eq('event_id', `${config.environment}:${family}`).maybeSingle());
  if (!record?.payload?.enabled) return { status: 'not_configured' };
  const consent = record.payload as Consent;
  if (consent.version !== 1 || consent.household_id !== family || !consent.gift_card_id?.startsWith('gftc:') || !consent.customer_id
    || !consent.person_ids?.length || !consent.consent_text || !Number.isFinite(Date.parse(consent.consent_at))
    || !Number.isSafeInteger(consent.max_visit_cents) || consent.max_visit_cents <= 0) throw new Error('Gift card consent needs owner review.');
  const day = getPartyDateKey(new Date()), next = new Date(Date.parse(`${day}T12:00:00Z`) + 86400000).toISOString().slice(0, 10);
  const recorded = checked(await admin.from('checkins').select('id,person_id,household_id,checked_in_at,price_cents,payment_status,square_order_id,square_environment')
    .eq('household_id', family).gte('checked_in_at', toPartyDateTimeIso(day, 0)).lt('checked_in_at', toPartyDateTimeIso(next, 0)).limit(31));
  if (recorded.length > 30) throw new Error('Family admission needs review.');
  const visits = await getAdmissionPrepayments(admin, recorded, config.environment);
  const due = visits.filter(v => v.payment_status === 'due' && v.price_cents > 0);
  if (!due.length) return { status: 'nothing_due' };
  if (due.some(v => !consent.person_ids.includes(v.person_id) || v.square_order_id || (v.square_environment && v.square_environment !== config.environment))) throw new Error('Saved gift card covers the consented visitors only. Ask the owner to review.');
  // The consent cap applies to the whole day, including earlier completed entry.
  const total = visits.filter(v => consent.person_ids.includes(v.person_id)).reduce((sum, v) => sum + v.price_cents, 0);
  if (!Number.isSafeInteger(total) || total > consent.max_visit_cents) throw new Error('Today’s admission exceeds the saved gift card consent.');
  if (!paymentFlowEnabled('admission_pos')) throw new Error('Saved gift card payments are currently unavailable.');
  const ids = due.map(v => v.id), amount = due.reduce((sum, v) => sum + v.price_cents, 0);
  const pending = checked(await admin.from('admission_pos_sales').select('*').eq('environment', config.environment).eq('status', 'open').overlaps('checkin_ids', ids).limit(2));
  if (pending.length > 1) throw new Error('Multiple payments need review.');
  let sale: PosSale;
  if (pending.length) {
    sale = pending[0] as PosSale;
    if (sale.order_id !== `gift:${sale.id}`) throw new Error('A Square checkout is already open. Reconcile it before using the saved gift card.');
  } else {
    sale = checked(await admin.rpc('prepare_admission_pos', { p_ids: ids, p_user: actor, p_environment: config.environment, p_location: config.locationId })) as PosSale;
    if (sale.launched_at || sale.order_id) throw new Error('Another checkout is in progress. Refresh before collecting again.');
    const claim = checked(await admin.from('admission_pos_sales').update({ launched_at: new Date().toISOString(), order_id: `gift:${sale.id}` })
      .eq('id', sale.id).eq('status', 'open').is('launched_at', null).is('order_id', null).select('*').maybeSingle());
    if (!claim) throw new Error('Another checkout is in progress. Refresh before collecting again.');
    sale = claim as PosSale;
  }
  if (sale.amount_cents !== amount || sale.location_id !== config.locationId || !sale.checkin_ids?.length
    || sale.checkin_ids.length !== ids.length || ids.some(id => !sale.checkin_ids!.includes(id))) throw new Error('Frozen gift card admission changed. Ask the owner to review.');
  const journalProvider = 'family-gift-card-payment';
  let journal = checked(await admin.from('webhook_log').select('payload').eq('provider', journalProvider).eq('event_id', sale.id).maybeSingle())?.payload as Journal | undefined;
  if (!journal) {
    const payload: Journal = { version: 1, household_id: family, gift_card_id: consent.gift_card_id, customer_id: consent.customer_id, amount_cents: amount, sale_id: sale.id };
    const inserted = await admin.from('webhook_log').insert({ provider: journalProvider, event_id: sale.id, payload });
    if (inserted.error && inserted.error.code !== '23505') throw new Error('Unable to prepare gift card payment.');
    journal = checked(await admin.from('webhook_log').select('payload').eq('provider', journalProvider).eq('event_id', sale.id).single()).payload as Journal;
  }
  if (journal.version !== 1 || journal.household_id !== family || journal.amount_cents !== amount || journal.sale_id !== sale.id
    || journal.gift_card_id !== consent.gift_card_id || journal.customer_id !== consent.customer_id) throw new Error('Gift card authorization changed. Owner review required.');
  const { order } = await squareRequest<{ order: SquareOrder }>('/v2/orders', 'POST', {
    idempotency_key: `fg-order:${sale.id}`, order: { location_id: config.locationId, customer_id: journal.customer_id, reference_id: sale.id,
      line_items: [{ name: 'Open Play admission', quantity: '1', note: `LW admission ${sale.id}`, base_price_money: { amount, currency: 'USD' } }] },
  });
  if (!order.id || order.location_id !== config.locationId) throw new Error('Gift card order needs review.');
  assertUsd(order.total_money, amount);
  // A previous request may have charged successfully before its response was lost.
  if (!order.tenders?.length) {
    const { gift_card: card } = await squareRequest<{ gift_card: Card }>(`/v2/gift-cards/${encodeURIComponent(journal.gift_card_id)}`);
    if (card.id !== journal.gift_card_id || card.state !== 'ACTIVE' || !card.customer_ids?.includes(journal.customer_id)
      || card.balance_money?.currency !== 'USD' || !Number.isSafeInteger(card.balance_money.amount)) throw new Error('Saved gift card is not available.');
    if (card.balance_money.amount! < amount) throw new Error('Saved gift card balance is too low. No new payment was taken.');
    const { payment } = await squareRequest<{ payment: { id: string; status?: string; order_id?: string } }>('/v2/payments', 'POST', {
      idempotency_key: `fg-pay:${sale.id}`, source_id: journal.gift_card_id, customer_id: journal.customer_id,
      location_id: config.locationId, order_id: order.id, amount_money: { amount, currency: 'USD' }, autocomplete: true, note: `LW admission ${sale.id}`,
    });
    if (!payment.id || payment.status !== 'COMPLETED' || payment.order_id !== order.id) throw new Error('Gift card payment needs review. Do not pay again.');
  }
  await verifyAdmissionPos(admin, sale, order.id);
  return { status: 'paid', amount_cents: amount, order_id: order.id };
}

/** An uncertain provider response must not turn a saved check-in into a request
 * to collect again. Keep the frozen sale for safe reconciliation/retry. */
export async function autoPayAfterCheckin(admin: SupabaseClient, family: string, actor: string) {
  try { return await autoPayFamilyGiftCard(admin, family, actor); }
  catch { return { status: 'review', message: 'Check-in saved. Saved gift card payment needs review; do not collect another payment until reconciled.' }; }
}
