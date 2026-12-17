import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const migration = await readFile(new URL('../db/migrations/20261213_party_open_play_capacity.sql', import.meta.url), 'utf8');
const morningMigration = await readFile(new URL('../db/migrations/20261216_morning_party_arrival_capacity.sql', import.meta.url), 'utf8');

const leadInMigration = await readFile(new URL('../db/migrations/20261216_party_arrival_lead_in_limits.sql', import.meta.url), 'utf8');

test('party days allow four in the lead-in hour then three until the party ends, preserving bookings and normal limits', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated;
      create table public.party_bookings (id int primary key, start_time timestamptz, end_time timestamptz, status text, is_private boolean default false);
      create table public.open_play_reservation_slots (id int primary key, starts_at timestamptz, ends_at timestamptz, capacity_children int, capacity_total int, status text default 'open', notes text);
      create table public.open_play_reservations (id int primary key, slot_id int, child_count int, status text);
      insert into open_play_reservation_slots(id,starts_at,ends_at,capacity_children,notes)
      select d*100+h, make_timestamptz(2030,1,d,h,0,0,'America/New_York'), make_timestamptz(2030,1,d,h+1,0,0,'America/New_York'),8,'Keep notes'
      from generate_series(5,6) d cross join generate_series(9,17) h;
      insert into open_play_reservations values (1,509,5,'reserved');
      insert into party_bookings values (1,'2030-01-05T11:00-05:00','2030-01-05T14:00-05:00','confirmed',false),
        (2,'2030-01-05T15:00-05:00','2030-01-05T18:00-05:00','confirmed',true);
    `);
    await db.exec(migration);
    await db.exec(morningMigration);
    await db.exec(leadInMigration);
    const caps = async day => (await db.query('select capacity_children as cap from open_play_reservation_slots where id between $1 and $2 order by id',[day*100+9,day*100+17])).rows.map(s=>s.cap);
    assert.deepEqual(await caps(5),[4,3,3,3,3,4,3,3,3]);
    assert.deepEqual(await caps(6),[8,8,8,8,8,8,8,8,8]);
    assert.deepEqual((await db.query('select * from open_play_reservations')).rows,[{id:1,slot_id:509,child_count:5,status:'reserved'}]);
    await db.exec("update open_play_reservation_slots set status='closed',capacity_children=2 where id=510;");
    assert.equal((await db.query('select capacity_children from open_play_reservation_slots where id=510')).rows[0].capacity_children,2);
    await db.exec("update party_bookings set start_time='2030-01-06T10:00-05:00',end_time='2030-01-06T13:00-05:00' where id=1;");
    assert.deepEqual(await caps(5),[8,2,8,8,8,4,3,3,3]);
    assert.deepEqual(await caps(6),[4,3,3,3,8,8,8,8,8]);
    await db.exec("update party_bookings set status='cancelled' where id=1;");
    assert.deepEqual(await caps(6),[8,8,8,8,8,8,8,8,8]);
    await db.exec("insert into party_bookings values (4,'2030-01-06T15:00-05:00','2030-01-06T18:00-05:00','confirmed',false);");
    assert.deepEqual(await caps(6),[8,8,8,8,8,4,3,3,3]);
    await db.exec("update party_bookings set status='cancelled' where id=4;");
    assert.deepEqual(await caps(6),[8,8,8,8,8,8,8,8,8]);
    await db.exec("insert into party_bookings values (3,'2030-07-06T11:00-04:00','2030-07-06T14:00-04:00','early_access_hold',false); insert into open_play_reservation_slots(id,starts_at,ends_at,capacity_children) values (709,'2030-07-06T09:00-04:00','2030-07-06T10:00-04:00',6);");
    assert.equal((await db.query('select capacity_children from open_play_reservation_slots where id=709')).rows[0].capacity_children,4);
    await db.exec(morningMigration);
    await db.exec(leadInMigration);
    assert.equal((await db.query('select party_base_capacity_children from open_play_reservation_slots where id=709')).rows[0].party_base_capacity_children,6);
    await db.exec('delete from party_bookings where id=3;');
    assert.equal((await db.query('select capacity_children from open_play_reservation_slots where id=709')).rows[0].capacity_children,6);
    assert((await db.query('select notes,status from open_play_reservation_slots where id between 509 and 517')).rows.every(s=>s.notes==='Keep notes'));
  } finally { await db.close(); }
});

test('party events cap the correct Eastern arrival windows and preserve existing bookings', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated;
      create table public.party_bookings (id int primary key, start_time timestamptz, end_time timestamptz, status text, is_private boolean default false);
      create table public.open_play_reservation_slots (id int primary key, starts_at timestamptz, ends_at timestamptz, capacity_children int, capacity_total int, status text default 'open', notes text);
      create table public.open_play_reservations (id int primary key, slot_id int, child_count int, status text);
      insert into public.open_play_reservation_slots(id, starts_at, ends_at, capacity_children, notes)
      select h, make_timestamptz(2030, 1, 5, h, 0, 0, 'America/New_York'), make_timestamptz(2030, 1, 5, h+1, 0, 0, 'America/New_York'), 6, 'Original notes' from generate_series(9,17) h;
      insert into public.open_play_reservations values (1,10,5,'reserved');
      insert into public.party_bookings values (1,'2030-01-05T10:00-05:00','2030-01-05T13:00-05:00','confirmed',false);
    `);
    await db.exec(migration);
    const slots = async () => (await db.query('select id, capacity_children as cap, party_base_capacity_children as base, status, notes from open_play_reservation_slots order by id')).rows;
    const caps = async () => (await slots()).map(s => s.cap);
    assert.deepEqual(await caps(), [6,3,3,3,6,6,6,6,6]);
    assert.deepEqual((await db.query('select * from open_play_reservations')).rows, [{id:1,slot_id:10,child_count:5,status:'reserved'}]);
    assert((await slots()).every(s => s.notes === 'Original notes' && s.status === 'open'));
    // Afternoon party inserts apply immediately, including a private party,
    // without reopening a closed arrival window or capping 5–6 PM.
    await db.exec("update open_play_reservation_slots set status='closed' where id=16; insert into party_bookings values (2,'2030-01-05T15:00-05:00','2030-01-05T18:00-05:00','confirmed',true);");
    assert.deepEqual(await caps(), [6,3,3,3,6,6,3,3,6]);
    assert.equal((await slots()).find(s => s.id === 16).status, 'closed');
    // New slots created after the party and a lower manual limit both work.
    await db.exec("insert into open_play_reservation_slots(id,starts_at,ends_at,capacity_children) values (99,'2030-01-05T11:00-05:00','2030-01-05T12:00-05:00',2);");
    assert.equal((await slots()).find(s => s.id === 99).cap, 2);
    await db.exec('update open_play_reservation_slots set capacity_children=5 where id=10;');
    assert.equal((await slots()).find(s => s.id === 10).cap, 3);
    await db.exec("update party_bookings set start_time='2030-01-06T10:00-05:00',end_time='2030-01-06T13:00-05:00' where id=1;");
    assert.equal((await slots()).find(s => s.id === 10).cap, 5);
    assert.equal((await slots()).find(s => s.id === 11).cap, 6);
    await db.exec("update party_bookings set status='cancelled' where id=2;");
    assert.equal((await slots()).find(s => s.id === 15).cap, 6);
    // Held parties cap, duplicate parties do not restore until the last leaves.
    await db.exec("insert into party_bookings values (3,'2030-01-05T10:00-05:00','2030-01-05T13:00-05:00','early_access_hold',false),(4,'2030-01-05T10:00-05:00','2030-01-05T13:00-05:00','pending',false);");
    await db.exec('delete from party_bookings where id=3;');
    assert.equal((await slots()).find(s => s.id === 10).cap, 3);
    await db.exec('delete from party_bookings where id=4;');
    assert.equal((await slots()).find(s => s.id === 10).cap, 5);
    assert.equal((await slots()).find(s => s.id === 99).cap, 2);
    // Summer Eastern time, new slots after party, and re-running migration.
    await db.exec("insert into party_bookings values (5,'2030-07-06T10:00-04:00','2030-07-06T13:00-04:00','confirmed',false); insert into open_play_reservation_slots(id,starts_at,ends_at,capacity_children) values (100,'2030-07-06T10:00-04:00','2030-07-06T11:00-04:00',6);");
    assert.equal((await slots()).find(s => s.id === 100).cap, 3);
    await db.exec(migration);
    assert.equal((await slots()).find(s => s.id === 100).base, 6);
    await db.exec("update party_bookings set status='cancelled' where id=5;");
    assert.equal((await slots()).find(s => s.id === 100).cap, 6);
    // Historical windows are never changed by backfills or party updates.
    await db.exec("insert into party_bookings values (6,'2020-01-05T10:00-05:00','2020-01-05T13:00-05:00','confirmed',false); insert into open_play_reservation_slots(id,starts_at,ends_at,capacity_children) values (101,'2020-01-05T10:00-05:00','2020-01-05T11:00-05:00',6);");
    assert.equal((await slots()).find(s => s.id === 101).cap, 6);
  } finally { await db.close(); }
});
