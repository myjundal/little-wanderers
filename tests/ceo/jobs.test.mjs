import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { loadSquareModules, localSquareAdmin } from '../helpers/admission-pos-harness.mjs';
import { empty,config,revenue,asOf } from './fixtures.mjs';
let db,admin,facts,fail;
const c={...config(),schedules_enabled:true};
const setup=()=>{
 const modules=loadSquareModules({now:asOf,mocks:{
  '@/lib/ceo/store':{loadConfig:async()=>c,storedFacts:async()=>{if(fail)throw Error('Synthetic storage failure with private details');return facts;},storedVisitEvidence:async()=>[],financeFor:async()=>undefined,saveDaily:async(a,f,e)=>{await a.rpc('ceo_save_day',{p_date:f.date,p_version:f.version,p_fact:f,p_evidence:e});facts=facts.filter(r=>r.date!==f.date);facts.push(f);}},
  '@/lib/ceo/data':{loadEvidence:async()=>empty()},
  '@/lib/service-day-revenue-data':{getServiceDayRevenue:async()=>revenue()},
 }});return modules;
};
test.before(async()=>{db=new PGlite();await db.exec('create role anon;create role authenticated;create role service_role;');await db.exec(fs.readFileSync('db/migrations/20261210_ceo_command_center.sql','utf8'));admin=localSquareAdmin(db);facts=[];fail=false;});
test.after(async()=>{await db.close();});
test('shared report runner saves a private snapshot once, reruns skip, explicit restatement increments revision',async()=>{
 const {load}=setup(),jobs=load('src/lib/ceo/jobs.ts');await jobs.refreshDate(admin,'2027-04-01');const p={start:'2027-04-01',end:'2027-04-01'};
 const first=await jobs.runReport(admin,c,'daily',p);assert.equal(first.claimed,true);assert.equal((await jobs.runReport(admin,c,'daily',p)).claimed,false);
 await jobs.runReport(admin,c,'daily',p,true);const r=await db.query('select revision,report from ceo_report_snapshots where run_key=$1',[jobs.runKey('daily',p)]);assert.equal(r.rows[0].revision,2);assert.ok(!JSON.stringify(r.rows[0].report).includes('household_id'));
});
test('generation failures record sanitized error and retry time; raw failure details are not persisted',async()=>{
 const {load}=setup(),jobs=load('src/lib/ceo/jobs.ts');fail=true;await assert.rejects(jobs.runReport(admin,c,'daily',{start:'2027-04-02',end:'2027-04-02'}),/retry/);fail=false;
 const r=(await db.query("select * from ceo_report_runs where run_key like 'daily:2027-04-02:%'")).rows[0];assert.equal(r.status,'failed');assert.equal(r.error_code,'REPORT_GENERATION_FAILED');assert.ok(r.next_attempt_at);assert.ok(!JSON.stringify(r).includes('private details'));
});
test('hosted tick uses global lease, creates due packages, and does not resend a successful period',async()=>{
 const {load}=setup(),jobs=load('src/lib/ceo/jobs.ts');await jobs.refreshDate(admin,'2027-04-11');const scheduler=load('src/lib/ceo/scheduler.ts');
 const first=await scheduler.schedulerTick(admin,new Date(asOf));assert.ok(first.completed>=4);
 const second=await scheduler.schedulerTick(admin,new Date(asOf));assert.equal(second.completed,0);
 const runs=await db.query("select status from ceo_report_runs where run_key='scheduler-tick'");assert.equal(runs.rows[0].status,'succeeded');
 const counts=await db.query("select count(*)::int n from ceo_report_snapshots where cadence='quarterly'");assert.equal(counts.rows[0].n,1);
});
test('disabled scheduling performs no lock, source read or write',async()=>{
 const {load}=loadSquareModules({mocks:{'@/lib/ceo/store':{loadConfig:async()=>({...c,schedules_enabled:false})}}});
 const result=await load('src/lib/ceo/scheduler.ts').schedulerTick({rpc:()=>{throw Error('Must not lock');}},new Date(asOf));assert.equal(result.enabled,false);assert.equal(result.completed,0);
});
test('a failed versioned package retries by its original identity',async()=>{
 const {load}=setup(),jobs=load('src/lib/ceo/jobs.ts'),p={start:'2027-04-03',end:'2027-04-03'};fail=true;
 await assert.rejects(jobs.runReport(admin,c,'daily',p,false,'daily_financial'),/retry/);fail=false;
 await db.query("update ceo_report_runs set next_attempt_at=now()-interval '1 minute' where run_key=$1",[jobs.runKey('daily',p,'daily_financial')]);
 await load('src/lib/ceo/scheduler.ts').schedulerTick(admin,new Date(asOf));
 const r=(await db.query('select report from ceo_report_snapshots where run_key=$1',[jobs.runKey('daily',p,'daily_financial')])).rows[0];assert.equal(r.report.report_type,'daily_financial');
});
