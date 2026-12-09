import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { squareConfig, squareRequest, assertUsd } from '@/lib/square-client';

type Money = { amount: number; currency: string };
type Refund = { id: string; payment_id: string; status: string; amount_money: Money; reason?: string };
type Approval = { version: number; environment: string; household_id: string; enrollment_id: string; order_id: string; payment_id: string; amount_cents: number; visit_date: string; expected_card_last4?: string; reason: string;
  scope?: 'latest_paid_pre_enrollment_visit'; receipt_household_id?: string; receipt_child_ids?: string[]; reconciliation_event_id?: string };
const ownerId = '5054a175-2ba6-4023-a289-a9b0635ccc5f';
const day = (value: string) => new Date(value).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

/** Directory aliases alone never authorize refunds. Require the owner's existing
 * child reconciliation and matching child identity for an older receipt. */
async function approvedReceiptChildren(admin: SupabaseClient, a: Approval, m: { child_ids: string[]; square_subscription_id?: string; status: string }) {
  const ids = a.receipt_child_ids;
  if (a.scope !== 'latest_paid_pre_enrollment_visit' || !a.receipt_household_id || !Array.isArray(ids) || !ids.length || ids.length > 20 || ids.some(id => typeof id !== 'string' || !id) || new Set(ids).size !== ids.length || m.status !== 'active' || !m.square_subscription_id) throw Error('Verify the approved goodwill receipt and active membership.');
  if (a.receipt_household_id === a.household_id) {
    if (ids.some(id => !m.child_ids.includes(id))) throw Error('Receipt child is not enrolled.');
    return ids;
  }
  if (!a.reconciliation_event_id) throw Error('Owner child reconciliation required.');
  const [alias, event, children] = await Promise.all([
    admin.from('staff_family_search_aliases').select('canonical_household_id').eq('alias_household_id', a.receipt_household_id).single(),
    admin.from('membership_events').select('*').eq('id', a.reconciliation_event_id).single(),
    admin.from('people').select('id,household_id,role,first_name,birthdate').in('id', [...ids, ...m.child_ids]),
  ]);
  if (alias.error || alias.data?.canonical_household_id !== a.household_id || event.error || event.data?.household_id !== a.household_id || event.data?.created_by_user_id !== ownerId || event.data?.created_by_role !== 'owner' || event.data?.action !== 'membership_admission_reconciliation' || children.error) throw Error('Verify the owner-approved family reconciliation.');
  const link = JSON.parse(event.data.notes);
  if (link.version !== 1 || link.source !== a.receipt_household_id || link.target !== a.household_id || link.enrollment_id !== a.enrollment_id || !Array.isArray(link.mapping)) throw Error('Child reconciliation differs from the approved receipt.');
  const targets = new Set<string>();
  for (const id of ids) {
    const matches = link.mapping.filter((row: { old?: string; next?: string; child?: boolean }) => row.old === id && row.child === true && m.child_ids.includes(row.next ?? ''));
    if (matches.length !== 1 || targets.has(matches[0].next)) throw Error('Verify one enrolled child per receipt child.');
    targets.add(matches[0].next);
    const source = children.data?.find(p => p.id === id), target = children.data?.find(p => p.id === matches[0].next);
    if (!source || !target || source.household_id !== a.receipt_household_id || target.household_id !== a.household_id || source.role !== 'child' || target.role !== 'child' || !source.birthdate || source.birthdate !== target.birthdate || !source.first_name?.trim() || source.first_name.trim().toLowerCase() !== target.first_name?.trim().toLowerCase()) throw Error('Receipt child identity changed.');
  }
  return ids;
}

/** A durable owner approval names one existing first-visit payment and amount.
 * Pending enrollments and waived/prepaid check-ins can retain a real payment;
 * version 2 explicitly approves the latest paid visit before enrollment as a
 * goodwill exception. Original visits, receipts and subscriptions stay intact. */
