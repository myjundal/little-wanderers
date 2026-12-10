import test from 'node:test';
import assert from 'node:assert/strict';
import {loadSquareModules} from '../helpers/admission-pos-harness.mjs';
const {load}=loadSquareModules(),{duePackages}=load('src/lib/ceo/calendar.ts'),{runKey,parseRunKey}=load('src/lib/ceo/jobs.ts');
const get=(now,kind)=>duePackages(new Date(now)).find(r=>r.kind===kind);
test('daily delivery is 06:30 Eastern with 30-minute lead and delayed-tick catchup',()=>{
 const before=get('2027-02-02T10:59:59Z','daily_financial');assert.equal(before.period.end,'2027-01-31');
 const due=get('2027-02-02T11:00:00Z','daily_financial');assert.equal(due.period.end,'2027-02-01');assert.equal(due.due_at,'2027-02-02T11:30:00.000Z');assert.equal(due.late,false);
 assert.equal(get('2027-02-02T22:00:00Z','daily_financial').late,true);
});
test('Eastern deadlines follow spring and fall DST without a fixed UTC hour',()=>{
 for(const [day,utc] of [['2027-03-13','11:30'],['2027-03-14','10:30'],['2027-11-06','10:30'],['2027-11-07','11:30']]){
  assert.equal(get(day+'T15:00:00Z','daily_operational').due_at,day+'T'+utc+':00.000Z');
 }
});
test('Monday business and Friday initiative packages have distinct periods and deadlines',()=>{
 const monday=get('2027-04-12T11:00:00Z','weekly_business');assert.equal(monday.due_at,'2027-04-12T11:30:00.000Z');assert.deepEqual({...monday.period},{start:'2027-04-05',end:'2027-04-11'});
 const friday=get('2027-04-16T11:30:00Z','weekly_initiatives');assert.equal(friday.due_at,'2027-04-16T12:00:00.000Z');assert.deepEqual({...friday.period},{start:'2027-04-09',end:'2027-04-15'});
});
test('monthly, quarterly and annual packages wait for their calendar day',()=>{
 assert.equal(get('2027-04-04T16:00:00Z','monthly_business').period.end,'2027-02-28');
 assert.equal(get('2027-04-05T11:30:00Z','monthly_business').period.end,'2027-03-31');
 assert.equal(get('2027-04-15T11:30:00Z','monthly_expansion').due_at,'2027-04-15T12:00:00.000Z');
 assert.equal(get('2027-04-09T16:00:00Z','quarterly_business'),undefined);
 assert.equal(get('2027-04-10T11:30:00Z','quarterly_business').period.end,'2027-03-31');
 assert.equal(get('2028-01-15T12:30:00Z','annual_business').period.end,'2027-12-31');
 assert.equal(get('2027-12-15T12:30:00Z','annual_planning').period.end,'2027-12-14');
});
test('all package identities roundtrip and reject legacy, malformed and extra key components',()=>{
 for(const p of duePackages(new Date('2028-01-16T16:00:00Z'))){assert.equal(JSON.stringify(parseRunKey(runKey(p.cadence,p.period,p.kind))),JSON.stringify({cadence:p.cadence,period:p.period,kind:p.kind}));assert.ok(p.ready_at<=p.due_at);}
 for(const s of ['daily:bad:bad:report-2.0.0','daily:2027-04-01:2027-04-01:1.0.0','unknown:2027-04-01:2027-04-01:report-2.0.0','daily:2027-04-01:2027-04-01:report-2.0.0:extra'])assert.equal(parseRunKey(s),null);
 assert.throws(()=>duePackages(new Date('invalid')));
});
