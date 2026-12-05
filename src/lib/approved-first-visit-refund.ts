import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { squareConfig, squareRequest, assertUsd } from '@/lib/square-client';

type Money = { amount: number; currency: string };
type Refund = { id: string; payment_id: string; status: string; amount_money: Money; reason?: string };
type Approval = { version: number; environment: string; household_id: string; enrollment_id: string; order_id: string; payment_id: string; amount_cents: number; visit_date: string; expected_card_last4?: string; reason: string };
const ownerId = '5054a175-2ba6-4023-a289-a9b0635ccc5f';
const day = (value: string) => new Date(value).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

/** A durable owner approval names one existing first-visit payment and amount.
 * Pending enrollments and waived/prepaid check-ins can retain a real payment;
 * verify it independently and leave the original visit and membership intact. */
export async function previewApprovedFirstVisitRefund(admin: SupabaseClient, authorizationId: string) {
  const cfg = squareConfig();
  if (cfg.environment !== 'production') throw Error('Production only.');
  const approval = await admin.from('membership_events').select('*').eq('id', authorizationId).single();
  if (approval.error || approval.data?.action !== 'first_visit_refund_authorization' || approval.data.created_by_user_id !== ownerId || approval.data.created_by_role !== 'owner') throw Error('Owner refund authorization required.');
  const a = JSON.parse(approval.data.notes) as Approval;
  if (a.version !== 1 || a.environment !== 'production' || a.household_id !== approval.data.household_id || !a.enrollment_id || !a.order_id || !a.payment_id || !/^\d{4}-\d{2}-\d{2}$/.test(a.visit_date) || !Number.isSafeInteger(a.amount_cents) || a.amount_cents <= 0 || !a.reason?.trim()) throw Error('Invalid refund authorization.');
  const enrollment = await admin.from('founding_memberships').select('*').eq('id', a.enrollment_id).single();
  const m = enrollment.data;
  if (enrollment.error || !m || m.household_id !== a.household_id || m.environment !== 'production' || !['pending', 'active', 'scheduled'].includes(m.status) || !m.square_card_id || !m.child_ids?.length || !Number.isFinite(Date.parse(m.consent_at))) throw Error('Verify the enrolled family.');
  const [linked, reservations, history] = await Promise.all([
    admin.from('checkins').select('*').eq('square_order_id', a.order_id),
    admin.from('open_play_reservations').select('id,household_id,amount_cents,payment_status,payment_environment,slot:open_play_reservation_slots(starts_at)').eq('square_order_id', a.order_id),
    admin.from('checkins').select('id,household_id,person_id,checked_in_at').in('person_id', m.child_ids).eq('household_id', a.household_id).order('checked_in_at').limit(1),
  ]);
  if (linked.error || reservations.error || history.error || !history.data?.length || day(history.data[0].checked_in_at) !== a.visit_date) throw Error('Verify the first enrolled-child visit.');
  const visits = linked.data ?? [], bookings = reservations.data ?? [];
  if (!visits.some(v => m.child_ids.includes(v.person_id)) || visits.some(v => v.household_id !== a.household_id || v.square_environment !== 'production' || !['paid', 'covered', 'prepaid'].includes(v.payment_status) || !Number.isSafeInteger(v.price_cents) || v.price_cents < 0 || day(v.checked_in_at) !== a.visit_date) || bookings.some(b => b.household_id !== a.household_id || b.payment_environment !== 'production')) throw Error('Receipt belongs to another visit or family.');
  const quoted = visits.reduce((sum, v) => sum + v.price_cents, 0);
  const prepaid = bookings.filter(b => b.payment_status === 'paid').reduce((sum, b) => sum + b.amount_cents, 0);
  if (quoted !== a.amount_cents && !(quoted === 0 && prepaid === a.amount_cents)) throw Error('Admission allocation changed.');
  const { order } = await squareRequest<{ order: { id: string; location_id: string; total_money: Money; total_tip_money?: Money; tenders?: { payment_id?: string }[] } }>(`/v2/orders/${encodeURIComponent(a.order_id)}`);
  if (order.id !== a.order_id || order.location_id !== cfg.locationId || order.tenders?.length !== 1 || order.tenders[0].payment_id !== a.payment_id || (order.total_tip_money?.amount ?? 0) !== 0) throw Error('Verify the approved original payment.');
  const { payment } = await squareRequest<{ payment: { id: string; order_id: string; location_id: string; status: string; source_type: string; amount_money: Money; total_money?: Money; tip_money?: Money; refunded_money?: Money; refund_ids?: string[]; created_at: string; card_details?: { card?: { card_brand?: string; last_4?: string } } } }>(`/v2/payments/${encodeURIComponent(a.payment_id)}`);
  if (payment.id !== a.payment_id || payment.order_id !== a.order_id || payment.location_id !== cfg.locationId || payment.status !== 'COMPLETED' || payment.source_type !== 'CARD' || (payment.tip_money?.amount ?? 0) !== 0 || !payment.created_at || day(payment.created_at) !== a.visit_date || Date.parse(payment.created_at) > Date.parse(m.consent_at) || payment.amount_money.amount < a.amount_cents || !Number.isSafeInteger(payment.amount_money.amount)) throw Error('Verify the completed first-visit card payment.');
  assertUsd(payment.amount_money, payment.amount_money.amount);
  assertUsd(order.total_money, payment.amount_money.amount);
  if (payment.total_money) assertUsd(payment.total_money, payment.amount_money.amount);
  if (a.expected_card_last4 && payment.card_details?.card?.last_4 !== a.expected_card_last4) throw Error('Approved payment card differs.');
  const digest = createHash('sha256').update(`first-visit-refund-v1:production:${a.household_id}:${a.payment_id}`).digest('hex');
  const key = 'lw-first-' + digest.slice(0, 32);
  const eventId = `${digest.slice(0,8)}-${digest.slice(8,12)}-5${digest.slice(13,16)}-8${digest.slice(17,20)}-${digest.slice(20,32)}`;
  const reason = `First visit admission refund: ${a.household_id}`;
  let existing: Refund | null = null;
  if ((payment.refund_ids?.length ?? 0) > 30) throw Error('Review refund history.');
  for (const id of payment.refund_ids ?? []) {
    const { refund } = await squareRequest<{ refund: Refund }>(`/v2/refunds/${encodeURIComponent(id)}`);
    if (!refund || refund.id !== id || refund.payment_id !== payment.id || refund.reason !== reason || !['PENDING', 'COMPLETED'].includes(refund.status) || existing) throw Error('Review an existing refund.');
    assertUsd(refund.amount_money, a.amount_cents);
    existing = refund;
  }
  const refunded = payment.refunded_money?.amount ?? 0;
  if (!Number.isSafeInteger(refunded) || refunded < 0 || (refunded > 0 && (!existing || refunded !== a.amount_cents))) throw Error('This payment has another refund.');
  const snapshot = { version: 2, authorization_id: authorizationId, authorization_hash: createHash('sha256').update(approval.data.notes).digest('hex'), environment: 'production', household_id: a.household_id, enrollment_id: a.enrollment_id, order_id: a.order_id, payment_id: a.payment_id, amount_cents: a.amount_cents, checkin_ids: visits.map(v => v.id).sort(), idempotency_key: key };
  return { a, payment, existing, key, eventId, reason, snapshot };
}

