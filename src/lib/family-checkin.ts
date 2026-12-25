import { autoPayAfterCheckin } from '@/lib/family-gift-card';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isUuid } from '@/lib/open-play-reservations';
import { reconcileOpenPlayPayments } from '@/lib/soft-opening-payments';
import { readInfantSiblingAdmission } from '@/lib/infant-sibling-admission';
import { squareEnvironment } from '@/lib/square-client';
import { WAIVER_VERSION } from '@/lib/waiver-content';

type Context = { admin: SupabaseClient; user: { id: string }; role: string | null };
type Entry = { person_id: string; ok?: boolean; code?: string; error?: string; checkin_id?: string; price_cents?: number; payment_status?: string; membership_applied?: boolean; infant_sibling_free?: boolean };

/** One authenticated request and one payment/price review per family. Each
 * person still commits through the existing waiver, capacity and duplicate RPC.
 */
export async function checkInFamily(context: Context, ids: unknown, source: unknown, { paymentMethod }: { paymentMethod?: 'cash' } = {}) {
  if (!Array.isArray(ids) || !ids.length || ids.length > 30 || new Set(ids).size !== ids.length
    || ids.some(id => typeof id !== 'string' || !isUuid(id))) {
    return Response.json({ ok: false, error: 'Choose up to 30 distinct visitors from one family.' }, { status: 400 });
  }
  const selected = await context.admin.from('people').select('id,household_id').in('id', ids);
  if (selected.error) return Response.json({ ok: false, error: 'Unable to verify the selected family.' }, { status: 503 });
  if (selected.data?.length !== ids.length) return Response.json({ ok: false, code: 'not_found', error: 'A selected visitor was not found.' }, { status: 404 });
  const families = [...new Set<string>(selected.data.map(person => person.household_id))];
  if (families.length !== 1 || !families[0]) return Response.json({ ok: false, error: 'Choose visitors from one family.' }, { status: 400 });
  try { await reconcileOpenPlayPayments(context.admin, families[0], { allowPending: true }); }
  catch { return Response.json({ ok: false, error: 'Online admission payment needs review before check-in. Please verify it before collecting payment.' }, { status: 503 }); }

  const results: Entry[] = [];
  let failure: { status: number; code?: string; error: string } | null = null;
  for (const id of ids) {
    const { data, error } = await context.admin.rpc('checkin_person', {
      p_person_id: id, p_staff_user_id: context.user.id, p_staff_role: context.role,
      p_source: source === 'staff_manual' ? 'staff_manual' : 'qr', p_waiver_version: WAIVER_VERSION,
    });
    if (error || !data) { failure = { status: 503, error: 'Unable to record check-in. Refresh before retrying remaining visitors.' }; break; }
    const entry = { ...data, person_id: id } as Entry;
    results.push(entry);
    if (!entry.ok && entry.code !== 'already_checked_in') {
      failure = { status: entry.code === 'not_found' ? 404 : entry.code === 'forbidden' ? 403 : 409,
        code: entry.code, error: entry.error || 'Unable to record check-in. Refresh before retrying remaining visitors.' };
      break;
    }
  }
  const successful = results.filter(entry => entry.ok && entry.checkin_id);
  if (successful.length) {
    try {
      const pricing = await readInfantSiblingAdmission(context.admin, successful.map(entry => entry.checkin_id!), squareEnvironment());
      if (pricing.householdId !== families[0]) throw new Error('Family changed during check-in.');
      for (const entry of successful) {
        const saved = pricing.visits.find(row => row.id === entry.checkin_id);
        const priced = pricing.priced.find(row => row.id === entry.checkin_id);
        if (!saved || !priced) throw new Error('Check-in needs refresh.');
        if (priced.admission_credit_applied) {
          // The credit journal already persisted this prepaid check-in.
        } else if (priced.founding_membership_applied) {
          const corrected = await context.admin.from('checkins').update({ price_cents: 0, payment_status: 'covered', membership_applied: true })
            .eq('id', entry.checkin_id).eq('payment_status', 'due').is('square_order_id', null).select('id');
          if (corrected.error || !corrected.data?.length) throw new Error('Membership check-in needs refresh.');
          entry.membership_applied = true;
        } else if (priced.price_cents !== saved.price_cents || priced.payment_status !== saved.payment_status) {
          const corrected = await context.admin.from('checkins').update({ price_cents: priced.price_cents, payment_status: priced.payment_status })
            .eq('id', entry.checkin_id).eq('payment_status', 'due').eq('price_cents', saved.price_cents).is('square_order_id', null).select('id');
          if (corrected.error || !corrected.data?.length) throw new Error('Admission price changed. Refresh first.');
        }
        entry.price_cents = priced.price_cents; entry.payment_status = priced.payment_status; entry.infant_sibling_free = priced.infant_sibling_free;
      }
    } catch { return Response.json({ ok: false, results, error: 'Check-in saved. Refresh admission status before collecting payment.' }, { status: 503 }); }
  }
  let giftCardPayment;
  if (!failure && successful.length && paymentMethod !== 'cash') {
    giftCardPayment = await autoPayAfterCheckin(context.admin, families[0], context.user.id);
    if (giftCardPayment.status === 'paid') for (const entry of successful) {
      if (entry.payment_status === 'due' && (entry.price_cents ?? 0) > 0) entry.payment_status = 'paid';
    }
  }
  return failure ? Response.json({ ok: false, results, code: failure.code, error: failure.error }, { status: failure.status })
    : Response.json({ ok: true, results, gift_card_payment: giftCardPayment });
}
