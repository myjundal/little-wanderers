import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const migration = fs.readFileSync('db/migrations/20261128_separate_caregiver_waivers.sql', 'utf8');
const household = '10000000-0000-0000-0000-000000000001';
const staff = '10000000-0000-0000-0000-000000000002';
const first = '10000000-0000-0000-0000-000000000003';
const second = '10000000-0000-0000-0000-000000000004';

test('installed check-in accepts separate current signed coverage and preserves staff, duplicates, pricing and occupancy', async t => {
  const db = new PGlite(); t.after(() => db.close());
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth; create table auth.users(id uuid primary key);
    create table households(id uuid primary key);
    create table people(id uuid primary key,household_id uuid,role text,birthdate date,first_name text,last_name text);
    create table roles(id uuid,role text); create table user_roles(user_id uuid,role text);
    create table memberships(person_id uuid,household_id uuid,renews_at timestamptz);
    create table waivers(household_id uuid,waiver_version text,signed_at timestamptz,waiver_expires_at timestamptz,electronic_signature text,covered_person_ids uuid[]);
    create table checkins(id uuid primary key default gen_random_uuid(),person_id uuid,checked_in_at timestamptz default now(),price_cents integer,membership_applied boolean,source text);
    create table occupancy_events(event_type text,delta integer,created_by uuid);
  `);
  await db.exec(fs.readFileSync('db/migrations/20261028_launch_checkin.sql', 'utf8'));
  const before = (await db.query("select pg_get_functiondef(oid) definition from pg_proc where proname='checkin_person'")).rows[0].definition;
  await db.exec(migration); await db.exec(migration);
  const after = (await db.query("select pg_get_functiondef(oid) definition from pg_proc where proname='checkin_person'")).rows[0].definition;
  assert(after.includes('public.family_has_current_waivers(person.household_id,p_waiver_version)'));
  assert.equal(after.slice(after.indexOf("then return jsonb_build_object('ok',false,'error','A parent")), before.slice(before.indexOf("then return jsonb_build_object('ok',false,'error','A parent")));
  await db.query('insert into households values($1)', [household]);
  await db.query('insert into auth.users values($1)', [staff]);
  await db.query("insert into roles values($1,'staff')", [staff]);
  await db.query("insert into people(id,household_id,role,birthdate) values($1,$3,'child','2023-01-01'),($2,$3,'child','2024-01-01')", [first, second, household]);
  const checkin = (person=first, actor=staff) => db.query("select checkin_person($1,$2,'staff','staff_manual','current') result", [person,actor]).then(r=>r.rows[0].result);
  assert.equal((await checkin()).code, 'waiver_required');
  await db.query("insert into waivers values($1,'current',now()-interval '1 day',now()+interval '30 days','Grandmother',array[$2]::uuid[])", [household,first]);
  assert.equal((await checkin()).code, 'waiver_required');
  await db.query("insert into waivers values($1,'current',now()-interval '1 minute',now()+interval '30 days','Father',array[$2]::uuid[])", [household,second]);
  for (const update of ["waiver_version='old'", "signed_at=now()+interval '1 minute'", "waiver_expires_at=now()", "electronic_signature=''", "household_id='10000000-0000-0000-0000-000000000099'"]) {
    await db.exec('begin');
    await db.exec("update waivers set "+update+" where electronic_signature='Father'");
    assert.equal((await checkin()).code, 'waiver_required');
    await db.exec('rollback');
  }
  assert.equal((await checkin(first,second)).code, 'forbidden');
  const result=await checkin(); assert.equal(result.ok,true);assert.equal(result.price_cents,1600);
  assert.equal((await checkin()).code,'already_checked_in');
  assert.equal((await checkin(second)).price_cents,1000);
  assert.equal((await db.query('select sum(delta)::int n from occupancy_events')).rows[0].n,2);
  assert.deepEqual((await db.query('select cardinality(covered_person_ids) n from waivers')).rows.map(r=>r.n),[1,1]);
});
