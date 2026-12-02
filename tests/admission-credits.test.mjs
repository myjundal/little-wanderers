import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { loadSquareModules, localSquareAdmin } from './helpers/admission-pos-harness.mjs';

const family = '10000000-0000-4000-8000-000000000001';
const child = '20000000-0000-4000-8000-000000000001';
const visitId = '30000000-0000-4000-8000-000000000001';
const journalId = '40000000-0000-4000-8000-000000000001';
const booking = '50000000-0000-4000-8000-000000000001';
const people = [{ id: child, household_id: family, role: 'child' }];
const visit = { id: visitId, person_id: child, price_cents: 1600, payment_status: 'due', checked_in_at: '2026-12-10T15:00:00Z', square_environment: 'production' };
const credit = { id: 'credit-1', person_id: child, amount_cents: 1600, source_reservation_id: booking, source_order_id: 'source-order', state: 'available', granted_at: '2026-12-02T15:00:00Z', reason: 'Owner approved unused admission for next visit.' };
async function fixture(t) {
  const db = new PGlite(); t.after(() => db.close());
  await db.exec(`create table webhook_log(id uuid primary key default gen_random_uuid(),event_id text,provider text,payload jsonb);
    create unique index on webhook_log(provider,event_id);
    create table open_play_reservations(id uuid primary key,household_id uuid,child_ids uuid[],status text,payment_status text,payment_environment text,square_order_id text,amount_cents int);
    create table checkins(id uuid primary key,person_id uuid,price_cents int,payment_status text,square_order_id text default null,square_environment text,checked_in_at timestamptz,notes text default 'Keep this note');`);
  await db.exec('create table admission_pos_sales(environment text,status text,launched_at timestamptz,checkin_ids uuid[])');
  await db.query('insert into webhook_log values ($1,$2,$3,$4)', [journalId, family, 'admission_credit:production', JSON.stringify({ version: 1, household_id: family, environment: 'production', credits: [credit] })]);
  await db.query('insert into open_play_reservations values ($1,$2,$3,$4,$5,$6,$7,$8)', [booking, family, [child], 'cancelled', 'paid', 'production', 'source-order', 1600]);
  await db.query('insert into checkins(id,person_id,price_cents,payment_status,square_environment,checked_in_at) values ($1,$2,$3,$4,$5,$6)', [visitId, child, 1600, 'due', 'production', visit.checked_in_at]);
  await db.exec(`alter table open_play_reservations add column child_count int default 1, add column adult_count int default 1,
    add column slot_id uuid default '60000000-0000-4000-8000-000000000001', add column notes text, add column cancelled_at timestamptz, add column cancelled_by_user_id uuid;
    create table people(id uuid,household_id uuid,role text);
    create table open_play_reservation_slots(id uuid,starts_at timestamptz);
    insert into open_play_reservation_slots values ('60000000-0000-4000-8000-000000000001','2026-12-02T15:00:00Z');`);
  await db.query('insert into people values ($1,$2,\'child\')', [child, family]);
  const admin = localSquareAdmin(db); let refunded = false;
  const modules = loadSquareModules({ env: { SQUARE_ENVIRONMENT: 'production', SQUARE_ACCESS_TOKEN: 'production-test' }, fetch: async url => {
    if (url.includes('/v2/orders/')) return Response.json({ order: { id: 'source-order', location_id: 'test-location', total_money: { amount: 1600, currency: 'USD' }, tenders: [{ payment_id: 'source-payment' }] } });
    if (url.includes('/v2/payments/')) return Response.json({ payment: { id: 'source-payment', order_id: 'source-order', location_id: 'test-location', status: 'COMPLETED', amount_money: { amount: 1600, currency: 'USD' }, refunded_money: { amount: refunded ? 1600 : 0 } } });
    throw Error('Unexpected provider call');
  } });
  const api = modules.load('src/lib/admission-credits.ts');
  const apply = (visits = [visit], frozen) => api.applyAdmissionCredits(admin, visits, people, 'production', frozen);
  const journal = async () => (await db.query('select payload from webhook_log')).rows[0].payload;
  return { db, admin, apply, journal, modules, refund: () => { refunded = true; } };
}

