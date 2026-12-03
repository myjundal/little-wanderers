import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { loadSquareModules, localSquareAdmin } from './helpers/admission-pos-harness.mjs';
import { memoryAdmin } from './helpers/family-memory-admin.mjs';

function fixture() {
  const sourceId = '10000000-0000-4000-8000-000000000001', targetId = '10000000-0000-4000-8000-000000000002';
  const source = { id: sourceId, household_id: 'family', created_at: '2098-11-30T18:00:00Z', updated_at: 'source-v1',
    start_time: '2098-12-04T20:00:00Z', end_time: '2098-12-04T23:00:00Z', price_quote_cents: 30000, status: 'confirmed',
    square_environment: 'production', square_location_id: 'location', square_customer_id: 'customer', square_invoice_id: 'invoice',
    square_order_id: 'order', square_invoice_version: 2, square_invoice_status: 'PARTIALLY_PAID', square_invoice_url: 'https://squareup.com/invoice',
    square_invoice_timezone: 'America/New_York', deposit_paid_cents: 15000, balance_paid_cents: 0, payment_review_required: false,
    notes: '[Cancellation requested at 2098-11-30T18:00:00Z]', attendance_finalized_at: null, remaining_balance_payment_url: 'https://squareup.com/invoice' };
  const target = { ...source, id: targetId, updated_at: 'target-v1', start_time: '2098-12-13T20:00:00Z', end_time: '2098-12-13T23:00:00Z',
    square_environment: null, square_location_id: null, square_customer_id: null, square_invoice_id: null, square_order_id: null,
    square_invoice_url: null, remaining_balance_payment_url: null, square_invoice_status: null, square_invoice_version: null,
    deposit_paid_cents: 0, notes: 'Original destination note' };
  const admin = memoryAdmin({ party_bookings: [source, target], membership_events: [],
    guest_waiver_submissions: [], guest_waiver_sessions: [], party_guest_waivers: [] });
  const invoice = { id: 'invoice', version: 2, status: 'PARTIALLY_PAID', location_id: 'location', order_id: 'order',
    delivery_method: 'SHARE_MANUALLY', primary_recipient: { customer_id: 'customer' }, public_url: 'https://squareup.com/invoice',
    description: `Reservation ${sourceId}`, payment_requests: [
      { uid: 'deposit', request_type: 'DEPOSIT', due_date: '2098-11-30', computed_amount_money: { amount: 15000, currency: 'USD' }, total_completed_amount_money: { amount: 15000, currency: 'USD' } },
      { uid: 'balance', request_type: 'BALANCE', due_date: '2098-12-03', computed_amount_money: { amount: 15000, currency: 'USD' }, total_completed_amount_money: { amount: 0, currency: 'USD' } },
    ] };
  const order = { id: 'order', version: 2, state: 'OPEN', location_id: 'location', customer_id: 'customer', reference_id: sourceId,
    total_money: { amount: 30000, currency: 'USD' } };
  const providerWrites = []; let loseResponse = '', failTarget = false, environment = 'production';
  const from = admin.from;
  admin.from = table => {
    const q = from(table), update = q.update, then = q.then; let patch;
    q.update = value => { patch = value; return update(value); };
    q.then = resolve => {
      if (table === 'party_bookings' && patch) {
        for (const key of ['square_environment', 'square_order_id', 'square_invoice_id']) {
          assert(!Object.hasOwn(patch, key), 'Installed database forbids changing provider associations');
        }
      }
      if (failTarget && table === 'party_bookings' && patch?.start_time === '2098-12-13T20:00:00Z') {
        failTarget = false; return resolve({ data: null, error: { message: 'Target write failed' } });
      }
      return then(resolve);
    };
    return q;
  };
  admin.rpc = async (_name, args) => {
    assert.equal(_name, 'apply_party_invoice');
    const row = admin.tables.party_bookings.find(row => row.id === args.p_id);
    assert.equal(order.reference_id, row.id);
    Object.assign(row, { deposit_paid_cents: args.p_deposit, balance_paid_cents: args.p_balance, square_invoice_version: args.p_version,
      payment_review_required: args.p_review, remaining_balance_cents: 30000 - args.p_deposit - args.p_balance });
    return { data: structuredClone(row), error: null };
  };
  const square = { squareConfig: () => ({ environment, locationId: 'location' }),
    assertSquarePaymentUrl: value => { assert.equal(value, 'https://squareup.com/invoice'); return value; },
    assertUsd: (money, amount) => { assert.equal(money?.currency, 'USD'); assert.equal(money?.amount, amount); },
    squareRequest: async (path, method = 'GET', body) => {
      const isInvoice = path === '/v2/invoices/invoice'; assert(isInvoice || path === '/v2/orders/order');
      const value = isInvoice ? invoice : order;
      if (method !== 'GET') {
        assert.equal(method, 'PUT'); providerWrites.push({ path, body: structuredClone(body) });
        const changes = isInvoice ? body.invoice : body.order; assert.equal(changes.version, value.version);
        if (isInvoice) {
          invoice.description = changes.description;
          for (const request of changes.payment_requests) Object.assign(invoice.payment_requests.find(r => r.uid === request.uid), request);
        } else order.reference_id = changes.reference_id;
        value.version++;
        if (loseResponse === (isInvoice ? 'invoice' : 'order')) { loseResponse = ''; throw Error('Provider response lost'); }
      }
      return structuredClone(isInvoice ? { invoice } : { order });
    } };
  const api = loadSquareModules({ mocks: { '@/lib/square-client': square } }).load('src/lib/party-deposit-transfer.ts');
  return { api, admin, source, target, invoice, order, providerWrites, input: { sourceId, targetId },
    loseResponse: kind => { loseResponse = kind; }, failTarget: () => { failTarget = true; }, sandbox: () => { environment = 'sandbox'; } };
}