export async function previewApprovedFirstVisitRefund(admin: SupabaseClient, authorizationId: string) {
  const cfg = squareConfig();
  if (cfg.environment !== 'production') throw Error('Production only.');
  const approval = await admin.from('membership_events').select('*').eq('id', authorizationId).single();
  if (approval.error || approval.data?.action !== 'first_visit_refund_authorization' || approval.data.created_by_user_id !== ownerId || approval.data.created_by_role !== 'owner') throw Error('Owner refund authorization required.');
  const a = JSON.parse(approval.data.notes) as Approval;
  if (![1, 2].includes(a.version) || (a.version === 1 && (a.scope || a.receipt_household_id || a.receipt_child_ids || a.reconciliation_event_id)) || a.environment !== 'production' || a.household_id !== approval.data.household_id || !a.enrollment_id || !a.order_id || !a.payment_id || !/^\d{4}-\d{2}-\d{2}$/.test(a.visit_date) || !Number.isSafeInteger(a.amount_cents) || a.amount_cents <= 0 || !a.reason?.trim()) throw Error('Invalid refund authorization.');
  const enrollment = await admin.from('founding_memberships').select('*').eq('id', a.enrollment_id).single();
  const m = enrollment.data;
  if (enrollment.error || !m || m.household_id !== a.household_id || m.environment !== 'production' || !['pending', 'active', 'scheduled'].includes(m.status) || !m.square_card_id || !m.child_ids?.length || !Number.isFinite(Date.parse(m.consent_at))) throw Error('Verify the enrolled family.');
  const goodwill = a.version === 2;
  const receiptChildren = goodwill ? await approvedReceiptChildren(admin, a, m) : m.child_ids;
  const receiptHousehold = goodwill ? a.receipt_household_id! : a.household_id;
  const historyQuery = goodwill
    ? admin.from('checkins').select('id,household_id,person_id,checked_in_at,square_order_id').in('person_id', [...receiptChildren, ...m.child_ids]).in('household_id', [...new Set([receiptHousehold, a.household_id])]).eq('payment_status', 'paid').neq('price_cents', 0).eq('square_environment', 'production').lt('checked_in_at', m.consent_at).order('checked_in_at', { ascending: false }).limit(1)
    : admin.from('checkins').select('id,household_id,person_id,checked_in_at,square_order_id').in('person_id', m.child_ids).eq('household_id', a.household_id).order('checked_in_at').limit(1);
  const [linked, reservations, history] = await Promise.all([
    admin.from('checkins').select('*').eq('square_order_id', a.order_id),
    admin.from('open_play_reservations').select('id,household_id,amount_cents,payment_status,payment_environment,slot:open_play_reservation_slots(starts_at)').eq('square_order_id', a.order_id),
    historyQuery,
  ]);
  const latest = goodwill ? [...(history.data ?? [])].sort((left, right) => Date.parse(right.checked_in_at) - Date.parse(left.checked_in_at))[0] : history.data?.[0];
  if (linked.error || reservations.error || history.error || !latest || day(latest.checked_in_at) !== a.visit_date || (goodwill && latest.square_order_id !== a.order_id)) throw Error(goodwill ? 'Verify the latest paid visit before enrollment.' : 'Verify the first enrolled-child visit.');
  const visits = linked.data ?? [], bookings = reservations.data ?? [];
  if (!visits.some(v => receiptChildren.includes(v.person_id)) || visits.some(v => v.household_id !== receiptHousehold || v.square_environment !== 'production' || !['paid', 'covered', 'prepaid'].includes(v.payment_status) || (goodwill && (!receiptChildren.includes(v.person_id) || v.payment_status !== 'paid')) || !Number.isSafeInteger(v.price_cents) || v.price_cents < 0 || day(v.checked_in_at) !== a.visit_date) || bookings.some(b => b.household_id !== receiptHousehold || b.payment_environment !== 'production')) throw Error('Receipt belongs to another visit or family.');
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
  const reason = `${goodwill ? 'Owner-approved goodwill admission refund' : 'First visit admission refund'}: ${a.household_id}`;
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
