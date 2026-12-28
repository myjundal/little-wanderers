import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createHash} from 'node:crypto';
import {loadModule} from './helpers/class-preregistration-harness.mjs';
const config=loadModule('src/lib/party-config.ts');
const checkout=loadModule('src/lib/admission-checkout.ts',{'node:crypto':{createHash},'@/lib/party-config':config});
const stays=loadModule('src/lib/admission-stays.ts',{'@/lib/admission-pos-ui':loadModule('src/lib/admission-pos-ui.ts')});
const model=loadModule('src/lib/family-visit-history.ts',{'@/lib/admission-stays':stays});
const loader=loadModule('src/lib/family-history-data.ts',{'@/lib/admission-checkout':checkout});
const History=loadModule('src/components/staff/FamilyVisitHistory.tsx',{'@/lib/admission-stays':stays,'@/lib/family-visit-history':model},{React}).default;
const visit={id:'visit',person_id:'child',person_name:'Sam',checked_in_at:'2027-01-02T14:00:00Z',checked_out_at:'2027-01-02T15:45:00Z',checked_out:true};
const reservation={id:'r1',status:'reserved',slot:{starts_at:'2027-01-02T13:00:00Z',ends_at:'2027-01-02T14:00:00Z',label:'Open Play'}};
const render=props=>renderToStaticMarkup(React.createElement(History,props));

test('unified history separates reservation from actual Eastern arrival, departure and elapsed duration',()=>{
 const html=render({visits:[visit],reservations:[reservation]});
 for(const expected of [/Open Play &amp; visit history/,/Jan 2, 2027/,/8:00 AM/,/9:00 AM/,/10:45 AM/,/1 hr 45 min/,/1 recorded visit day/,/Actual check-in/])assert.match(html,expected);
 const dst=render({visits:[{...visit,checked_in_at:'2027-03-14T06:30:00Z',checked_out_at:'2027-03-14T07:30:00Z'}]});
 assert.match(dst,/1:30 AM/);assert.match(dst,/3:30 AM/);assert.match(dst,/>1 hr</);
 const overnight=render({visits:[{...visit,checked_in_at:'2027-01-03T04:30:00Z',checked_out_at:'2027-01-03T05:15:00Z'}]});
 assert.match(overnight,/Jan 2, 2027/);assert.match(overnight,/Jan 3, 2027/);assert.match(overnight,/45 min/);
});

test('Late check-in joins its reservation date; multiple guests and slots share one daily visit',()=>{
 const reservations=[reservation,{...reservation,id:'r2',status:'cancelled',slot:{...reservation.slot,starts_at:'2027-01-02T12:00:00Z'}},{...reservation,id:'r3',slot:{...reservation.slot,starts_at:'2027-01-02T14:00:00Z',ends_at:'2027-01-02T15:00:00Z'}}];
 const visits=[visit,{...visit,id:'parent-visit',person_name:'Parent',person_id:'parent',checked_in_at:'2027-01-02T13:59:55Z'}];
 const days=model.familyHistoryDays(visits,reservations);
 assert.equal(days.length,1);assert.equal(days[0].reservations.length,3);assert.equal(days[0].visits.length,2);
 assert.equal(days[0].checked_in_at,'2027-01-02T13:59:55Z');assert.equal(days[0].checked_out_at,visit.checked_out_at);
 const html=render({visits,reservations});assert.match(html,/3 reservations/);assert.match(html,/1 recorded visit day/);assert.match(html,/cancelled/);assert.match(html,/line-through/);assert.match(html,/Parent, Sam/);
 assert.equal((html.match(/<tbody><tr/g)||[]).length,1);assert.equal((html.match(/<tr/g)||[]).length,2);
});

