import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSquareModules } from './helpers/admission-pos-harness.mjs';

const details = { reservationId: 'visit', email: 'parent@example.test', guardianName: '<Family>', childNames: [], childCount: 1, adultCount: 2, startTime: '2026-12-26T14:00:00Z', endTime: '2026-12-26T15:00:00Z', amountCents: 1600, paymentStatus: 'paid', paymentChoice: 'now' };
function setup() {
  const loader = loadSquareModules({ mocks: { '@/lib/email-campaigns': {}, '@/lib/open-play-confirmation': {} } });
  const lib = loader.load('src/lib/open-play-reminders.ts');
  const rows = new Map(); const calls = [];
  const store = {
    get: async id => structuredClone(rows.get(id) || null),
    insert: async (id, row) => { if (!rows.has(id)) rows.set(id, structuredClone(row)); },
    cas: async (id, prior, row) => { if (JSON.stringify(rows.get(id)) !== JSON.stringify(prior)) return false; rows.set(id, structuredClone(row)); return true; },
  };
  const now = new Date('2026-12-25T14:00:00Z');
  const input = { id: lib.openPlayReminderId(details.reservationId, details.startTime), details, store, from: 'Little Wanderers <hello@example.test>', revalidate: async () => details, send: async (mail, key) => { calls.push({ mail, key }); return { ok: true, id: 'resend-id' }; }, now };
  return { ...lib, rows, calls, input };
}

test('24-hour window boundaries, Eastern winter/summer dates and changed-start identity', () => {
  const h = setup();
  assert.equal(h.isOpenPlayReminderDue(details.startTime, new Date('2026-12-25T13:59:59Z')), false);
  assert.equal(h.isOpenPlayReminderDue(details.startTime, h.input.now), true);
  assert.equal(h.isOpenPlayReminderDue(details.startTime, new Date(details.startTime)), false);
  assert.equal(h.isOpenPlayReminderDue('2027-07-04T13:00:00Z', new Date('2027-07-03T13:00:00Z')), true);
  assert.equal(h.openPlayReminderId('visit', details.startTime), h.openPlayReminderId('visit', '2026-12-26T09:00:00-05:00'));
  assert.notEqual(h.openPlayReminderId('visit', details.startTime), h.openPlayReminderId('visit', '2026-12-27T14:00:00Z'));
  const mail = h.renderOpenPlayReminder(details);
  assert.match(mail.html, /Saturday, December 26, 2026/);
  assert.match(mail.html, /9:00 AM–10:00 AM Eastern/);
  assert.match(mail.html, /&lt;Family&gt;/);
  assert.match(mail.html, /Plans changed\? No worries!/);
  assert.match(mail.html, /landing\?manage=visit#open-play-visits/);
  assert.match(mail.html, /Change my reservation/);
  assert.doesNotMatch(mail.html, /tomorrow|paid|pay now|Payment pending|<Family>/i);
  const summer = h.renderOpenPlayReminder({ ...details, startTime: '2027-07-04T13:00:00Z', endTime: '2027-07-04T14:00:00Z', closingTime: '2027-07-04T20:00:00Z' });
  assert.match(summer.html, /9:00 AM–10:00 AM/); assert.match(summer.html, /closes at 4:00 PM/);
});

test('paid, unpaid, pending online and covered visits all send once, including concurrent runs', async () => {
  for (const [paymentStatus, paymentChoice] of [['paid','now'], ['due','counter'], ['due','now'], ['covered','membership']]) {
    const h = setup(); const current = { ...details, paymentStatus, paymentChoice };
    const input = { ...h.input, details: current, revalidate: async () => current };
    await Promise.all([h.deliverOpenPlayReminder(input), h.deliverOpenPlayReminder(input)]);
    assert.equal(h.calls.length, 1);
    assert.equal(await h.deliverOpenPlayReminder(input), 'already_sent');
    assert.equal(h.rows.get(input.id).state, 'sent');
  }
});

test('cancellation, moved date and past start are rechecked immediately before sending', async () => {
  for (const current of [null, { ...details, startTime: '2026-12-27T14:00:00Z' }, { ...details, startTime: '2026-12-24T14:00:00Z' }]) {
    const h = setup();
    assert.equal(await h.deliverOpenPlayReminder({ ...h.input, revalidate: async () => current }), 'skipped');
    assert.equal(h.calls.length, 0);
  }
});

test('uncertain provider responses retain the same key/payload and stop after the deduplication window', async () => {
  const h = setup();
  const send = async (mail, key) => { h.calls.push({ mail, key }); if (h.calls.length === 1) throw Error('timeout'); return { ok: true, id: 'resend-id' }; };
  assert.equal(await h.deliverOpenPlayReminder({ ...h.input, send }), 'retry');
  assert.equal(await h.deliverOpenPlayReminder({ ...h.input, send }), 'in_progress');
  assert.equal(await h.deliverOpenPlayReminder({ ...h.input, send, now: new Date('2026-12-25T14:11:00Z') }), 'sent');
  assert.deepEqual(h.calls[0], h.calls[1]);
  const old = setup(); await old.deliverOpenPlayReminder({ ...old.input, send: async () => { throw Error('timeout'); } });
  assert.equal(await old.deliverOpenPlayReminder({ ...old.input, now: new Date('2026-12-26T13:01:00Z') }), 'review');
  assert.equal(old.calls.length, 0);
});

test('changed recipient after uncertain submission is held for review', async () => {
  const h = setup();
  await h.deliverOpenPlayReminder({ ...h.input, send: async () => { throw Error('timeout'); } });
  assert.equal(await h.deliverOpenPlayReminder({ ...h.input, now: new Date('2026-12-25T14:11:00Z'), revalidate: async () => ({ ...details, email: 'other@example.test' }) }), 'review');
  assert.equal(h.calls.length, 0);
});

test('scheduler requires a purpose-bound credential, production and explicit dry_run', async () => {
  const calls = [];
  const loader = loadSquareModules({ env: { RESEND_API_KEY: 'test-key', VERCEL_ENV: 'production' }, mocks: {
    '@/lib/supabase/admin': { createAdminSupabaseClient: () => ({}) },
    '@/lib/open-play-reminders': { runOpenPlayReminders: async input => { calls.push(input); return { ok: true, sent: 0 }; } },
  } });
  const auth = loader.load('src/lib/open-play-reminder-auth.ts');
  const route = loader.load('src/app/api/open-play-reminders/route.ts');
  const request = (token, body) => new Request('https://example.test/api/open-play-reminders', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  for (const token of ['', 'test-key', '0'.repeat(64)]) assert.equal((await route.POST(request(token, { dry_run: false }))).status, 401);
  const token = auth.openPlayReminderTriggerToken();
  assert.equal((await route.POST(request(token, {}))).status, 400);
  loader.env.VERCEL_ENV = 'preview'; assert.equal((await route.POST(request(token, { dry_run: false }))).status, 409);
  loader.env.VERCEL_ENV = 'production'; assert.equal((await route.POST(request(token, { dry_run: true }))).status, 200);
  assert.equal(calls.length, 1); assert.equal(calls[0].dryRun, true);
});
