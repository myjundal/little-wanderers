import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { loadModule } from './helpers/class-preregistration-harness.mjs';

const schedule = loadModule('src/lib/open-play-reservations.ts');
const privacy = loadModule('src/lib/private-party-open-play.ts', {'@/lib/party-config': loadModule('src/lib/party-config.ts')});
const slotId = '10000000-0000-4000-8000-000000000001';
function harness({ startsAt = '2026-11-14T14:00:00Z', endsAt = new Date(Date.parse(startsAt) + 3600000).toISOString(), partyBase = null, privateDays = [], user = { id: 'new-user', email: 'new@example.test' } } = {}) {
  const filters = [], writes = [], background = [];
  const admin = { from(table) {
    let inserted;
    const q = { select() { return q; }, eq() { return q; }, neq() { return q; }, gt() { return q; }, lt() { return q; }, order() { return q; }, limit() { return q; },
      gte(key, value) { filters.push([table, key, value]); return q; },
      insert(row) { inserted = row; writes.push(row); return q; },
      async maybeSingle() { return { error: null, data: table === 'open_play_reservation_slots' ? { id: slotId, starts_at: startsAt, ends_at: endsAt, status: 'open', capacity_children: 5, party_base_capacity_children: partyBase } : inserted ? { id: 'booking', ...inserted } : null }; },
      then(resolve) { resolve({ data: [], error: null }); },
    }; return q;
  } };
  const route = loadModule('src/app/api/open-play-reservations/route.ts', {
    '@/lib/open-play-quote': { refreshOpenPlayQuote: async (_db, row) => row },
    '@vercel/functions': { waitUntil: promise => background.push(promise) },
    'next/server': { NextResponse: { json: Response.json } },
    '@/lib/supabase/admin': { createAdminSupabaseClient: () => admin },
    '@/lib/supabase/server': { createServerSupabaseClient: async () => ({ auth: { getUser: async () => ({ data: { user } }) } }) },
    '@/lib/households': { getLatestHouseholdIdForUser: async () => 'family' },
    '@/lib/soft-opening-access': { getSoftOpeningAccessForUser: async () => ({ allowed: true }) },
    '@/lib/open-play-reservations': { ...schedule, getReservationOccupancy: async () => ({ children: 0, total: 0 }) },
    '@/lib/soft-opening-family': { readSoftOpeningFamily: async () => ({ children: [] }), saveSoftOpeningFamily: async () => ({ childIds: ['child'], children: [{ name: 'Child' }], memberships: [], guardianName: 'Parent' }) },
    '@/lib/soft-opening-pricing': { softOpeningAmount: () => 1600 },
    '@/lib/admin-notifications': { sendOpenPlayReservationNotification: async () => ({ ok: true }) },
    '@/lib/open-play-confirmation': { sendOpenPlayConfirmation: async () => ({ ok: true }) },
    '@/lib/private-party-open-play': { ...privacy, readPrivatePartyDays: async () => privateDays },
    '@/lib/party-config': loadModule('src/lib/party-config.ts'),
    '@/lib/logger': { logger: { error() {}, warn() {} } },
  }, { Intl, Date: class extends Date { static now() { return Date.parse('2026-11-11T20:00:00Z'); } } });
  return { route, filters, writes, background };
}

test('public calendar begins November 14 Eastern while invited calendar retains November 11', async () => {
  for (const [query, start] of [['?source=public', schedule.PUBLIC_OPEN_PLAY_START], ['', schedule.SOFT_OPENING_START]]) {
    const h = harness();
    assert.equal((await h.route.GET(new Request(`https://example.test/api/open-play-reservations${query}`))).status, 200);
    assert.ok(h.filters.some(([table, key, value]) => table === 'open_play_reservation_slots' && key === 'starts_at' && value === start));
  }
});