test('reservations, cancellations and walk-ins remain visible without inventing attendance or stay',()=>{
 const html=render({visits:[],reservations:[reservation,{...reservation,id:'cancelled',status:'cancelled',slot:{...reservation.slot,starts_at:'2027-01-03T13:00:00Z',ends_at:'2027-01-03T14:00:00Z'}}]});
 assert.match(html,/0 recorded visit days/);assert.equal((html.match(/No check-in recorded/g)||[]).length,2);assert.doesNotMatch(html,/1 hr/);
 assert.match(render({visits:[visit]}),/No Open Play reservation/);
 assert.match(render({visits:[]}),/No reservations or visits recorded/);
});

test('unknown, missing and partial departures preserve arrival and cannot create a duration',()=>{
 for(const checked_out of [true,false]){
  const html=render({visits:[{...visit,checked_out_at:null,checked_out}],reservations:[reservation]});
  assert.match(html,/9:00 AM/);assert.match(html,checked_out?/Departed · time not recorded/:/Not recorded/);
  assert.match(html,/Not available/);assert.doesNotMatch(html,/1 hr/);
 }
 const partial=model.familyHistoryDays([visit,{...visit,id:'parent',checked_out:false,checked_out_at:null}],[])[0];
 assert.equal(partial.checked_out_at,null);assert.equal(partial.minutes,null);assert.equal(partial.departed,false);
});

function apiHarness({denied=false,empty=false,failVisits=false,failDepartures=false,failReservations=false}={}) {
 const calls=[];
 const checkins=empty?[]:[{id:'a',person_id:'child',checked_in_at:visit.checked_in_at},{id:'b',person_id:'child',checked_in_at:visit.checked_in_at},{id:'c',person_id:'child',checked_in_at:visit.checked_in_at}];
 const admin={from(table){calls.push(table);const data=table==='households'?{id:'family',name:'Family'}:table==='people'?(empty?[]:[{id:'child',first_name:'Sam',role:'child'}]):table==='checkins'?checkins:table==='open_play_reservations'?[reservation]:table==='occupancy_events'?[{id:checkout.checkoutEventId('a'),created_at:visit.checked_out_at,metadata:{source:'admission_checkout_v1',checkin_id:'a'}},{id:checkout.checkoutEventId('b'),created_at:visit.checked_out_at,metadata:{source:'admission_checkout_v1',checkin_id:'b',checkout_time_unknown:true}}]:[];
 const q={select(){return q},eq(){return q},or(value){assert.match(value,/household_id.eq.family/);return q},in(_key,ids){assert(ids.length);return q},order(){return q},limit(){return q},maybeSingle:async()=>({data,error:null}),then(resolve){resolve({data,error:table==='checkins'&&failVisits||table==='occupancy_events'&&failDepartures||table==='open_play_reservations'&&failReservations?{message:'private error'}:null})}};return q}};
 const api=loadModule('src/app/api/admin/families/[id]/route.ts',{'@/lib/authz':{requireStaffContext:async()=>denied?{ok:false,response:Response.json({ok:false},{status:403})}:{ok:true,admin}},'@/lib/waivers':{WAIVER_STATUS_SELECT:'id',getWaiverStatus:()=>({status:'required'})},'@/lib/family-history-data':loader});
 return {calls,run:()=>api.GET(new Request('https://example.test/api'),{params:Promise.resolve({id:'family'})})};
}

test('authorized family API returns reservations and real arrivals with known, unknown and absent checkout states',async()=>{
 const h=apiHarness();const response=await h.run();assert.equal(response.status,200);const body=await response.json();
 assert.deepEqual(body.item.visit_history.map(r=>[r.person_name,r.checked_out,r.checked_out_at]),[['Sam',true,visit.checked_out_at],['Sam',true,null],['Sam',false,null]]);
 assert.equal(body.item.open_play_reservations.length,1);
 const empty=apiHarness({empty:true});assert.deepEqual((await(await empty.run()).json()).item.visit_history,[]);assert(empty.calls.includes('checkins'));
 const denied=apiHarness({denied:true});assert.equal((await denied.run()).status,403);assert.equal(denied.calls.length,0);
});

