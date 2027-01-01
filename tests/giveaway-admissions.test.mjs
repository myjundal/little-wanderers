import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { loadSquareModules } from './helpers/admission-pos-harness.mjs';

const migration = await readFile(new URL('../db/migrations/20261220_giveaway_admissions.sql', import.meta.url), 'utf8');
const family = '10000000-0000-4000-8000-000000000001';
const other = '10000000-0000-4000-8000-000000000002';
const owner = '20000000-0000-4000-8000-000000000001';
const child = n => `30000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
async function fixture(t) {
  const db = new PGlite(); t.after(() => db.close());
  await db.exec(`create role anon; create role authenticated; create role service_role;
    create schema auth; create table auth.users(id uuid primary key);
    create table households(id uuid primary key);
    create table people(id uuid primary key,household_id uuid references households,role text,birthdate date);
    create table checkins(id uuid primary key default gen_random_uuid(), household_id uuid,person_id uuid,
      price_cents int,payment_status text,checked_in_at timestamptz default now(),square_order_id text,
      admission_attempt_id uuid,membership_applied boolean default false,square_environment text,notes text);
    create table occupancy_events(event_type text,delta int,created_by uuid);
    -- Minimal installed RPC boundary: existing checks precede insert; occupancy
    -- and the returned payment status follow it. The migration patches this RPC.
    create function checkin_person(p_person_id uuid,p_staff_user_id uuid,p_staff_role text,p_source text,
      p_waiver_version text,p_environment text default 'production') returns jsonb language plpgsql as $$
    declare checkin_id uuid; amount int:=1600; pay_status text:='due';
    begin
      if p_waiver_version<>'current' then return jsonb_build_object('ok',false,'code','waiver_required');end if;
      if exists(select 1 from checkins where person_id=p_person_id and checked_in_at::date=current_date) then
        return jsonb_build_object('ok',false,'code','already_checked_in');end if;
      insert into checkins(household_id,person_id,price_cents,payment_status)
        select household_id,id,amount,pay_status from people where id=p_person_id returning id into checkin_id;
      insert into public.occupancy_events(event_type,delta,created_by) values('checkin_increment',1,p_staff_user_id);
      return jsonb_build_object('ok',true,'checkin_id',checkin_id,'price_cents',amount,'payment_status',pay_status);
    end;$$;
    insert into households values('${family}'),('${other}');insert into auth.users values('${owner}');
    insert into people select ('30000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'${family}','child',current_date-interval '2 years' from generate_series(1,12)n;`);
  await db.exec(migration);
  await db.query(`insert into giveaway_admissions(grant_key,household_id,environment,granted_by,reason,granted_at)
    values('award-1',$1,'production',$2,'Owner authorized giveaway',now()-interval '1 hour'),
      ('award-2',$1,'production',$2,'Owner authorized giveaway',now()-interval '1 hour')`,[family,owner]);
  return db;
}
async function visit(db,n,overrides={}) {
  const row={household_id:family,person_id:child(n),price_cents:1600,payment_status:'due',notes:'Existing note',...overrides};
  const keys=Object.keys(row);
  return (await db.query(`insert into checkins(${keys.join(',')}) values(${keys.map((_,i)=>`$${i+1}`).join(',')}) returning *`,Object.values(row))).rows[0];
}
const apply=async(db,id,environment='production')=>(await db.query('select apply_giveaway_admission($1,$2) as applied',[id,environment])).rows[0].applied;
const used=async db=>Number((await db.query('select count(*) n from giveaway_admissions where used_checkin_id is not null')).rows[0].n);

test('the installed RPC returns Included for exactly two admissions, then charges normally; rescans do not spend again',async t=>{
  const db=await fixture(t);
  const scan=async n=>(await db.query('select checkin_person($1,$2,$3,$4,$5) result',[child(n),owner,'owner','qr','current'])).rows[0].result;
  for(const n of [1,2]) {
    const result=await scan(n);assert.equal(result.ok,true);assert.equal(result.payment_status,'covered');assert.equal(result.price_cents,0);
    const saved=(await db.query('select * from checkins where id=$1',[result.checkin_id])).rows[0];
    assert.equal(saved.payment_status,'covered');assert.equal(saved.membership_applied,false);assert.equal(saved.square_order_id,null);
    assert.match(saved.notes,/Giveaway admission included: award-/);
    assert.equal((await scan(n)).code,'already_checked_in');
  }
  const third=await scan(3);assert.equal(third.payment_status,'due');assert.equal(third.price_cents,1600);
  assert.equal(await used(db),2);assert.equal((await db.query('select count(*) n from occupancy_events')).rows[0].n,3);
});