test('public booking rejects a pre-Saturday slot before writing, and a new family can reserve Saturday at regular pricing', async () => {
  for (const [startsAt, source, expected] of [['2026-11-13T14:00:00Z', 'public', 409], ['2026-11-14T14:00:00Z', 'public', 200], ['2026-11-13T14:00:00Z', 'invitation', 200]]) {
    const h = harness({ startsAt });
    const response = await h.route.POST({ json: async () => ({ slot_id: slotId, booking_source: source, children: [{ id: 'child' }], adult_count: 1, payment_choice: 'counter' }) });
    assert.equal(response.status, expected);
    assert.equal(h.writes.length, expected === 200 ? 1 : 0);
    if (expected === 200) { assert.equal(h.writes[0].amount_cents, 1600); assert.equal(h.writes[0].payment_status, 'due'); assert.equal((await response.json()).waiver_url, '/landing/waiver?reservation=booking'); }
    await Promise.all(h.background);
  }
});

test('public calendar and booking require authentication', async () => {
  const h = harness({ user: null });
  assert.equal((await h.route.GET(new Request('https://example.test/api/open-play-reservations?source=public'))).status, 401);
  assert.equal((await h.route.POST({ json: async () => ({}) })).status, 401);
  assert.equal(h.writes.length, 0);
});

test('public sign-in keeps the public booking destination for both the URL and session continuation', () => {
  const saved = [];
  const Button = loadModule('src/components/soft-opening/SoftOpeningSignInButton.tsx', { 'next/link': 'a' }, { React, sessionStorage: { setItem: (...args) => saved.push(args) } }).default;
  const button = Button({ children: 'Reserve', destination: '/landing/open-play' });
  assert.equal(new URL(button.props.href, 'https://example.test').searchParams.get('next'), '/landing/open-play');
  button.props.onClick();
  assert.deepEqual(saved, [['post_login_redirect', '/landing/open-play']]);
});

test('a new email account without Wanderlist history is eligible without buying membership', async () => {
  const access = loadModule('src/lib/soft-opening-access.ts', { '@/lib/waitlist': { normalizeWaitlistEmail: value => value.trim().toLowerCase() } });
  const admin = { from(table) { assert.equal(table, 'waitlist_entries'); return { select() { return this; }, eq() { return this; }, async limit() { return { data: [], error: null }; } }; } };
  const result = await access.getSoftOpeningAccessForUser(admin, { id: 'new-user', email: 'new@example.test' });
  assert.equal(result.allowed, true);
  assert.equal(result.on_wanderlist, false);
  assert.equal(result.website_signup, true);
});


test('direct public and invitation posts reject arrivals after 5 PM from November 16 before any family or reservation write', async () => {
  for (const source of ['public', 'invitation']) {
    for (const startsAt of ['2026-11-16T22:00:00Z', '2026-12-31T22:00:00Z']) {
      const h = harness({ startsAt });
      const response = await h.route.POST({ json: async () => ({ slot_id: slotId, booking_source: source, children: [{ id: 'child' }], adult_count: 1, payment_choice: 'counter' }) });
      assert.equal(response.status, 409);
      assert.match((await response.json()).error, /last Open Play ARRIVAL WINDOW is 4–5 PM/);
      assert.equal(h.writes.length, 0);
      assert.equal(h.background.length, 0);
    }
    const h = harness({ startsAt: '2026-11-16T21:00:00Z' });
    assert.equal((await h.route.POST({ json: async () => ({ slot_id: slotId, booking_source: source, children: [{ id: 'child' }], adult_count: 1, payment_choice: 'counter' }) })).status, 200);
    await Promise.all(h.background);
  }
});


test('party reservations reject missing or wrong-slot agreement and persist accepted agreement', async () => {
  for (const acknowledgment of [undefined, 'different-slot', slotId]) {
    const h = harness({ partyBase: 6 });
    const response = await h.route.POST({ json: async () => ({ slot_id: slotId, children: [{ id: 'child' }], payment_choice: 'counter', party_overlap_confirmed_slot: acknowledgment }) });
    assert.equal(response.status, acknowledgment === slotId ? 200 : 409);
    if (acknowledgment === slotId) assert.match(h.writes[0].notes, /Shared birthday party acknowledged:/);
    else { assert.equal((await response.json()).code, 'shared_party_confirmation'); assert.equal(h.writes.length, 0); }
  }
});

