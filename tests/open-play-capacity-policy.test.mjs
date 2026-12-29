import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { loadModule } from './helpers/class-preregistration-harness.mjs';
const policy=loadModule('src/lib/open-play-reservations.ts');
const config=loadModule('src/lib/party-config.ts');
const previousMigration=fs.readFileSync('db/migrations/20261228_open_play_capacity_57_64.sql','utf8');
const migration=fs.readFileSync('db/migrations/20261229_open_play_midday_capacity.sql','utf8');
const iso=(date,h)=>config.toPartyDateTimeIso(date,h);

test('normal capacities use Eastern day/hour from December 29, including DST, weekends and year boundaries',()=>{
 for(const [date,expected] of [
  ['2026-12-29',[10,10,9,8,8,8,6,6]],
  ['2027-01-02',[10,10,9,8,8,8,7,7]],
  ['2027-01-03',[10,10,9,8,8,8,7,7]],
  ['2027-03-14',[10,10,9,8,8,8,7,7]],
  ['2027-03-15',[10,10,9,8,8,8,6,6]],
  ['2027-11-07',[10,10,9,8,8,8,7,7]],
 ]){
  const actual=Array.from({length:8},(_,i)=>policy.defaultOpenPlayCapacity(iso(date,i+9)));
  assert.deepEqual(actual,expected,date);assert.equal(actual.reduce((a,b)=>a+b),date==='2026-12-29'||date==='2027-03-15'?65:67);
 }
 assert.equal(policy.defaultOpenPlayCapacity(iso('2026-12-28',9)),6);
 assert.equal(policy.defaultOpenPlayCapacity(iso('2026-12-28',16)),6);
 assert.equal(policy.defaultOpenPlayCapacity(iso('2027-01-03',17)),6);
});

test('migration preserves history, manual limits, closures and bookings; party cancel/move restores the new defaults',async t=>{
 const db=new PGlite();t.after(()=>db.close());
 await db.exec(`create role anon; create role authenticated; create role service_role;
 create table party_bookings(id int primary key,start_time timestamptz,end_time timestamptz,status text,is_private bool default false);
 create table open_play_reservation_slots(id int primary key,starts_at timestamptz,ends_at timestamptz,capacity_children int not null default 6,capacity_total int,status text default 'open',notes text,is_soft_opening bool default true,updated_at timestamptz default now());
 create table open_play_reservations(id int primary key,slot_id int,child_count int,status text);
 insert into open_play_reservation_slots(id,starts_at,ends_at,notes)
 select d*100+h,make_timestamptz(2030,1,d,h,0,0,'America/New_York'),make_timestamptz(2030,1,d,h+1,0,0,'America/New_York'),'Keep me' from generate_series(4,6)d cross join generate_series(9,16)h;
 update open_play_reservation_slots set capacity_children=8 where extract(hour from starts_at at time zone 'America/New_York')=9;
 insert into open_play_reservation_slots(id,starts_at,ends_at,capacity_children) values(1,'2026-12-28T09:00-05','2026-12-28T10:00-05',8);
 update open_play_reservation_slots set capacity_children=2 where id=410;
 update open_play_reservation_slots set status='closed' where id=411;
 update open_play_reservation_slots set status='hidden' where id=412;
 insert into open_play_reservations values(1,510,5,'reserved');
 insert into party_bookings values(1,'2030-01-05T10:00-05','2030-01-05T13:00-05','confirmed',false),(2,'2030-01-05T15:00-05','2030-01-05T18:00-05','confirmed',false);`);
 for(const name of ['20261213_party_open_play_capacity.sql','20261216_party_arrival_lead_in_limits.sql','20261227_morning_private_2027.sql'])await db.exec(fs.readFileSync('db/migrations/'+name,'utf8'));
 const caps=async d=>(await db.query('select capacity_children as cap from open_play_reservation_slots where id between $1 and $2 order by id',[d*100+9,d*100+16])).rows.map(r=>r.cap);
 const reservations=(await db.query('select * from open_play_reservations')).rows;
 const preserved=(await db.query('select * from open_play_reservation_slots where id in (1,410,411,412) order by id')).rows;
 await db.exec(previousMigration);
 // An explicitly configured midday limit must survive the increase.
 await db.exec("update open_play_reservation_slots set capacity_children=5 where id=413;");
 const custom=(await db.query("select * from open_play_reservation_slots where id=413")).rows;
 await db.exec(migration);
 assert.deepEqual((await db.query("select * from open_play_reservation_slots where id=413")).rows,custom);
 assert.deepEqual(await caps(5),[4,3,3,3,8,4,3,3]);
 assert.deepEqual(await caps(6),[10,10,9,8,8,8,7,7]);
 assert.deepEqual((await db.query('select * from open_play_reservation_slots where id in (1,410,411,412) order by id')).rows,preserved);
 assert.deepEqual((await db.query('select * from open_play_reservations')).rows,reservations);
 assert.equal((await db.query('select party_base_capacity_children b from open_play_reservation_slots where id=510')).rows[0].b,10);
 await db.exec("update party_bookings set status='cancelled';");
 assert.deepEqual(await caps(5),[10,10,9,8,8,8,7,7]);
 await db.exec("insert into party_bookings values(3,'2030-01-06T10:00-05','2030-01-06T13:00-05','early_access_hold',true);");
 assert.deepEqual(await caps(6),[10,3,3,3,8,8,7,7]);
 await db.exec("update party_bookings set status='cancelled' where id=3;");
 assert.deepEqual(await caps(6),[10,10,9,8,8,8,7,7]);
 // Omitted default is date-aware; explicit lower owner limit remains an override.
 await db.exec("insert into open_play_reservation_slots(id,starts_at,ends_at) values(701,'2030-07-06T10:00-04','2030-07-06T11:00-04'); insert into open_play_reservation_slots(id,starts_at,ends_at,capacity_children) values(702,'2030-07-06T11:00-04','2030-07-06T12:00-04',2);");
 assert.equal((await db.query('select capacity_children c from open_play_reservation_slots where id=701')).rows[0].c,10);
 assert.equal((await db.query('select capacity_children c from open_play_reservation_slots where id=702')).rows[0].c,2);
 for(const date of ['2030-01-04','2030-01-05','2030-07-06'])for(let h=9;h<=16;h++)assert.equal((await db.query('select default_open_play_capacity($1) c',[iso(date,h)])).rows[0].c,policy.defaultOpenPlayCapacity(iso(date,h)));
 // Party added after the new policy, then cancelled, retains its new restoration base.
 await db.exec("insert into party_bookings values(4,'2030-07-06T10:00-04','2030-07-06T13:00-04','confirmed',false);");
 assert.equal((await db.query('select capacity_children c from open_play_reservation_slots where id=701')).rows[0].c,3);
 await db.exec("update party_bookings set status='cancelled' where id=4;");
 assert.equal((await db.query('select capacity_children c from open_play_reservation_slots where id=701')).rows[0].c,10);
 assert.equal((await db.query('select capacity_children c from open_play_reservation_slots where id=702')).rows[0].c,2);
 const before=(await db.query('select * from open_play_reservation_slots order by id')).rows;
 await db.exec(migration);
 assert.deepEqual((await db.query('select * from open_play_reservation_slots order by id')).rows,before);
 assert.deepEqual((await db.query('select * from open_play_reservations')).rows,reservations);
});