test('preview is read-only, then the original invoice and deposit move to the confirmed destination without charging or refunding', async () => {
  const h = fixture();
  const preview = await h.api.previewPartyDepositTransfer(h.admin, h.input);
  assert.equal(preview.balance_due_date, '2098-12-12'); assert.equal(h.admin.writes.length, 0); assert.equal(h.providerWrites.length, 0);
  const result = await h.api.transferPartyDeposit(h.admin, h.input);
  assert.equal(result.complete, true); assert.equal(h.source.status, 'confirmed'); assert.equal(h.target.status, 'cancelled');
  assert.equal(h.source.deposit_paid_cents, 15000); assert.equal(h.target.deposit_paid_cents, 0); assert.equal(h.source.remaining_balance_cents, 15000);
  assert.equal(h.source.square_invoice_id, 'invoice'); assert.equal(h.target.square_invoice_id, null); assert.equal(h.order.reference_id, h.source.id);
  assert.equal(h.invoice.payment_requests[0].due_date, '2098-11-30'); assert.equal(h.invoice.payment_requests[1].due_date, '2098-12-12');
  assert.equal(h.source.start_time, '2098-12-13T20:00:00Z'); assert.equal(h.target.start_time, '2098-12-13T20:00:00Z');
  assert(h.target.notes.startsWith('Original destination note')); assert(!h.source.notes.includes('[Cancellation requested'));
  assert(h.source.notes.includes('Original destination note'));
  const audit = JSON.parse(h.admin.tables.membership_events[0].notes);
  assert.equal(audit.source.start_time, '2098-12-04T20:00:00Z'); assert.equal(audit.target.status, 'confirmed');
  assert.equal(h.providerWrites.length, 1);
  assert.equal((await h.api.transferPartyDeposit(h.admin, h.input)).complete, true);
  assert.equal(h.providerWrites.length, 1); assert.equal(h.admin.tables.membership_events.length, 1);
});

test('provider timeouts and failure after duplicate cancellation recover through the same durable operation', async () => {
  for (const failure of ['invoice', 'target']) {
    const h = fixture(); if (failure === 'target') h.failTarget(); else h.loseResponse(failure);
    await assert.rejects(h.api.transferPartyDeposit(h.admin, h.input));
    if (failure === 'target') { assert.equal(h.target.status, 'cancelled'); assert.equal(h.source.start_time, '2098-12-04T20:00:00Z'); }
    assert.equal((await h.api.transferPartyDeposit(h.admin, h.input)).complete, true, failure);
    assert.equal(h.source.deposit_paid_cents, 15000); assert.equal(h.target.deposit_paid_cents, 0);
    assert.equal(h.providerWrites.length, 1, failure); assert.equal(h.admin.tables.membership_events.length, 1);
  }
});

