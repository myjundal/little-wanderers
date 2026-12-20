import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSquareModules, ids } from './helpers/admission-pos-harness.mjs';
import { memoryAdmin } from './helpers/family-memory-admin.mjs';
const waiverId = '50000000-0000-4000-8000-000000000001';
const path = 'src/app/api/admin/families/[id]/waiver-link/route.ts';
const params = { params: Promise.resolve({ id: ids.household }) };
const request = body => new Request('http://localhost', { method: 'POST', body: JSON.stringify(body ?? { waiver_id: waiverId, confirmed: true }) });
function setup({ allowed = true, signed = true, match = ids.household, expired = false } = {}) {
  const db = { households: [{ id: ids.household, email: 'jenna@example.test' }], people: [], waivers: [{ id: waiverId,
    household_id: ids.other, source: 'guest_website', email: 'jenna@example.test', parent_name: 'Jenna Tripsas',
    electronic_signature: signed ? 'Jenna Tripsas' : null, waiver_version: '2026-10-28',
    signed_at: new Date(Date.now() - 60000).toISOString(), waiver_expires_at: new Date(Date.now() + (expired ? -1 : 1) * 86400000).toISOString(),
    agreement_snapshot: { children: [{ first_name: 'April', last_name: 'Dworkin', birthdate: '2023-09-09' }], paragraphs: ['private legal text'] },
  }] };
  const calls = [];
  const route = loadSquareModules({ mocks: {
    '@/lib/authz': { requireStaffContext: async () => allowed ? { ok: true, admin: memoryAdmin(db), user: { id: ids.user } } : { ok: false, response: Response.json({}, { status: 403 }) } },
    '@/lib/guest-family-reconciliation': { identityName: s => (s ?? '').toLowerCase(), reconcileGuestWaiverFamily: async (...args) => {
      calls.push(args.slice(1)); return { status: args[2] ? 'linked' : 'match', household_id: match };
    } },
  } }).load(path);
  return { route, calls };
}
test('both waiver-link endpoints reject unauthorized requests before reading records', async () => {
  const { route, calls } = setup({ allowed: false });
  assert.equal((await route.GET(new Request('http://localhost'), params)).status, 403);
  assert.equal((await route.POST(request(), params)).status, 403); assert.equal(calls.length, 0);
});
test('staff confirmation requires actual current signature and a unique target match', async () => {
  for (const options of [{ signed: false }, { expired: true }, { match: ids.other }]) {
    const { route, calls } = setup(options);
    assert.equal((await route.POST(request(), params)).status, 409);
    assert.ok(calls.every(call => call[1] === false));
  }
  const { route, calls } = setup();
  assert.equal((await route.POST(request({ waiver_id: waiverId, confirmed: false }), params)).status, 400);
  assert.equal((await route.POST(request(), params)).status, 200);
  assert.deepEqual(calls[1], [waiverId, true, false, ids.user, ids.household]);
});
test('review returns only current signed matches and omits original legal snapshots', async () => {
  for (const options of [{}, { signed: false }, { expired: true }, { match: ids.other }]) {
    const { route } = setup(options);
    const response = await route.GET(new Request('http://localhost'), params);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    const body = await response.json();
    assert.equal(body.items.length, Object.keys(options).length ? 0 : 1);
    assert.ok(!JSON.stringify(body).includes('private legal text'));
  }
});
