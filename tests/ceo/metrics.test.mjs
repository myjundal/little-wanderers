import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSquareModules } from '../helpers/admission-pos-harness.mjs';
import { asOf,empty,visit,person,revenue,revenueRow,config,finance } from './fixtures.mjs';
const {load}=loadSquareModules();
const dates=load('src/lib/ceo/dates.ts');
const {canonicalHousehold,attendance,buildDailyFact,cohortMetrics}=load('src/lib/ceo/metrics.ts');
const {rollup,generateReport,financialMetrics}=load('src/lib/ceo/reports.ts');
const value=(rows,id)=>rows.find(m=>m.id===id)?.value;
function fixture(){const data=empty();data.people=[person('kid','hh'),person('sibling','hh'),person('baby','hh'),person('adult','hh',{role:'adult'})];data.visits=[visit('kid','hh'),visit('sibling','hh'),visit('baby','hh','2027-04-01',{price_cents:0,payment_status:'free'}),visit('adult','hh')];return data;}
test('Eastern boundaries, leap dates and DST use calendar dates rather than 24-hour assumptions',()=>{
 assert.equal(dates.validDate('2027-02-29'),false);assert.equal(dates.validDate('2028-02-29'),true);
 assert.equal(dates.dateKey('2027-04-01T03:59:59Z'),'2027-03-31');
 assert.equal((Date.parse(dates.localMidnight('2027-03-15'))-Date.parse(dates.localMidnight('2027-03-14')))/3600000,23);
 assert.equal((Date.parse(dates.localMidnight('2027-11-08'))-Date.parse(dates.localMidnight('2027-11-07')))/3600000,25);
 assert.equal(dates.shiftDay('2027-03-14',1),'2027-03-15');
});
test('weeks are Monday-Sunday; prior quarters and years close correctly',()=>{
 assert.deepEqual(JSON.parse(JSON.stringify(dates.periodFor('weekly','2027-04-11'))),{start:'2027-04-05',end:'2027-04-11'});
 assert.equal(dates.lastClosedPeriod('quarterly',new Date('2028-01-10T13:00:00Z')).end,'2027-12-31');
 assert.equal(dates.lastClosedPeriod('annual',new Date('2028-01-15T13:00:00Z')).start,'2027-01-01');
 assert.throws(()=>dates.days({start:'2027-01-02',end:'2027-01-01'}));
});
test('proposed hours honor DST, delayed weekly catchup, and first strategic report gates',()=>{
 assert.equal(dates.dueReports(new Date('2027-03-15T10:59:59Z')).length,0);
 assert.ok(dates.dueReports(new Date('2027-03-15T11:00:00Z')).some(r=>r.cadence==='daily'));
 assert.ok(dates.dueReports(new Date('2027-03-16T12:00:00Z')).some(r=>r.cadence==='weekly'));
 assert.ok(!dates.dueReports(new Date('2027-01-15T13:00:00Z')).some(r=>['quarterly','annual'].includes(r.cadence)));
 assert.ok(dates.dueReports(new Date('2028-01-15T13:00:00Z')).some(r=>r.cadence==='annual'));
});
test('household alias chains deduplicate and cycles fail closed',()=>{
 assert.equal(canonicalHousehold('a',[{alias_household_id:'a',canonical_household_id:'b'},{alias_household_id:'b',canonical_household_id:'c'}]),'c');
 assert.throws(()=>canonicalHousehold('a',[{alias_household_id:'a',canonical_household_id:'a'}]));
});
test('actual attendance deduplicates household/day and child/day; siblings and free infant do not create households',()=>{
 const data=fixture();data.visits.push({...data.visits[0],id:'duplicate'});
 const {fact}=buildDailyFact(data,'2027-04-01',revenue([revenueRow('kid'),revenueRow('sibling')]),asOf);
 assert.equal(value(fact.metrics,'VISITS_HH'),1);assert.equal(value(fact.metrics,'VISITS_CHILD'),3);assert.equal(value(fact.metrics,'VISITS_PAID'),1);assert.equal(value(fact.metrics,'VISITS_FREE'),0);
});
test('bookings and no-shows do not imply visits; sandbox and operator households are excluded',()=>{
 const data=fixture();data.excludedHouseholds=['hh'];data.bookings=[{id:'b',household_id:'other',slot_id:'s',child_ids:[],child_count:2,status:'no_show',payment_environment:'production'}];
 assert.equal(attendance(data).selected.length,0);
 data.excludedHouseholds=[];data.visits.forEach(v=>v.square_environment='sandbox');assert.equal(attendance(data).selected.length,0);
});
test('membership visits, unknown payment links and explicit free entries are separate',()=>{
 const data=fixture();data.visits.forEach(v=>v.membership_applied=true);
 let result=buildDailyFact(data,'2027-04-01',revenue([]),asOf);assert.equal(value(result.fact.metrics,'VISITS_MEMBER'),1);assert.equal(value(result.fact.metrics,'VISITS_UNKNOWN'),0);
 data.visits.forEach(v=>v.membership_applied=false);result=buildDailyFact(data,'2027-04-01',revenue([]),asOf);assert.equal(value(result.fact.metrics,'VISITS_UNKNOWN'),1);
});
test('missing attendance source cannot become a confirmed zero; missing receipt source remains unavailable',()=>{
 const data=empty();data.sources.find(s=>s.source==='checkins').complete=false;
 const result=buildDailyFact(data,'2027-04-01',null,asOf);
 assert.equal(value(result.fact.metrics,'VISITS_HH'),null);assert.equal(value(result.fact.metrics,'RECEIPTS_ADMISSION'),null);
 const known=buildDailyFact(empty(),'2027-04-01',revenue(),asOf);assert.equal(value(known.fact.metrics,'VISITS_HH'),0);
});
test('capacity is weighted, blocked slots excluded, no-shows remain demand, historical capacity provisional',()=>{
 const data=empty();data.slots=[{id:'s1',starts_at:'2027-04-01T13:00:00Z',status:'open',capacity_children:8},{id:'s2',starts_at:'2027-04-01T14:00:00Z',status:'open',capacity_children:2},{id:'closed',starts_at:'2027-04-01T15:00:00Z',status:'closed',capacity_children:10}];data.bookings=[{id:'b',slot_id:'s1',household_id:'x',child_ids:[],child_count:4,status:'no_show',payment_environment:'production'}];
 const r=buildDailyFact(data,'2027-04-01',revenue(),asOf);assert.equal(value(r.fact.metrics,'OPS_FILL'),40);assert.equal(r.fact.metrics.find(m=>m.id==='OPS_FILL').denominator,10);
 data.sources.find(s=>s.source==='open_play_reservation_slots').complete=false;assert.equal(value(buildDailyFact(data,'2027-04-01',revenue(),asOf).fact.metrics,'OPS_FILL'),null);
});
test('observed clock hours split at Eastern midnight and remain separate from paid labor efficiency',()=>{
 const data=empty();data.shifts=[{id:'s',user_id:'u',clock_in:'2027-04-02T03:00:00Z',clock_out:'2027-04-02T05:00:00Z'}];
 assert.equal(value(buildDailyFact(data,'2027-04-01',revenue(),asOf).fact.metrics,'OBSERVED_CLOCK_HOURS'),1);
});
test('new households use historical actual play, not reservations or a new sibling',()=>{
 const data=fixture();data.visits.push(visit('earlier','hh','2027-03-01'));data.people.push(person('earlier','hh'));
 assert.equal(value(buildDailyFact(data,'2027-04-01',revenue(),asOf).fact.metrics,'ACQ_NEW_HH'),0);
});
test('paid repeat requires a different date, mature cohort and complete evidence; later conversion retained',()=>{
 const data=fixture();const evidence=[{household:'hh',date:'2027-04-01',member:false,paid_cents:1200},{household:'hh',date:'2027-04-01',member:false,paid_cents:1200},{household:'hh',date:'2027-04-05',member:false,paid_cents:1200},{household:'hh',date:'2027-04-08',member:true,paid_cents:0}];
 const p={start:'2027-04-01',end:'2027-04-07'};
 assert.equal(value(cohortMetrics(data,evidence,p,'2027-04-07',true),'RET_PAID_7'),null);
 assert.equal(value(cohortMetrics(data,evidence,p,'2027-04-09',true),'RET_PAID_7'),100);
 assert.equal(value(cohortMetrics(data,evidence,p,'2027-04-09',false),'RET_PAID_7'),null);
 assert.equal(value(cohortMetrics(data,evidence,p,'2027-04-09',true),'RET_PAID_CONDITIONAL_30'),null);
});
test('conversion excludes a same-day pre-signup visit and reports unlinked eligible accounts',()=>{
 const data=fixture();data.accounts=[{id:'a',created_at:'2027-04-01T16:00:00Z',verified:true,households:['hh']},{id:'b',created_at:'2027-04-01T10:00:00Z',verified:true,households:[]}];
 const result=cohortMetrics(data,[],{start:'2027-04-01',end:'2027-04-01'},'2027-04-10');assert.equal(result.find(m=>m.id==='ACQ_CONV7').denominator,0);assert.equal(value(result,'ACQ_UNLINKED'),1);
});
test('rollups do not sum percentages or fill absent dates with zero',()=>{
 const a=buildDailyFact(fixture(),'2027-04-01',revenue([revenueRow('kid')]),asOf).fact;
 const b=structuredClone(a);b.date='2027-04-02';b.metrics.find(m=>m.id==='CAFE_PER_HH').numerator=300;b.metrics.find(m=>m.id==='CAFE_PER_HH').denominator=3;
 const rows=rollup([a,b],{start:a.date,end:b.date});assert.equal(value(rows,'CAFE_PER_HH'),300);
 assert.equal(value(rollup([a],{start:a.date,end:b.date}),'VISITS_HH'),null);
});
test('financial accounting, financing and cash bridge are separate and approval gated',()=>{
 const f=finance();assert.equal(value(financialMetrics(f,false).metrics,'FIN_NET_REV'),null);
 const result=financialMetrics(f,true);assert.equal(value(result.metrics,'FIN_OP_PROFIT'),30000);assert.equal(value(result.metrics,'FIN_NET_PROFIT'),29000);assert.equal(value(result.metrics,'FIN_CASH'),26000);assert.equal(value(result.metrics,'FIN_RUNWAY'),70000);assert.equal(result.forecast.length,13);assert.equal(result.forecast[12].base_cents,96000);assert.equal(result.forecast[12].downside_cents,18000);
 f.ending_cash_cents++;assert.equal(value(financialMetrics(f,true).metrics,'FIN_RUNWAY'),null);
});
test('shared report contract separates private target approval, prior evidence and unavailable financials',()=>{
 const fact=buildDailyFact(fixture(),'2027-04-01',revenue([revenueRow('kid')]),asOf).fact,c=config();c.targets['daily:VISITS_HH']=10;
 const args={cadence:'daily',period:{start:'2027-04-01',end:'2027-04-01'},facts:[fact],config:c,now:asOf};
 let r=generateReport(args);assert.equal(r.metrics.find(m=>m.id==='VISITS_HH').target,null);assert.equal(value(r.metrics,'FIN_NET_REV'),null);assert.equal(r.completeness,'preliminary');
 c.approved=true;r=generateReport(args);assert.equal(r.metrics.find(m=>m.id==='VISITS_HH').target,10);
 assert.throws(()=>generateReport({...args,period:{start:'2027-04-12',end:'2027-04-12'}}));
});
test('all five cadences use one generator and expose missing dates without invented forecasts',()=>{
 for(const cadence of dates.cadences){const p=dates.lastClosedPeriod(cadence,new Date('2028-01-15T13:00:00Z'));const report=generateReport({cadence,period:p,facts:[],config:config(),now:'2028-01-15T13:00:00Z'});assert.equal(report.cadence,cadence);assert.equal(report.coverage.available_days,0);assert.ok(report.metrics.every(m=>m.value===null));assert.equal(report.cash_forecast.length,0);}
});
test('approved private café mapping conserves receipt totals without silently changing the legacy parser',()=>{
 const data=empty(),r=revenue([{...revenueRow('snack'),category:'other',label:'Synthetic food · synthetic-order',net_cents:200}]);r.categories.push({category:'other',net_cents:200});const c={...config(),definitions_approved:false,cafe_extra_labels:['Synthetic food']};
 assert.equal(value(buildDailyFact(data,'2027-04-01',r,asOf,c).fact.metrics,'RECEIPTS_CAFE'),900);
 c.definitions_approved=true;const result=buildDailyFact(data,'2027-04-01',r,asOf,c).fact;
 assert.equal(value(result.metrics,'RECEIPTS_CAFE'),1100);assert.equal(value(result.metrics,'RECEIPTS_OTHER'),0);assert.equal(r.categories.find(c=>c.category==='cafe').net_cents,900);
});
