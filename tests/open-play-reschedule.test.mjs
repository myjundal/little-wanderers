import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { loadSquareModules, localSquareAdmin } from './helpers/admission-pos-harness.mjs';
const now = new Date('2026-12-05T12:00:00Z');

async function setup(t, payment = { payment_status: 'paid', payment_choice: 'now', square_order_id: 'original-order', amount_cents: 1600, payment_environment: 'production' }) {
  const db = new PGlite(); t.after(() => db.close());
  await db.exec(`create role anon; create role authenticated;
    create function fixture_now() returns timestamptz language sql immutable as $$select '2026-12-05T12:00:00Z'::timestamptz$$;
    create table open_play_reservation_slots(id uuid primary key default gen_random_uuid(),label text default 'Open Play',starts_at timestamptz,ends_at timestamptz,capacity_children integer default 6,capacity_total integer,status text default 'open',is_soft_opening boolean default true,notes text,party_base_capacity_children integer);
    create table open_play_reservations(id uuid primary key default gen_random_uuid(),slot_id uuid,household_id uuid default gen_random_uuid(),created_by_user_id uuid,contact_email text,child_count integer default 1,adult_count integer default 1,child_ids uuid[] default '{}',notes text,status text default 'reserved',cancelled_at timestamptz,status_updated_at timestamptz default fixture_now(),created_at timestamptz default fixture_now(),payment_choice text,payment_status text,amount_cents integer,square_order_id text,square_payment_link_id text,payment_url text,payment_environment text,square_payment_ids text[],paid_at timestamptz);
    create unique index one_active on open_play_reservations(slot_id,household_id) where status <> 'cancelled';`);
  await db.exec(fs.readFileSync('db/migrations/20261016_open_play_capacity_guard.sql', 'utf8').replaceAll('now()', 'fixture_now()'));
  await db.exec(fs.readFileSync('db/migrations/20261118_multiple_open_play_reservations.sql', 'utf8'));
  const slot = async (time, patch = {}) => {
    const row = (await db.query('insert into open_play_reservation_slots(starts_at,ends_at) values($1,$2) returning *', [time, new Date(Date.parse(time) + 3600000).toISOString()])).rows[0];
    for (const [key, value] of Object.entries(patch)) await db.query(`update open_play_reservation_slots set ${key}=$1 where id=$2`, [value, row.id]);
    return row.id;
  };
  const original = await slot('2026-12-26T14:00:00Z');
  const target = await slot('2026-12-27T15:00:00Z');
  const r = (await db.query('insert into open_play_reservations(slot_id,payment_status,payment_choice,square_order_id,amount_cents,payment_environment,square_payment_ids,paid_at) values($1,$2,$3,$4,$5,$6,$7,$8) returning *', [original, payment.payment_status, payment.payment_choice, payment.square_order_id, payment.amount_cents, payment.payment_environment, payment.payment_status === 'paid' ? ['original-payment'] : null, payment.payment_status === 'paid' ? '2026-12-05T11:00:00Z' : null])).rows[0];
  let quoteReads = 0; let blocks = false; let closing = null;
  const admin = localSquareAdmin(db);
  const loader = loadSquareModules({ mocks: {
    '@/lib/soft-opening-family': { readSoftOpeningFamily: async () => { quoteReads++; return { children: [], memberships: [] }; } },
    '@/lib/soft-opening-pricing': { softOpeningAmount: () => 2600 },
    '@/lib/private-party-open-play': { readPrivatePartyDays: async () => [], overlapsPrivateParty: () => blocks, privatePartyClosingToConfirm: () => closing },
    '@/lib/supabase/admin': { createAdminSupabaseClient: () => admin },
    '@/lib/supabase/server': { createServerSupabaseClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: '20000000-0000-4000-8000-000000000001' } } }) } }) },
    '@/lib/households': { getLatestHouseholdIdForUser: async () => r.household_id },
  }, now: now.toISOString() });
  const lib = loader.load('src/lib/open-play-reschedule.ts');
  return { db, admin, r, original, target, slot, lib, loader, quoteReads: () => quoteReads, block: () => { blocks = true; }, earlyClosing: value => { closing = value; }, row: async () => (await db.query('select * from open_play_reservations where id=$1', [r.id])).rows[0] };
}

test('paid date change keeps the original reservation, amount, order, receipt and paid time', async t => {
  const h = await setup(t);
  await h.lib.rescheduleOpenPlay(h.admin, h.r, h.target, undefined, now);
  const after = await h.row();
  assert.equal(after.slot_id, h.target);
  for (const key of ['id', 'household_id', 'amount_cents', 'square_order_id', 'payment_choice', 'payment_status', 'payment_environment', 'paid_at', 'square_payment_ids', 'child_ids']) assert.deepEqual(after[key], h.r[key], key);
  assert.equal(h.quoteReads(), 0);
});