test('waiver rejection, other households, adults, free infants, existing coverage and payments preserve the award',async t=>{
  const db=await fixture(t);
  const rejected=(await db.query('select checkin_person($1,$2,$3,$4,$5) result',[child(1),owner,'owner','qr','expired'])).rows[0].result;
  assert.equal(rejected.code,'waiver_required');
  await db.query("update people set role='adult' where id=$1",[child(1)]);
  await db.query("update people set birthdate=current_date-interval '6 months' where id=$1",[child(2)]);
  for(const [n,overrides] of [[1,{}],[2,{}],[3,{payment_status:'prepaid',square_order_id:'real-order'}],
    [4,{payment_status:'covered',price_cents:0,membership_applied:true}],[5,{payment_status:'paid'}],
    [6,{household_id:other}],[7,{admission_attempt_id:'40000000-0000-4000-8000-000000000001'}],
    [8,{square_environment:'sandbox'}],[9,{checked_in_at:new Date(Date.now()-86400000).toISOString()}]]) {
    const v=await visit(db,n,overrides);assert.equal(await apply(db,v.id),false,`Unexpected consumption for ${n}`);
  }
  const v=await visit(db,10);assert.equal(await apply(db,v.id,'sandbox'),false);
  assert.equal(await used(db),0);assert.equal(await apply(db,v.id),true);
});

test('redemption is idempotent, preserves notes, and a failed transaction restores the benefit and attendance',async t=>{
  const db=await fixture(t);const v=await visit(db,1);
  await db.exec('begin');assert.equal(await apply(db,v.id),true);await db.exec('rollback');assert.equal(await used(db),0);
  assert.equal((await db.query('select payment_status from checkins where id=$1',[v.id])).rows[0].payment_status,'due');
  assert.equal(await apply(db,v.id),true);assert.equal(await apply(db,v.id),false);assert.equal(await used(db),1);
  const saved=(await db.query('select * from checkins where id=$1',[v.id])).rows[0];assert.match(saved.notes,/^Existing note\nGiveaway admission included:/);
  const duplicate=await visit(db,1);assert.equal(await apply(db,duplicate.id),false);assert.equal(await used(db),1);
  const redemption=(await db.query('select * from giveaway_admissions where used_checkin_id=$1',[v.id])).rows[0];
  assert.equal(redemption.original_amount_cents,1600);assert(redemption.used_at);
});

test('one child can use the remaining admission on another day; visits before the grant cannot consume it',async t=>{
  const db=await fixture(t);const v=await visit(db,1);assert.equal(await apply(db,v.id),true);
  await db.query("update checkins set checked_in_at=checked_in_at-interval '1 day' where id=$1",[v.id]);
  const next=await visit(db,1);assert.equal(await apply(db,next.id),true);assert.equal(await used(db),2);
  const db2=await fixture({after:fn=>t.after(fn)});
  await db2.exec("update giveaway_admissions set granted_at=now()+interval '1 hour'");
  const old=await visit(db2,1);assert.equal(await apply(db2,old.id),false);
});

test('customers cannot read, issue, alter or redeem awards; repeated migration does not duplicate the RPC hook',async t=>{
  const db=await fixture(t);
  for(const role of ['anon','authenticated']) {
    for(const sql of ['select * from giveaway_admissions',"insert into giveaway_admissions(grant_key) values('fake')",
      "update giveaway_admissions set used_checkin_id=null",'select apply_giveaway_admission(null,\'production\')']) {
      await db.exec(`set role ${role}`);await assert.rejects(db.exec(sql),/permission denied/);await db.exec('reset role');
    }
  }
  await db.exec(migration);
  const definition=(await db.query("select pg_get_functiondef('checkin_person(uuid,uuid,text,text,text,text)'::regprocedure) definition")).rows[0].definition;
  assert.equal(definition.split('public.apply_giveaway_admission(checkin_id,p_environment)').length-1,1);
  const {load}=loadSquareModules();assert.equal(load('src/lib/admission-payment-status.ts').admissionPaymentLabel({payment_status:'covered',price_cents:0,membership_applied:false}),'Included');
});