test('an owner transfer preserves the original payment, releases its reservation and creates one idempotent portable credit', async t => {
  const { db, admin, modules } = await fixture(t);
  await db.exec("delete from webhook_log; update open_play_reservations set status='reserved'");
  const grant = modules.load('src/lib/admission-credits.ts').grantAdmissionCredit;
  const result = await grant(admin, booking, family, 'Owner approved moving the unused paid visit.');
  assert.equal(result.state, 'available'); assert.equal(result.amount_cents, 1600);
  const source = (await db.query('select * from open_play_reservations')).rows[0];
  assert.equal(source.status, 'cancelled'); assert.equal(source.payment_status, 'paid'); assert.equal(source.amount_cents, 1600); assert.equal(source.square_order_id, 'source-order');
  assert.equal((await grant(admin, booking, family, 'Retry the same transfer after response loss.')).already_granted, true);
  assert.equal((await db.query('select payload from webhook_log')).rows[0].payload.credits.length, 1);
});

test('an owner cannot transfer an admission that was used or whose provider payment was refunded', async t => {
  const { db, admin, modules, refund } = await fixture(t);
  await db.exec("delete from webhook_log; update open_play_reservations set status='reserved'; update checkins set checked_in_at='2026-12-02T15:30:00Z'");
  const grant = modules.load('src/lib/admission-credits.ts').grantAdmissionCredit;
  await assert.rejects(grant(admin, booking, family, 'Owner transfer request.'), /visit history/);
  await db.exec("update checkins set checked_in_at='2026-12-10T15:30:00Z'"); refund();
  await assert.rejects(grant(admin, booking, family, 'Owner transfer request.'), /credit needs verification/);
  assert.equal((await db.query('select status from open_play_reservations')).rows[0].status, 'reserved');
});

test('the transfer endpoint requires a personal owner session and same-origin request before granting credit', async () => {
  for (const scenario of ['staff', 'wrong-origin', 'owner']) {
    let grants = 0;
    const route = loadSquareModules({ mocks: {
      '@/lib/authz': { requireOwnerContext: async () => scenario === 'staff' ? { ok: false, response: Response.json({}, { status: 403 }) } : { ok: true, admin: {}, user: { id: family } } },
      '@/lib/staff-kiosk': { sameOrigin: () => scenario !== 'wrong-origin' },
      '@/lib/admission-credits': { grantAdmissionCredit: async () => { grants++; return { amount_cents: 1600 }; } },
    } }).load('src/app/api/admin/admission/credits/route.ts');
    const response = await route.POST(new Request('https://example.test/api/admin/admission/credits', { method: 'POST', body: JSON.stringify({ reservation_id: booking, reason: 'Owner approved the unused visit transfer.' }) }));
    assert.equal(response.status, scenario === 'owner' ? 200 : 403); assert.equal(grants, scenario === 'owner' ? 1 : 0);
  }
});

test('the next eligible child visit automatically uses prepaid admission once, preserving receipt, attendance and notes', async t => {
  const { db, apply, journal } = await fixture(t);
  const result = await apply();
  assert.equal(result[0].payment_status, 'prepaid'); assert.equal(result[0].admission_credit_applied, true);
  assert.equal(result[0].price_cents, 1600);
  const row = (await db.query('select * from checkins')).rows[0];
  assert.equal(row.square_order_id, 'source-order'); assert.equal(row.notes, 'Keep this note');
  assert.equal(row.checked_in_at.toISOString(), '2026-12-10T15:00:00.000Z');
  assert.equal((await journal()).credits[0].checkin_id, visitId);
  assert.equal((await apply())[0].payment_status, 'prepaid', 'stale response retries are idempotent');
  const later = { ...visit, id: '30000000-0000-4000-8000-000000000002', checked_in_at: '2026-12-11T15:00:00Z' };
  assert.equal((await apply([later]))[0].payment_status, 'due', 'a later visit cannot reuse the credit');
});

