import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSquareModules } from './helpers/admission-pos-harness.mjs';
const { load } = loadSquareModules();
const { revenueServices, calculateRevenue } = load('src/lib/service-day-revenue.ts');
const { allocatePartyCashRevenue } = load('src/lib/party-revenue-allocation.ts');
const date = '2026-11-29', id = 'c4665c94-3486-4a04-bfae-b6981f85762d';
function fixture() {
  const receipt = { version: 1, environment: 'production', method: 'cash', currency: 'USD', receipt_id: `party-cash:${id}:20261129`, party_booking_id: id, amount_cents: 30000, paid_at: '2026-11-29T16:37:09.199Z' };
  const event = { id: 'audit-1', household_id: 'family', created_by_role: 'owner', created_by_user_id: '5054a175-2ba6-4023-a289-a9b0635ccc5f', notes: JSON.stringify(receipt) };
  return { receipt, event, data: { parties: [{ id, household_id: 'family', birthday_child_name: 'Zoey', start_time: `${date}T15:00:00Z`, status: 'confirmed', price_quote_cents: 30000, square_environment: null, square_order_id: null, deposit_paid_cents: 0, balance_paid_cents: 30000, payment_review_required: false, attendance_finalized_at: null }], partyCashPayments: [event], bookings: [], slots: [], visits: [], series: [], classes: [], registrations: [] } };
}
const report = (data, selected = date, evidence = new Map()) => calculateRevenue(allocatePartyCashRevenue(revenueServices(data), data), evidence, selected, [], data);
test('owner-confirmed $300 cash appears once in party revenue and same-day collections with zero due', () => {
  const { data } = fixture(); const r = report(data);
  assert.equal(r.complete, true); assert.equal(r.net_cents, 30000); assert.equal(r.party_cents, 30000);
  assert.equal(r.same_day_cents, 30000); assert.equal(r.party_received_today_cents, 30000); assert.equal(r.due_cents, 0);
  assert.equal(r.rows.length, 1); assert.equal(r.rows[0].payment_details[0].method, 'cash');
  assert.equal(r.rows[0].charges.length, 0); assert.equal(r.party_receipts[0].method, 'cash');
});
test('retrying the same cash receipt and reapplying allocation cannot duplicate revenue', () => {
  const { data, event } = fixture(); data.partyCashPayments.push({ ...event, id: 'audit-retry' });
  assert.equal(report(data).net_cents, 30000);
  const once = allocatePartyCashRevenue(revenueServices(data), data), twice = allocatePartyCashRevenue(once, data);
  assert.equal(calculateRevenue(twice, new Map(), date).net_cents, 30000);
  assert.equal(twice[0].label, once[0].label);
});
test('cash follows a rescheduled service date and keeps its actual collection date', () => {
  const { data } = fixture(); data.parties[0].start_time = '2026-12-05T15:00:00Z';
  const collected = report(data); assert.equal(collected.net_cents, 0); assert.equal(collected.party_received_today_cents, 30000);
  const moved = report(data, '2026-12-05'); assert.equal(moved.net_cents, 30000); assert.equal(moved.prepaid_cents, 30000); assert.equal(moved.party_received_today_cents, 0);
});
test('notes and paid booking flags without an owner audit receipt do not establish revenue', () => {
  const { data } = fixture(); data.partyCashPayments = [];
  assert.equal(report(data).net_cents, 0); assert.equal(report(data).complete, false);
});
test('unauthorized audit records are ignored; malformed and conflicting owner receipts fail closed', () => {
  for (const change of [{ created_by_role: 'admin' }, { created_by_user_id: 'other' }]) {
    const { data, event } = fixture(); Object.assign(event, change); assert.equal(report(data).net_cents, 0);
  }
  for (const change of [{ environment: 'sandbox' }, { amount_cents: -1 }, { paid_at: 'invalid' }, { currency: 'CAD' }]) {
    const { data, event, receipt } = fixture(); event.notes = JSON.stringify({ ...receipt, ...change }); assert.throws(() => report(data), /invalid/);
  }
  const { data, event, receipt } = fixture(); data.partyCashPayments.push({ ...event, id: 'conflict', notes: JSON.stringify({ ...receipt, amount_cents: 20000 }) });
  assert.throws(() => report(data), /disagree/);
});
test('wrong household, paid-amount mismatch, cancellation and overlapping Square receipt cannot be recognized', () => {
  const wrong = fixture(); wrong.event.household_id = 'other'; assert.throws(() => report(wrong.data), /family/);
  const mismatch = fixture(); mismatch.data.parties[0].balance_paid_cents = 0; assert.equal(report(mismatch.data).net_cents, 0);
  const cancelled = fixture(); cancelled.data.parties[0].status = 'cancelled'; assert.equal(report(cancelled.data).net_cents, 0); assert.equal(report(cancelled.data).complete, false);
  const overlap = fixture(); overlap.data.parties[0].square_order_id = 'square-order'; overlap.data.parties[0].square_environment = 'production';
  const evidence = new Map([['square-order', { order_id: 'square-order', service_total_cents: 30000, tax_cents: 0, tip_cents: 0, payments: [{ id: 'provider-cash', amount_cents: 30000, refunded_cents: 0, paid_at: overlap.receipt.paid_at }] }]]);
  const r = report(overlap.data, date, evidence); assert.equal(r.net_cents, 0); assert.equal(r.complete, false); assert.equal(r.rows[0].cash_payments.length, 0);
});
test('deployed loader selects audited cash events and combines them with live Square evidence', async () => {
  const { data } = fixture(); const queries = [];
  const admin = { from(table) { let action; const q = { select() { return q; }, order() { return q; }, limit() { return q; }, eq(key, value) { if (key === 'action') action = value; return q; }, in() { return q; }, then(resolve) {
    queries.push({ table, action }); resolve({ data: table === 'party_bookings' ? data.parties : table === 'membership_events' && action === 'party_cash_payment' ? data.partyCashPayments : [], error: null });
  } }; return q; } };
  const loader = loadSquareModules({ env: { SQUARE_ENVIRONMENT: 'production' }, fetch: async url => {
    if (url.endsWith('/v2/orders/search')) return Response.json({ orders: [] });
    if (new URL(url).pathname === '/v2/payments') return Response.json({ payments: [] });
    throw Error(`Unexpected provider request: ${url}`);
  } }).load('src/lib/service-day-revenue-data.ts');
  const r = await loader.getServiceDayRevenue(admin, date);
  assert.equal(r.party_cents, 30000); assert.equal(r.party_received_today_cents, 30000); assert.equal(r.complete, true);
  assert(queries.some(q => q.table === 'membership_events' && q.action === 'party_cash_payment'));
});
