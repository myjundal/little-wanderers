import { autoPayAfterCheckin } from '@/lib/family-gift-card';
import { checkInFamily } from '@/lib/family-checkin';
import { readInfantSiblingAdmission } from '@/lib/infant-sibling-admission';
import { squareEnvironment } from '@/lib/square-client';
import { reconcileOpenPlayPayments } from '@/lib/soft-opening-payments';
import { requireStaffContext } from '@/lib/authz';
import { WAIVER_VERSION } from '@/lib/waiver-content';
import { isUuid } from '@/lib/open-play-reservations';

export async function POST(req: Request) {
  const context = await requireStaffContext();
  if (!context.ok) return context.response;
  const body = await req.json().catch(() => null);
  if (body?.person_ids !== undefined) {
    if (body.person_id !== undefined) return Response.json({ ok: false, error: 'Choose one check-in format.' }, { status: 400 });
    if (body.payment_method !== undefined && body.payment_method !== 'cash') return Response.json({ ok: false, error: 'Invalid check-in payment method.' }, { status: 400 });
    return checkInFamily(context, body.person_ids, body.source, { paymentMethod: body.payment_method });
  }
  if (!isUuid(String(body?.person_id ?? ''))) return Response.json({ ok: false, error: 'A valid person_id is required.' }, { status: 400 });
  const person = await context.admin.from('people').select('household_id').eq('id',body.person_id).maybeSingle();
  if (person.error) return Response.json({ok:false,error:'Unable to verify admission payment.'},{status:503});
  if (person.data) { try { await reconcileOpenPlayPayments(context.admin,person.data.household_id, { allowPending: true }); } catch { return Response.json({ok:false,error:'Online admission payment needs review before check-in. Please verify it before collecting payment.'},{status:503}); } }
  // A QR identifies one person. Ignore caller-provided prices, headcounts and audit identity.
  const { data, error } = await context.admin.rpc('checkin_person', {
    p_person_id: body.person_id, p_staff_user_id: context.user.id, p_staff_role: context.role,
    p_source: body.source === 'staff_manual' ? 'staff_manual' : 'qr', p_waiver_version: WAIVER_VERSION,
  });
  if (error) return Response.json({ ok: false, error: 'Unable to record check-in. Please try again.' }, { status: 503 });
  if (data?.ok && data.checkin_id) {
    const saved = await context.admin.from('checkins').select('price_cents,payment_status').eq('id',data.checkin_id).single();
    if (saved.error) return Response.json({ok:false,error:'Check-in saved. Refresh before collecting payment.'},{status:503});
    data.price_cents = saved.data.price_cents;
    data.payment_status = saved.data.payment_status;
    try {
      const pricing = await readInfantSiblingAdmission(context.admin, [data.checkin_id], squareEnvironment());
      const priced = pricing.priced.find(row => row.id === data.checkin_id);
      if (priced) {
        if (priced.founding_membership_applied) {
          const corrected = await context.admin.from('checkins').update({ price_cents: 0, payment_status: 'covered', membership_applied: true })
            .eq('id', data.checkin_id).eq('payment_status', 'due').is('square_order_id', null).select('id');
          if (corrected.error || !corrected.data?.length) throw new Error('Membership check-in needs refresh.');
          data.membership_applied = true;
        }
        if (!priced.admission_credit_applied && !priced.founding_membership_applied && (priced.price_cents !== saved.data.price_cents || priced.payment_status !== saved.data.payment_status)) {
          const corrected = await context.admin.from('checkins').update({ price_cents: priced.price_cents, payment_status: priced.payment_status })
            .eq('id', data.checkin_id).eq('payment_status', 'due').eq('price_cents', saved.data.price_cents).is('square_order_id', null).select('id');
          if (corrected.error || !corrected.data?.length) throw new Error('Admission price changed. Refresh first.');
        }
        data.price_cents = priced.price_cents; data.payment_status = priced.payment_status; data.infant_sibling_free = priced.infant_sibling_free;
      }
    } catch { return Response.json({ok:false,error:'Check-in saved. Refresh admission status before collecting payment.'},{status:503}); }
  }
  if (data?.ok && person.data?.household_id) {
    data.gift_card_payment = await autoPayAfterCheckin(context.admin, person.data.household_id, context.user.id);
    if (data.gift_card_payment.status === 'paid' && data.payment_status === 'due') data.payment_status = 'paid';
  }
  const status = data?.ok ? 200 : data?.code === 'not_found' ? 404 : data?.code === 'forbidden' ? 403 : 409;
  return Response.json(data, { status });
}
