import test from 'node:test';
import assert from 'node:assert/strict';
import {loadSquareModules} from '../helpers/admission-pos-harness.mjs';
import {empty,person,visit,revenue,revenueRow,config} from './fixtures.mjs';
const {load}=loadSquareModules(),{buildDailyFact}=load('src/lib/ceo/metrics.ts'),{generateReport}=load('src/lib/ceo/reports.ts'),{reportSummary,formatValue}=load('src/lib/ceo/presentation.ts');
const now='2027-05-02T13:00:00Z',period={start:'2027-04-01',end:'2027-04-30'};
function report(){const data=empty();data.people=[person('kid','hh')];data.visits=[visit('kid','hh')];const fact=buildDailyFact(data,'2027-04-01',revenue([revenueRow('kid')]),now).fact;return generateReport({cadence:'monthly',period,facts:[fact],config:config(),now});}
test('partial cards use only captured dates and do not replace authoritative period totals or compare with a full prior period',()=>{
 const r=report();r.metrics.find(m=>m.id==='VISITS_HH').prior=99;
 const v=reportSummary(r),hh=v.cards.find(m=>m.id==='VISITS_HH');
 assert.equal(r.coverage.available_days,1);assert.equal(r.coverage.expected_days,30);assert.equal(r.metrics.find(m=>m.id==='VISITS_HH').value,null);
 assert.equal(v.partial,true);assert.equal(hh.value,1);assert.equal(hh.subtotal,true);assert.equal(hh.prior,null);
 assert.equal(v.cards.find(m=>m.id==='ACQ_NEW_HH').value,1);assert.ok(v.cards.find(m=>m.id==='RECEIPTS_ADMISSION').value>0);
 assert.ok(v.unavailable.some(m=>m.id==='FIN_OP_PROFIT'));assert.equal(v.finance.find(m=>m.id==='FIN_OP_PROFIT').value,null);
});
test('unknown captured values, duplicate dates and absent dates do not become zero or a misleading subtotal',()=>{
 let r=report();r.daily[0].detail.household_visits=null;assert.ok(!reportSummary(r).cards.some(m=>m.id==='VISITS_HH'));
 r=report();r.daily.push(r.daily[0]);r.coverage.available_days=2;assert.equal(reportSummary(r).cards.length,0);
 r=report();r.daily=[];r.coverage.available_days=0;assert.equal(reportSummary(r).cards.length,0);
});
test('a measured zero stays visible and an empty 13-week forecast is not presented as a forecast',()=>{
 const r=report();r.daily[0].detail.unknown_payment_visits=0;
 assert.equal(reportSummary(r).cards.find(m=>m.id==='VISITS_UNKNOWN').value,0);
 r.cash_forecast=Array.from({length:13},(_,i)=>({week:i+1,opening_cents:null,base_cents:null,downside_cents:null}));assert.equal(reportSummary(r).forecastReady,false);
 r.cash_forecast.forEach(w=>{w.base_cents=0;});assert.equal(reportSummary(r).forecastReady,true);
 assert.equal(formatValue(null,'cents'),'—');assert.equal(formatValue(0,'cents'),'$0.00');
});
test('important operational alerts remain prominent independently of collapsed data-quality details',()=>{
 const r=report();r.exceptions.push('2 unresolved critical operational issues in period; review staff issue log.');
 const v=reportSummary(r);assert.equal(v.operationalIssues.length,1);assert.match(v.operationalIssues[0],/^2 unresolved critical/);
});