test('one source failing keeps other history visible and never reports a false zero',async()=>{
 for(const options of [{failVisits:true},{failDepartures:true},{failReservations:true}]){
  const body=await(await apiHarness(options).run()).json();const item=body.item;
  const html=render({visits:item.visit_history,reservations:item.open_play_reservations,error:item.visit_history_error,departureError:item.visit_departures_error,reservationError:item.open_play_reservations_error});
  assert.match(html,/role="alert"/);assert.doesNotMatch(html,/private error/);assert.doesNotMatch(html,/No reservations or visits recorded/);
  if(options.failVisits){assert.equal(item.open_play_reservations.length,1);assert.match(html,/Visit count unavailable/);assert.doesNotMatch(html,/No check-in recorded/);}
  if(options.failDepartures){assert.equal(item.visit_history.length,3);assert.match(html,/9:00 AM/);assert.match(html,/Unable to load departure/);assert.doesNotMatch(html,/Not recorded/);}
  if(options.failReservations){assert.equal(item.visit_history.length,3);assert.match(html,/9:00 AM/);assert.match(html,/Reservation count unavailable/);}
 }
});

test('history loads all pages instead of losing visits beyond 50 or the database row cap, including household-only visits',async()=>{
 const fixtures=Array.from({length:501},(_,i)=>({id:String(i).padStart(4,'0'),person_id:'former-member',checked_in_at:visit.checked_in_at}));
 const reservationFixtures=fixtures.map(v=>({...reservation,id:v.id,slot:[reservation.slot]}));
 const queries=[];
 const admin={from(table){let cursor='';const q={select(){return q},or(filter){queries.push(filter);return q},eq(){return q},order(){return q},limit(){return q},gt(_key,value){cursor=value;return q},then(resolve){const data=(table==='checkins'?fixtures:table==='open_play_reservations'?reservationFixtures:[]).filter(v=>v.id>cursor).slice(0,500);resolve({data,error:null})}};return q}};
 const mockLoader=loadModule('src/lib/family-history-data.ts',{'@/lib/admission-checkout':{getAdmissionCheckouts:async()=>new Map()}});
 const result=await mockLoader.loadFamilyHistory(admin,'family',new Map());
 assert.equal(result.visits.length,501);assert.equal(result.reservations.length,501);assert.equal(result.visitError,null);assert.equal(result.reservationError,null);
 assert.equal(result.visits[0].person_name,'Family member');assert(queries.every(q=>q==='household_id.eq.family'));assert.equal(result.reservations[0].slot.starts_at,reservation.slot.starts_at);
});

test('reservation form no longer duplicates history and refreshes the combined table after saving',async()=>{
 const slot={id:'slot',starts_at:reservation.slot.starts_at,ends_at:reservation.slot.ends_at,remaining_children:5,capacity_children:5,remaining_total:10};
 const data={family:{children:[{id:'child',first_name:'Sam'}],memberships:[]},slots:[slot],reservations:[{...reservation,slot}]};
 const values=[data,'',false,'2027-01-02','slot',['child'],1,''];let index=0,refreshed=0;const requests=[];
 const react={...React,useState(){return [values[index++],()=>{}]},useCallback:fn=>fn,useEffect(){}};
 const Booking=loadModule('src/components/staff/FamilyOpenPlayBooking.tsx',{react,'@/lib/soft-opening-pricing':{softOpeningAmount:()=>1600}},{React,fetch:async(url,options)=>{requests.push({url,method:options?.method||'GET'});return Response.json({ok:true,...data});}}).default;
 const tree=Booking({familyId:'family',canManage:true,onReserved:async()=>{refreshed++}});
 const html=renderToStaticMarkup(tree);assert.match(html,/Reserve an Open Play visit/);assert.doesNotMatch(html,/<ul>|No Open Play reservations yet/);
 let form;const walk=node=>{if(Array.isArray(node))return node.forEach(walk);if(!node||typeof node!=='object')return;if(node.type==='form')form=node;walk(node.props?.children)};walk(tree);
 await form.props.onSubmit({preventDefault(){}});
 assert.equal(refreshed,1);assert.deepEqual(requests.map(r=>r.method),['POST','GET']);
});
