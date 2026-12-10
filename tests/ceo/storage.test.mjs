import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
const migration=fs.readFileSync('db/migrations/20261210_ceo_command_center.sql','utf8');
const one='10000000-0000-4000-8000-000000000001',two='10000000-0000-4000-8000-000000000002';
const initiative=(status='proposed',cadence='weekly')=>({id:one,pillar:'growth',hypothesis:'Synthetic hypothesis',change:'Synthetic change',owner:'Synthetic owner',start:'2027-04-01',end:'2027-04-15',primary_metric:'ACQ_NEW_HH',baseline:{start:'2027-03-01',end:'2027-03-14'},comparison:{start:'2027-04-01',end:'2027-04-14'},guardrails:'Synthetic guardrail',cost_cents:100,status,result:'',evidence_quality:'unavailable',next_decision:'Review',due_date:'2027-04-16',review_cadence:cadence});
let db;
test.before(async()=>{db=new PGlite();await db.exec('create role anon; create role authenticated; create role service_role;');await db.exec(migration);});
test.after(async()=>{await db.close();});
const scalar=async(sql,args=[])=>Object.values((await db.query(sql,args)).rows[0])[0];
test('migration starts with empty private data and all schedules disabled',async()=>{
 assert.equal(await scalar("select (config->>'schedules_enabled')::boolean from ceo_config"),false);
 assert.equal(await scalar('select count(*)::int from ceo_daily_facts'),0);
});
test('anon/authenticated direct reads and privileged function calls are denied',async()=>{
 for(const role of ['anon','authenticated']){
  await db.exec('set role '+role);
  for(const table of ['ceo_config','ceo_daily_facts','ceo_visit_evidence','ceo_finance_inputs','ceo_report_snapshots','ceo_report_runs','ceo_initiatives','ceo_ops_events']) await assert.rejects(db.query('select * from '+table),e=>e.code==='42501');
  await assert.rejects(db.query('select ceo_claim_run($1,$2,false)',['secret',one]),e=>e.code==='42501');
  await db.exec('reset role');
 }
});
test('concurrent claim admits one worker, duplicate completed runs skip, force restates revisions',async()=>{
 const key='daily:2027-04-01:2027-04-01:1.0.0';
 const claims=await Promise.all([scalar('select ceo_claim_run($1,$2,false)',[key,one]),scalar('select ceo_claim_run($1,$2,false)',[key,two])]);assert.equal(claims.filter(Boolean).length,1);
 const token=await scalar('select token from ceo_report_runs where run_key=$1',[key]);
 const report={cadence:'daily',period:{start:'2027-04-01',end:'2027-04-01'},version:'1.0.0',metrics:[]};
 assert.equal(await scalar('select ceo_complete_run($1,$2,$3)',[key,token,report]),true);
 assert.equal(await scalar('select ceo_claim_run($1,$2,false)',[key,two]),false);
 assert.equal(await scalar('select ceo_claim_run($1,$2,true)',[key,two]),true);
 assert.equal(await scalar('select ceo_complete_run($1,$2,$3)',[key,two,report]),true);
 assert.equal(await scalar('select revision from ceo_report_snapshots where run_key=$1',[key]),2);
});
test('expired worker cannot overwrite a newer lease; failures receive persistent exponential retry delay',async()=>{
 const key='daily:2027-04-02:2027-04-02:1.0.0';await scalar('select ceo_claim_run($1,$2,false)',[key,one]);
 await db.query("update ceo_report_runs set lease_until=now()-interval '1 second' where run_key=$1",[key]);
 assert.equal(await scalar('select ceo_claim_run($1,$2,false)',[key,two]),true);
 assert.equal(await scalar('select ceo_complete_run($1,$2,$3)',[key,one,{}]),false);
 assert.equal(await scalar('select ceo_fail_run($1,$2)',[key,two]),true);
 assert.ok(await scalar('select next_attempt_at>now() from ceo_report_runs where run_key=$1',[key]));
 assert.equal(await scalar('select ceo_claim_run($1,$2,false)',[key,one]),false);
 await db.query("update ceo_report_runs set next_attempt_at=now()-interval '1 second' where run_key=$1",[key]);
 assert.equal(await scalar('select ceo_claim_run($1,$2,false)',[key,one]),true);
});
test('daily replacement conserves idempotency, removes deleted households and rejects older snapshots',async()=>{
 const fact={date:'2027-04-01',version:'1.0.0',generated_at:'2027-04-02T12:00:00Z',metrics:[]};
 await db.query('select ceo_save_day($1,$2,$3,$4)',['2027-04-01','1.0.0',fact,[{household:one,member:false,paid_cents:100},{household:two,member:false,paid_cents:null}]]);
 await db.query('select ceo_save_day($1,$2,$3,$4)',['2027-04-01','1.0.0',fact,[{household:one,member:false,paid_cents:50}]]);
 assert.equal(await scalar('select count(*)::int from ceo_visit_evidence'),1);assert.equal(await scalar('select paid_cents::int from ceo_visit_evidence'),50);
 await db.query('select ceo_save_day($1,$2,$3,$4)',['2027-04-01','1.0.0',{...fact,generated_at:'2027-04-02T11:00:00Z'},[]]);assert.equal(await scalar('select count(*)::int from ceo_visit_evidence'),1);
});
test('initiative limits and revision conflicts are enforced atomically in storage',async()=>{
 for(let i=1;i<=2;i++){const id=`20000000-0000-4000-8000-00000000000${i}`;await db.query('select ceo_save_initiative($1,0,$2)',[id,{...initiative('active'),id}]);}
 await assert.rejects(db.query('select ceo_save_initiative($1,0,$2)',[one,initiative('active')]),/limit/);
 await db.query('select ceo_save_initiative($1,0,$2)',[one,initiative()]);
 await assert.rejects(db.query('select ceo_save_initiative($1,7,$2)',[one,initiative()]),/revision/);
});