export async function refundApprovedFirstVisit(admin: SupabaseClient, authorizationId: string) {
  const p = await previewApprovedFirstVisitRefund(admin, authorizationId);
  const read = async () => {
    const r = await admin.from('membership_events').select('notes').eq('id', p.eventId).maybeSingle();
    if (r.error) throw Error('Unable to verify refund audit.');
    if (!r.data) return null;
    const prior = JSON.parse(r.data.notes);
    if (JSON.stringify(prior.request) !== JSON.stringify(p.snapshot)) throw Error('Frozen refund changed.');
    return prior;
  };
  if (!await read()) {
    const r = await admin.from('membership_events').insert({ id: p.eventId, household_id: p.a.household_id, action: 'admission_membership_refund', created_by_user_id: ownerId, created_by_role: 'owner', notes: JSON.stringify({ request: p.snapshot, state: 'requested' }) });
    if (r.error && r.error.code !== '23505') throw Error('Unable to save refund authorization.');
    if (!await read()) throw Error('Refund audit missing.');
  }
  const refund = p.existing ?? (await squareRequest<{ refund: Refund }>('/v2/refunds', 'POST', { idempotency_key: p.key, payment_id: p.a.payment_id, amount_money: { amount: p.a.amount_cents, currency: 'USD' }, reason: p.reason })).refund;
  if (!refund?.id || refund.payment_id !== p.a.payment_id || !['PENDING', 'COMPLETED'].includes(refund.status)) throw Error('Verify refund before retrying.');
  assertUsd(refund.amount_money, p.a.amount_cents);
  const saved = await admin.from('membership_events').update({ notes: JSON.stringify({ request: p.snapshot, state: 'accepted', refund_id: refund.id, status: refund.status, checked_at: new Date().toISOString() }) }).eq('id', p.eventId).select('id');
  return { refund_id: refund.id, payment_id: p.a.payment_id, amount_cents: p.a.amount_cents, status: refund.status, audit_saved: !saved.error && saved.data?.length === 1 };
}
