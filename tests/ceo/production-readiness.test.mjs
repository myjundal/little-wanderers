import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {loadSquareModules} from '../helpers/admission-pos-harness.mjs';

test('unconfirmed initiative evidence stays null and cannot become a free zero-cost experiment',()=>{
 const {load}=loadSquareModules(),{initiativeSchema}=load('src/lib/ceo/validation.ts');
 const row=initiativeSchema.parse({id:'90000000-0000-4000-8000-000000000001',pillar:'operations',hypothesis:'Synthetic observation',change:'Synthetic configuration observed',primary_metric:'OBSERVATION',guardrails:'No operational action',status:'observed',result:'Not evaluated',evidence_quality:'observational',next_decision:'Confirm measurement window',review_cadence:'weekly'});
 for(const field of ['owner','start','end','baseline','comparison','cost_cents','due_date'])assert.equal(row[field],null);
 assert.equal(row.approval_status,'unknown');assert.deepEqual([...row.source_refs],[]);
 assert.equal(initiativeSchema.safeParse({...row,start:'2027-04-12',end:'2027-04-01'}).success,false);
 assert.equal(initiativeSchema.safeParse({...row,cost_cents:-1}).success,false);
 assert.equal(initiativeSchema.parse({...row,cost_cents:0}).cost_cents,0);
});

test('additive production schema preserves operational rows and denies browser roles',async()=>{
 const db=new PGlite();try{
  await db.exec('create role anon;create role authenticated;create role service_role;create table checkins(id integer);insert into checkins values(1),(2);');
  for(const file of ['20261210_ceo_command_center.sql','20261210_ceo_financial_ledger.sql','20261211_ceo_delivery_completion.sql'])await db.exec(fs.readFileSync('db/migrations/'+file,'utf8'));
  assert.equal((await db.query('select count(*)::int n from checkins')).rows[0].n,2);
  const tables=(await db.query("select relname,relrowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' and c.relname like 'ceo_%'")).rows;
  assert.equal(tables.length,10);assert.ok(tables.every(r=>r.relrowsecurity));
  for(const role of ['anon','authenticated']){
   await db.exec('set role '+role);
   for(const r of tables)await assert.rejects(db.query('select * from '+r.relname),e=>e.code==='42501');
   await assert.rejects(db.query("select ceo_finish_delivery('delivery:synthetic','90000000-0000-4000-8000-000000000001')"),e=>e.code==='42501');
   await db.exec('reset role');
  }
  const token='90000000-0000-4000-8000-000000000001';
  await db.query('select ceo_claim_run($1,$2,false)',['delivery:synthetic',token]);
  await db.query("update ceo_report_runs set lease_until=now()-interval '1 second' where run_key='delivery:synthetic'");
  assert.equal((await db.query('select ceo_finish_delivery($1,$2) ok',['delivery:synthetic',token])).rows[0].ok,false);
  const source='daily_operational:2027-04-01:2027-04-01:report-2.0.0';
  await db.query("insert into ceo_report_snapshots(run_key,cadence,period_start,period_end,version,report) values($1,'daily','2027-04-01','2027-04-01','metric-1.0.0',$2)",[source,JSON.stringify({report_version:'report-2.0.0',report_type:'daily_operational'})]);
  assert.equal((await db.query('select ceo_pending_publications() pending')).rows[0].pending.length,1);
  await db.query('select ceo_claim_run($1,$2,false)',['delivery:synthetic-revision',token]);
  assert.equal((await db.query('select ceo_finish_delivery($1,$2,$3,2) ok',['delivery:synthetic-revision',token,source])).rows[0].ok,false);
  assert.equal((await db.query('select ceo_pending_publications() pending')).rows[0].pending.length,1);
  assert.equal((await db.query('select ceo_finish_delivery($1,$2,$3,1) ok',['delivery:synthetic-revision',token,source])).rows[0].ok,true);
  assert.equal((await db.query('select ceo_pending_publications() pending')).rows[0].pending.length,0);
  await db.query('update ceo_report_snapshots set revision=2 where run_key=$1',[source]);
  assert.equal((await db.query('select ceo_pending_publications() pending')).rows[0].pending.length,1);
  assert.equal((await db.query('select config from ceo_config')).rows[0].config.schedules_enabled,false);
 }finally{await db.close();}
});
