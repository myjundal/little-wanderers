import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { loadSquareModules, ids } from './helpers/admission-pos-harness.mjs';

const route = 'src/app/api/admin/families/[id]/staff-notes/route.ts';
const params = { params: Promise.resolve({ id: ids.household }) };
const note = { support_flag: true, concern_flag: false, support_notes: 'Ask about communication preferences.', concern_notes: '', notes: '' };

test('anonymous and customer accounts cannot read or write private family notes', async () => {
  for (const status of [401, 403]) {
    let touched = false;
    const { load } = loadSquareModules({ mocks: { '@/lib/authz': {
      requireStaffContext: async () => ({ ok: false, response: Response.json({ ok: false }, { status }), get admin() { touched = true; throw Error('Database must not be reached'); } }),
    } } });
    const api = load(route);
    assert.equal((await api.GET(new Request('https://local'), params)).status, status);
    assert.equal((await api.PUT(new Request('https://local', { method: 'PUT', body: JSON.stringify(note) }), params)).status, status);
    assert.equal((await load('src/app/api/admin/families/staff-flags/route.ts').GET(new Request(`https://local?ids=${ids.household}`))).status, status);
    assert.equal(touched, false);
  }
});

test('batch badges contain short private previews and reject invalid family IDs', async () => {
  let selected;
  const { load } = loadSquareModules({ mocks: { '@/lib/authz': { requireStaffContext: async () => ({ ok: true, admin: {
    from(table) {
      assert.equal(table, 'staff_family_notes');
      return { select(fields) { selected = fields; return this; }, in: async () => ({ data: [{ household_id: ids.household, support_flag: true, concern_flag: false, support_notes: 'Written communication', notes: '' }], error: null }) };
    },
  } }) } } });
  const api = load('src/app/api/admin/families/staff-flags/route.ts');
  const result = await api.GET(new Request(`https://local?ids=${ids.household}`));
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('cache-control'), 'private, no-store');
  assert.equal(selected, 'household_id,support_flag,concern_flag,support_notes,concern_notes,notes');
  const item = (await result.json()).items[0];
  assert.equal(item.support_flag, true);
  assert.equal(item.preview, 'Written communication');
  assert.equal(item.support_notes, undefined);
  for (const value of ['', 'invalid', Array(101).fill(ids.household).join(',')]) assert.equal((await api.GET(new Request(`https://local?ids=${value}`))).status, 400);
});

test('staff can save notes, missing details and invalid payloads cannot overwrite them', async () => {
  let saved;
  const context = { ok: true, user: { id: ids.user }, admin: { from(table) {
    const query = { select() { return query; }, eq() { return query; },
      maybeSingle: async () => ({ data: table === 'households' ? { id: ids.household } : saved ?? null, error: null }),
      upsert(value) { saved = value; return query; }, single: async () => ({ data: saved, error: null }),
    }; return query;
  } } };
  const { load } = loadSquareModules({ mocks: { '@/lib/authz': { requireStaffContext: async () => context } } });
  const api = load(route);
  const put = body => api.PUT(new Request('https://local', { method: 'PUT', body: JSON.stringify(body) }), params);
  const response = await put(note);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.equal(saved.updated_by, ids.user);
  assert.equal(saved.household_id, ids.household);
  assert.equal((await api.GET(new Request('https://local'), params)).status, 200);
  for (const body of [{ ...note, support_notes: '  ' }, { ...note, concern_flag: true }, { ...note, notes: 'a'.repeat(4001) }, { ...note, household_id: ids.other }, null]) {
    assert.equal((await put(body)).status, 400);
    assert.equal(saved.support_notes, note.support_notes);
  }
  assert.equal((await api.GET(new Request('https://local'), { params: Promise.resolve({ id: 'invalid' }) })).status, 400);
});

test('database grants and RLS prevent customer direct access, including their own household', async () => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create table households(id uuid primary key); grant usage on schema public to anon, authenticated, service_role;
      insert into households values ('${ids.household}');`);
    const migration = await readFile(new URL('../db/migrations/20261214_private_family_notes.sql', import.meta.url), 'utf8');
    await db.exec(migration);
    await db.exec(migration);
    await db.exec(`set role service_role; insert into staff_family_notes(household_id, support_flag, support_notes) values ('${ids.household}', true, 'Private support note'); reset role;`);
    for (const role of ['anon', 'authenticated']) {
      await db.exec(`set role ${role}`);
      await assert.rejects(db.query('select * from staff_family_notes'), /permission denied/);
      await assert.rejects(db.query(`update staff_family_notes set notes='tamper' where household_id='${ids.household}'`), /permission denied/);
      await assert.rejects(db.query(`insert into staff_family_notes(household_id) values ('${ids.other}')`), /permission denied/);
      await db.exec('reset role');
    }
    assert.equal((await db.query('select support_notes from staff_family_notes')).rows[0].support_notes, 'Private support note');
  } finally { await db.close(); }
});