test('uncommitted counter/membership quotes use the new date, pending online checkout stays frozen', async t => {
  for (const choice of ['counter', 'membership', 'now']) {
    const h = await setup(t, { payment_status: choice === 'membership' ? 'covered' : 'due', payment_choice: choice, square_order_id: choice === 'now' ? 'pending-order' : null, amount_cents: choice === 'membership' ? 0 : 1600, payment_environment: choice === 'now' ? 'production' : null });
    await h.lib.rescheduleOpenPlay(h.admin, h.r, h.target, undefined, now);
    assert.equal((await h.row()).amount_cents, choice === 'now' ? 1600 : 2600);
    assert.equal(h.quoteReads(), choice === 'now' ? 0 : 1);
  }
});

test('database capacity and duplicate guards leave the original paid booking untouched on failure', async t => {
  const h = await setup(t);
  await h.db.query('insert into open_play_reservations(slot_id,child_count) values($1,6)', [h.target]);
  await assert.rejects(h.lib.rescheduleOpenPlay(h.admin, h.r, h.target, undefined, now), /full/);
  assert.deepEqual(await h.row(), h.r);
  await h.db.query("update open_play_reservations set status='cancelled' where slot_id=$1", [h.target]);
  await h.db.query('insert into open_play_reservations(slot_id,household_id) values($1,$2)', [h.target, h.r.household_id]);
  await assert.rejects(h.lib.rescheduleOpenPlay(h.admin, h.r, h.target, undefined, now), /already have a visit/);
  assert.deepEqual(await h.row(), h.r);
});

test('closed, past, private, wrong-owner and concurrent changes cannot move the reservation', async t => {
  const h = await setup(t);
  const closed = await h.slot('2026-12-28T14:00:00Z', { status: 'closed' });
  await assert.rejects(h.lib.rescheduleOpenPlay(h.admin, h.r, closed, undefined, now), /available future/);
  await assert.rejects(h.lib.rescheduleOpenPlay(h.admin, h.r, h.target, undefined, new Date('2026-12-26T14:00:00Z')), /already started/);
  h.block(); await assert.rejects(h.lib.rescheduleOpenPlay(h.admin, h.r, h.target, undefined, now), /private party/);
  const route = h.loader.load('src/app/api/open-play-reservations/[id]/route.ts');
  const other = (await h.db.query('insert into open_play_reservations(slot_id) values($1) returning id', [h.original])).rows[0].id;
  const response = await route.PATCH(new Request('https://example.test', { method: 'PATCH', body: JSON.stringify({ action: 'reschedule', slot_id: h.target }) }), { params: Promise.resolve({ id: other }) });
  assert.equal(response.status, 404);
  assert.deepEqual(await h.row(), h.r);
});

test('early closing needs acknowledgment and stale payment snapshots cannot overwrite a newer checkout', async t => {
  const h = await setup(t, { payment_status: 'due', payment_choice: 'counter', square_order_id: null, amount_cents: 1600, payment_environment: null });
  h.earlyClosing('2026-12-27T21:00:00Z');
  await assert.rejects(h.lib.rescheduleOpenPlay(h.admin, h.r, h.target, undefined, now), /confirm the earlier/);
  await h.db.query("update open_play_reservations set payment_choice='now',square_order_id='new-order' where id=$1", [h.r.id]);
  await assert.rejects(h.lib.rescheduleOpenPlay(h.admin, h.r, h.target, '2026-12-27T21:00:00Z', now), /reservation changed/);
  assert.equal((await h.row()).square_order_id, 'new-order');
  assert.equal((await h.row()).slot_id, h.original);
});

test('a signed-in family can add a reminder address to its paid reservation without changing payment', async t => {
  const h = await setup(t);
  const route = h.loader.load('src/app/api/open-play-reservations/[id]/route.ts');
  const patch = email => route.PATCH(new Request('https://example.test', { method: 'PATCH', body: JSON.stringify({ action: 'update_contact', contact_email: email }) }), { params: Promise.resolve({ id: h.r.id }) });
  assert.equal((await patch('invalid email')).status, 400);
  assert.equal((await patch(' Parent@Example.test ')).status, 200);
  const after = await h.row();
  assert.equal(after.contact_email, 'parent@example.test');
  for (const key of ['slot_id','payment_status','amount_cents','square_order_id','paid_at']) assert.deepEqual(after[key], h.r[key]);
});


test('moving into a party window requires fresh agreement and records it without changing payment', async t => {
  const h = await setup(t);
  await h.db.query('update open_play_reservation_slots set party_base_capacity_children=6 where id=$1', [h.target]);
  await assert.rejects(h.lib.rescheduleOpenPlay(h.admin, h.r, h.target, undefined, now), /sharing the play space/);
  assert.equal((await h.row()).slot_id, h.original);
  await h.lib.rescheduleOpenPlay(h.admin, h.r, h.target, undefined, now, h.target);
  const moved = await h.row();
  assert.match(moved.notes, /Shared birthday party acknowledged:/);
  assert.equal(moved.square_order_id, h.r.square_order_id);
});