test('concurrent requests can bind a household credit to only one visit', async t => {
  const { db, apply, journal } = await fixture(t);
  const later = { ...visit, id: '30000000-0000-4000-8000-000000000002', checked_in_at: '2026-12-11T15:00:00Z' };
  await db.query('insert into checkins(id,person_id,price_cents,payment_status,square_environment,checked_in_at) values ($1,$2,1600,\'due\',\'production\',$3)', [later.id, child, later.checked_in_at]);
  await Promise.all([apply(), apply([later])]);
  assert.equal((await db.query("select count(*)::int n from checkins where payment_status='prepaid'")).rows[0].n, 1);
  assert.equal((await journal()).credits.filter(c => c.state === 'redeemed').length, 1);
});

test('a failed check-in update retains its claim and finishes on retry without spending again', async t => {
  const { admin, apply, journal } = await fixture(t);
  const from = admin.from.bind(admin); let fail = true;
  admin.from = table => {
    const q = from(table), update = q.update;
    q.update = value => { if (table === 'checkins' && fail) { fail = false; q.then = resolve => resolve({ error: { message: 'temporary failure' } }); } return update(value); };
    return q;
  };
  await assert.rejects(apply(), /credit needs verification/);
  assert.equal((await journal()).credits[0].checkin_id, visitId);
  assert.equal((await apply())[0].payment_status, 'prepaid');
});

test('covered, frozen, sandbox, earlier and different-person visits do not spend the credit', async t => {
  const { apply, journal } = await fixture(t);
  for (const patch of [{ payment_status: 'paid' }, { price_cents: 0 }, { square_environment: 'sandbox' }, { checked_in_at: '2026-12-01T15:00:00Z' }, { person_id: 'another-child' }, { price_cents: 2000 }])
    assert.equal((await apply([{ ...visit, ...patch }]))[0].admission_credit_applied, undefined);
  assert.equal((await apply([visit], new Set([visitId])))[0].payment_status, 'due');
  assert.equal((await journal()).credits[0].state, 'available');
});

test('a launched payment is protected even when credit application starts from a new QR check-in', async t => {
  const { db, apply, journal } = await fixture(t);
  await db.query("insert into admission_pos_sales values ('production','open',now(),$1)", [[visitId]]);
  assert.equal((await apply())[0].payment_status, 'due');
  assert.equal((await journal()).credits[0].state, 'available');
});

test('refunded receipts and reservations that were not released cannot become admission credits', async t => {
  const { db, apply, refund, journal } = await fixture(t);
  await db.exec("update open_play_reservations set status='reserved'");
  await assert.rejects(apply(), /credit needs verification/);
  await db.exec("update open_play_reservations set status='cancelled'"); refund();
  await assert.rejects(apply(), /credit needs verification/);
  assert.equal((await journal()).credits[0].state, 'available');
});

test('service revenue assigns the original receipt to the redeemed visit without allocating it twice', async t => {
  const { db, apply, journal, modules } = await fixture(t); await apply();
  const api = modules.load('src/lib/service-day-revenue.ts');
  const row = (await db.query('select * from checkins')).rows[0];
  const sources = { bookings: [{ id: booking, slot_id: 'old-slot', household_id: family, child_ids: [child], child_count: 1, status: 'cancelled', payment_status: 'paid', payment_environment: 'production', amount_cents: 1600, square_order_id: 'source-order' }],
    slots: [{ id: 'old-slot', starts_at: '2026-12-02T15:00:00Z' }], visits: [{ ...row, household_id: family, checked_in_at: visit.checked_in_at }],
    admissionCreditJournals: [{ id: journalId, event_id: family, payload: await journal() }], parties: [], series: [], classes: [], registrations: [] };
  const services = api.revenueServices(sources);
  assert.equal(services.find(s => s.id === `booking:${booking}`).charges.length, 0);
  const redeemed = services.find(s => s.id === `visit:${visitId}`);
  assert.equal(redeemed.charges[0].amount_cents, 1600); assert.equal(redeemed.issues.length, 0);
});