test('2027 bookings remain open through December 31 and stop at the 2028 boundary', async () => {
  assert.equal(schedule.SOFT_OPENING_END, '2028-01-01T00:00:00-05:00');
  for (const [startsAt, expected] of [['2027-12-31T15:00:00Z', 200], ['2028-01-01T15:00:00Z', 409]]) {
    const h = harness({ startsAt });
    const response = await h.route.POST({ json: async () => ({ slot_id: slotId, booking_source: 'public', children: [{ id: 'child' }], payment_choice: 'counter' }) });
    assert.equal(response.status, expected);
    await Promise.all(h.background);
  }
});
test('holiday final arrivals require agreement and save the actual closing time', async () => {
  for (const startsAt of ['2026-12-31T20:00:00Z', '2027-01-01T18:00:00Z']) {
    for (const agreement of [undefined, 'other', slotId]) {
      const h = harness({ startsAt });
      const response = await h.route.POST({ json: async () => ({ slot_id: slotId, children: [{ id: 'child' }], payment_choice: 'counter', special_closing_confirmed_slot: agreement }) });
      assert.equal(response.status, agreement === slotId ? 200 : 409);
      if (agreement === slotId) assert.match(h.writes[0].notes, /Early closing acknowledged/);
      else assert.equal(h.writes.length, 0);
      await Promise.all(h.background);
    }
  }
});
test('slot pagination includes late December beyond the database row limit and fails closed on page errors', async () => {
  const first = Array.from({ length: 1000 }, (_, id) => ({ id }));
  const ranges = [];
  const query = { then(resolve) { resolve({ data: first, error: null }); }, range(from, to) { ranges.push([from,to]); return Promise.resolve({ data: [{ id: 'dec31' }], error: null }); } };
  const result = await schedule.loadAllOpenPlaySlots(query);
  assert.equal(result.data.length, 1001);
  assert.equal(result.data.at(-1).id, 'dec31');
  assert.deepEqual(ranges, [[1000,1999]]);
  query.range = async () => ({ data: null, error: { message: 'unavailable' } });
  assert.equal((await schedule.loadAllOpenPlaySlots(query)).error.message, 'unavailable');
});

test('morning private last arrival requires the exact 11am acknowledgment before any booking write', async () => {
 const block=privacy.privatePartyWindow('2027-01-24T15:00:00Z');
 for(const agreement of [undefined,'2027-01-24T17:00:00.000Z',block.starts_at]) {
  const h=harness({startsAt:'2027-01-24T14:00:00Z',privateDays:[block]});
  const r=await h.route.POST({json:async()=>({slot_id:slotId,children:[{id:'child'}],payment_choice:'counter',private_closing_confirmed_at:agreement})});
  assert.equal(r.status,agreement===block.starts_at?200:409);
  assert.equal(h.writes.length,agreement===block.starts_at?1:0);
  await Promise.all(h.background);
 }
});


test('January 3 rejects missing or stale 11am consent and accepts exact 10:30am consent', async () => {
 const block=privacy.privatePartyWindow('2027-01-03T15:00:00Z');
 assert.equal(block.starts_at,'2027-01-03T15:30:00.000Z');
 for(const agreement of [undefined,'2027-01-03T16:00:00.000Z',block.starts_at]) {
  const h=harness({startsAt:'2027-01-03T14:00:00Z',privateDays:[block]});
  const r=await h.route.POST({json:async()=>({slot_id:slotId,children:[{id:'child'}],payment_choice:'counter',private_closing_confirmed_at:agreement})});
  assert.equal(r.status,agreement===block.starts_at?200:409);
  assert.equal(h.writes.length,agreement===block.starts_at?1:0);
  await Promise.all(h.background);
 }
});