test('different families, paid destinations, completed or mismatched invoices, and automatic delivery fail before writes', async () => {
  for (const scenario of ['family', 'paid-target', 'pending-target', 'legacy-link', 'quote', 'sandbox', 'pending-payment', 'refunded', 'reference', 'customer', 'amount', 'email', 'attendance', 'waiver']) {
    const h = fixture();
    if (scenario === 'family') h.target.household_id = 'other';
    if (scenario === 'paid-target') h.target.deposit_paid_cents = 15000;
    if (scenario === 'pending-target') h.target.status = 'pending';
    if (scenario === 'legacy-link') h.target.remaining_balance_payment_url = 'https://squareup.com/other';
    if (scenario === 'quote') h.target.price_quote_cents = 25000;
    if (scenario === 'sandbox') h.sandbox();
    if (scenario === 'pending-payment') h.invoice.status = 'PAYMENT_PENDING';
    if (scenario === 'refunded') h.invoice.status = 'PARTIALLY_REFUNDED';
    if (scenario === 'reference') h.order.reference_id = 'other';
    if (scenario === 'customer') h.order.customer_id = 'other';
    if (scenario === 'amount') h.invoice.payment_requests[0].total_completed_amount_money.amount = 14999;
    if (scenario === 'email') h.invoice.delivery_method = 'EMAIL';
    if (scenario === 'attendance') h.target.attendance_finalized_at = 'now';
    if (scenario === 'waiver') h.admin.tables.party_guest_waivers.push({ id: 'waiver', party_booking_id: h.target.id });
    await assert.rejects(h.api.transferPartyDeposit(h.admin, h.input), scenario);
    assert.equal(h.providerWrites.length, 0, scenario); assert.equal(h.admin.writes.length, 0, scenario);
  }
});

test('an interrupted transfer pins its destination and concurrent requests cannot acquire the same source', async () => {
  const h = fixture(); h.loseResponse('invoice');
  await assert.rejects(h.api.transferPartyDeposit(h.admin, h.input));
  await assert.rejects(h.api.transferPartyDeposit(h.admin, { ...h.input, targetId: 'other' }), /another destination/);
  const event = h.admin.tables.membership_events[0], audit = JSON.parse(event.notes);
  audit.lease = new Date(Date.now() + 120000).toISOString(); event.notes = JSON.stringify(audit);
  await assert.rejects(h.api.transferPartyDeposit(h.admin, h.input), /already in progress/);
  assert.equal(h.providerWrites.length, 1);
});

test('transfer route requires personal owner access, same origin and explicit selection confirmation', async () => {
  let context = { ok: false, response: new Response(null, { status: 403 }) }, calls = 0;
  const route = loadSquareModules({ mocks: { '@/lib/revenue-access': { requireRevenueContext: async () => context },
    '@/lib/party-deposit-transfer': { previewPartyDepositTransfer: async () => { calls++; return { complete: false }; },
      transferPartyDeposit: async () => { calls++; return { complete: true }; } } } }).load('src/app/api/admin/party-bookings/transfer-deposit/route.ts');
  const h = fixture();
  const request = (extra = {}, origin = 'https://example.test') => new Request('https://example.test/api/admin/party-bookings/transfer-deposit', {
    method: 'POST', headers: { origin }, body: JSON.stringify({ source_id: h.source.id, target_id: h.target.id, deposit_cents: 15000, action: 'transfer', ...extra }) });
  assert.equal((await route.POST(request())).status, 403);
  context = { ok: true, admin: {} };
  assert.equal((await route.POST(request({}, 'https://other.test'))).status, 403);
  assert.equal((await route.POST(request())).status, 400);
  assert.equal((await route.POST(request({ action: 'preview', deposit_cents: 14999 }))).status, 400);
  assert.equal((await route.POST(request({ confirmed_target_household_id: h.target.id }))).status, 400);
  assert.equal(calls, 0);
  assert.equal((await route.POST(request({ action: 'preview' }))).status, 200);
  assert.equal((await route.POST(request({ confirmation: 'TRANSFER DEPOSIT AND RELEASE SOURCE DATE' }))).status, 200);
  assert.equal(calls, 2);
});

