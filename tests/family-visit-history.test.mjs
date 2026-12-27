import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createHash} from 'node:crypto';
import {loadModule} from './helpers/class-preregistration-harness.mjs';
const config=loadModule('src/lib/party-config.ts');
const checkout=loadModule('src/lib/admission-checkout.ts',{'node:crypto':{createHash},'@/lib/party-config':config});
const stays=loadModule('src/lib/admission-stays.ts',{'@/lib/admission-pos-ui':loadModule('src/lib/admission-pos-ui.ts')});
const History=loadModule('src/components/staff/FamilyVisitHistory.tsx',{'@/lib/admission-stays':stays},{React}).default;
const visit={id:'visit',person_id:'child',person_name:'Sam',checked_in_at:'2027-01-02T14:00:00Z',checked_out_at:'2027-01-02T15:45:00Z',checked_out:true};
test('visit history shows Eastern arrival/departure and actual elapsed duration, including DST',()=>{
 const html=renderToStaticMarkup(React.createElement(History,{visits:[visit]}));
 assert.match(html,/Jan 2, 2027/);assert.match(html,/9:00 AM/);assert.match(html,/10:45 AM/);assert.match(html,/1 hr 45 min/);
 const dst=renderToStaticMarkup(React.createElement(History,{visits:[{...visit,checked_in_at:'2027-03-14T06:30:00Z',checked_out_at:'2027-03-14T07:30:00Z'}]}));
 assert.match(dst,/1:30 AM/);assert.match(dst,/3:30 AM/);assert.match(dst,/>1 hr</);
});
test('missing/unknown departures never invent a duration, and cross-midnight departures show their date',()=>{
 for(const checked_out of [true,false]){const html=renderToStaticMarkup(React.createElement(History,{visits:[{...visit,checked_out_at:null,checked_out}]}));assert.match(html,checked_out?/Departure time unknown/:/Not recorded/);assert.match(html,/Time unavailable/)}
 const overnight=renderToStaticMarkup(React.createElement(History,{visits:[{...visit,checked_in_at:'2027-01-03T04:30:00Z',checked_out_at:'2027-01-03T05:15:00Z'}]}));
 assert.match(overnight,/Jan 2, 2027/);assert.match(overnight,/Jan 3, 2027/);assert.match(overnight,/45 min/);
 assert.match(renderToStaticMarkup(React.createElement(History,{visits:[]})),/No visits recorded/);
});
function apiHarness({denied=false,empty=false,failVisits=false,failDepartures=false}={}) {
 const calls=[];const checkins=empty?[]:[{id:'a',person_id:'child',checked_in_at:visit.checked_in_at},{id:'b',person_id:'child',checked_in_at:visit.checked_in_at},{id:'c',person_id:'child',checked_in_at:visit.checked_in_at}];
 const admin={from(table){calls.push(table);const data=table==='households'?{id:'family',name:'Family'}:table==='people'?(empty?[]:[{id:'child',first_name:'Sam',role:'child'}]):table==='checkins'?checkins:table==='occupancy_events'?[{id:checkout.checkoutEventId('a'),created_at:visit.checked_out_at,metadata:{source:'admission_checkout_v1',checkin_id:'a'}},{id:checkout.checkoutEventId('b'),created_at:visit.checked_out_at,metadata:{source:'admission_checkout_v1',checkin_id:'b',checkout_time_unknown:true}}]:[];
 const q={select(){return q},eq(){return q},in(_key,ids){assert(ids.length);return q},order(){return q},limit(){return q},maybeSingle:async()=>({data,error:null}),then(resolve){resolve({data,error:table==='checkins'&&failVisits||table==='occupancy_events'&&failDepartures?{message:'private error'}:null})}};return q}};
 const api=loadModule('src/app/api/admin/families/[id]/route.ts',{'@/lib/authz':{requireStaffContext:async()=>denied?{ok:false,response:Response.json({ok:false},{status:403})}:{ok:true,admin}},'@/lib/waivers':{WAIVER_STATUS_SELECT:'id',getWaiverStatus:()=>({status:'required'})},'@/lib/admission-checkout':checkout});
 return {calls,run:()=>api.GET(new Request('https://example.test/api'),{params:Promise.resolve({id:'family'})})};
}
test('family API joins durable departures while preserving unknown and unrecorded checkout states',async()=>{
 const h=apiHarness();const response=await h.run();assert.equal(response.status,200);const body=await response.json();const rows=body.item.visit_history;
 assert.deepEqual(rows.map(r=>[r.person_name,r.checked_out,r.checked_out_at]),[['Sam',true,visit.checked_out_at],['Sam',true,null],['Sam',false,null]]);
 const empty=apiHarness({empty:true});assert.deepEqual((await(await empty.run()).json()).item.visit_history,[]);assert(!empty.calls.includes('checkins'));
});
test('departure/history failures are visible rather than reporting false empty history, and staff authorization is retained',async()=>{
 for(const options of [{failVisits:true},{failDepartures:true}]){const response=await apiHarness(options).run();assert.equal(response.status,200);const body=await response.json();assert(body.item.household);assert.match(body.item.visit_history_error,/Unable to load visit/);const html=renderToStaticMarkup(React.createElement(History,{visits:body.item.visit_history,error:body.item.visit_history_error}));assert.match(html,/role="alert"/);assert.doesNotMatch(html,/No visits recorded/);}
 const denied=apiHarness({denied:true});assert.equal((await denied.run()).status,403);assert.equal(denied.calls.length,0);
});