test('installed PostgreSQL protections allow schedule correction while keeping the invoice association immutable', async t => {
  for (const separateAccount of [false, true]) {
  const h = fixture(), pg = new PGlite(); t.after(() => pg.close());
  const targetHousehold = '20000000-0000-4000-8000-000000000002';
  if (separateAccount) {
    h.source.birthday_child_name = 'Syrus'; h.target.birthday_child_name = 'Syrus';
    h.target.status = 'pending'; h.target.square_environment = 'production';
    h.input.confirmedTargetHouseholdId = targetHousehold;
  }
  await pg.exec(fs.readFileSync('tests/fixtures/party-invoice-installed.sql', 'utf8'));
  await pg.exec(`alter table party_bookings add column attendance_finalized_at timestamptz, add column room text,
    add column is_private boolean default false, add column two_week_reminder_sent_at timestamptz, add column final_details_email_sent_at timestamptz;
    create table membership_events(id uuid primary key, household_id uuid, action text, notes text, created_by_user_id uuid, created_by_role text);
    create table guest_waiver_submissions(token_hash text primary key, party_booking_id uuid);
    create table guest_waiver_sessions(id uuid primary key, party_booking_id uuid);
    create table party_guest_waivers(party_booking_id uuid, waiver_id uuid, primary key (party_booking_id, waiver_id));`);
  const admin = localSquareAdmin(pg);
  for (const old of [h.source, h.target]) {
    const row = { ...old, household_id: separateAccount && old.id === h.target.id ? targetHousehold : '20000000-0000-4000-8000-000000000001', updated_at: '2098-11-30T18:00:00Z' };
    const inserted = await admin.from('party_bookings').insert(row).select('*').single(); assert.equal(inserted.error, null);
  }
  const forbidden = await admin.from('party_bookings').update({ square_invoice_id: null }).eq('id', h.source.id);
  assert.match(forbidden.error.message, /cannot be removed or replaced/);
  const result = await h.api.transferPartyDeposit(admin, h.input); assert.equal(result.complete, true);
  const rows = (await pg.query('select * from party_bookings order by id')).rows;
  const paid = rows.find(row => row.id === h.source.id), duplicate = rows.find(row => row.id === h.target.id);
  assert.equal(paid.status, 'confirmed'); assert.equal(paid.start_time.toISOString(), '2098-12-13T20:00:00.000Z');
  assert.equal(paid.square_invoice_id, 'invoice'); assert.equal(paid.deposit_paid_cents, 15000);
  assert.equal(duplicate.status, 'cancelled'); assert.equal(duplicate.deposit_paid_cents, 0);
  assert.equal((await h.api.transferPartyDeposit(admin, h.input)).complete, true);
  }
});

test('owner-confirmed duplicate accounts can transfer an unstarted checkout without merging either family', async () => {
  const h = fixture();
  h.source.birthday_child_name = 'Syrus'; h.target.birthday_child_name = 'Syrus';
  h.target.household_id = 'second-family'; h.target.status = 'pending'; h.target.square_environment = 'production';
  const input = { ...h.input, confirmedTargetHouseholdId: 'second-family' };
  await h.api.previewPartyDepositTransfer(h.admin, input);
  assert.equal(h.admin.writes.length, 0);
  await h.api.transferPartyDeposit(h.admin, input);
  assert.equal(h.source.household_id, 'family'); assert.equal(h.target.household_id, 'second-family');
  assert.equal(h.source.start_time, h.target.start_time); assert.equal(h.target.status, 'cancelled');
  assert.equal(h.source.deposit_paid_cents, 15000); assert.equal(h.source.square_invoice_id, 'invoice');
  assert.equal(h.invoice.payment_requests[1].due_date, '2098-12-12');
  assert.equal((await h.api.transferPartyDeposit(h.admin, input)).complete, true);
});

test('duplicate-account confirmation must match the destination and child and cannot bypass a started invoice', async () => {
  for (const scenario of ['household', 'child', 'invoice', 'order', 'customer', 'url']) {
    const h = fixture();
    h.source.birthday_child_name = 'Syrus'; h.target.birthday_child_name = 'Syrus';
    h.target.household_id = 'second-family'; h.target.status = 'pending'; h.target.square_environment = 'production';
    if (scenario === 'child') h.target.birthday_child_name = 'Different';
    if (scenario === 'invoice') h.target.square_invoice_id = 'another';
    if (scenario === 'order') h.target.square_order_id = 'another';
    if (scenario === 'customer') h.target.square_customer_id = 'another';
    if (scenario === 'url') h.target.remaining_balance_payment_url = 'https://squareup.com/another';
    await assert.rejects(h.api.transferPartyDeposit(h.admin, { ...h.input, confirmedTargetHouseholdId: scenario === 'household' ? 'wrong' : 'second-family' }), scenario);
    assert.equal(h.admin.writes.length, 0); assert.equal(h.providerWrites.length, 0);
  }
});
