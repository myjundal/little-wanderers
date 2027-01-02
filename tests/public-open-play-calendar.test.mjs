import {test} from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {loadModule} from './helpers/class-preregistration-harness.mjs';
const privacy=loadModule('src/lib/private-party-open-play.ts',{'@/lib/party-config':loadModule('src/lib/party-config.ts')});
const constants=loadModule('src/lib/open-play-reservations.ts');
const slot={id:'available',starts_at:'2026-11-14T14:00:00Z',ends_at:'2026-11-14T15:00:00Z',status:'open',capacity_children:7,capacity_total:12,notes:'PRIVATE',created_by_user_id:'PRIVATE'};
test('only explicitly published slot notices reach guests and appear beside the arrival window', async () => {
 const notice='A birthday party is scheduled from 10 AM to 1 PM on November 29.';
 assert.equal(constants.getOpenPlayBookingNotice('PRIVATE\nPublic notice: '+notice+'\nPRIVATE'),notice);
 assert.equal(constants.getOpenPlayBookingNotice('PRIVATE'),null);
 const windows=[{...slot,notes:'PRIVATE\nPublic notice: '+notice+'\nPRIVATE'}];
 const admin={from(table){const q={select(){return q},eq(){return q},neq(){return q},gte(){return q},lt(){return q},gt(){return q},order(){return q},range(){return Promise.resolve({data:[],error:null})},then(resolve){return resolve({data:table==='open_play_reservation_slots'?windows:[],error:null})}};return q}};
 const {loadPublicOpenPlaySlots}=loadModule('src/lib/public-open-play.ts',{'@/lib/open-play-reservations':constants,'@/lib/private-party-open-play':{...privacy,readPrivatePartyDays:async()=>[]}});
 const slots=await loadPublicOpenPlaySlots(admin);
 assert.equal(slots[0].booking_notice,notice);
 assert.doesNotMatch(JSON.stringify(slots),/PRIVATE/);
 const Calendar=loadModule('src/components/soft-opening/PublicOpenPlayCalendar.tsx',{'@/lib/open-play-reservations':constants,react:React,'next/link':'a','./public-open-play.module.css':{}},{React,Intl}).default;
 assert.match(renderToStaticMarkup(React.createElement(Calendar,{slots})),/birthday party is scheduled from 10 AM to 1 PM/);
});
test('public availability exposes only calendar fields, honors closure and total capacity, and pages reservations',async()=>{
 const ranges=[];const admin={from(table){const q={select(){return q;},eq(){return q;},neq(){return q;},gte(key,value){assert.equal(value,table === 'open_play_reservations' ? slot.starts_at : constants.PUBLIC_OPEN_PLAY_START);return q;},lt(){return q;},gt(){return q;},in(){return q;},order(){return q;},range(start,end){ranges.push([start,end]);return Promise.resolve({data:start===0?Array.from({length:500},()=>({slot_id:'full',child_count:0,adult_count:1,email:'PRIVATE'})):[{slot_id:'available',child_count:2,adult_count:2}],error:null});},then(resolve){resolve({data:[slot,{...slot,id:'closed',status:'closed'},{...slot,id:'full'}],error:null});}};return q;}};
 const {loadPublicOpenPlaySlots}=loadModule('src/lib/public-open-play.ts',{'@/lib/open-play-reservations':constants,'@/lib/private-party-open-play':{...privacy,readPrivatePartyDays:async()=>[]}});
 const slots=await loadPublicOpenPlaySlots(admin);
 assert.deepEqual(Object.keys(slots[0]).sort(),['id','starts_at','ends_at','remaining_children','capacity_children','is_closed','is_full','is_private_party_blocked','closing_at','has_shared_party'].sort());
 assert.equal(slots[0].remaining_children,5);assert.equal(slots[0].capacity_children,7);assert.equal(slots[1].is_closed,true);assert.equal(slots[2].is_full,true);
 assert.equal(JSON.stringify(slots).includes('PRIVATE'),false);assert.deepEqual(ranges,[[0,499],[500,999]]);
});
test('guests see dates and arrival times before any login link or family form',()=>{
 const Calendar=loadModule('src/components/soft-opening/PublicOpenPlayCalendar.tsx',{'@/lib/open-play-reservations':constants,react:React,'next/link':'a','./public-open-play.module.css':{}},{React,Intl}).default;
 const html=renderToStaticMarkup(React.createElement(Calendar,{slots:[{...slot,remaining_children:5,is_closed:false,is_full:false}]}));
 assert.match(html,/November 2026/);assert.match(html,/9 AM/);assert.match(html,/\(5\/7\) spots left/);assert.match(html,/unlimited play until closing/);assert.match(html,/Reservations are highly recommended on weekends/);
 assert.doesNotMatch(html,/href="\/login|Parent.*first name/);
});
test('calendar keeps a selected time through sign-in without making a reservation',()=>{
 const states=['2026-11-14','2026-11','available'];let index=0;
 const react={...React,useState:()=>[states[index++],()=>{}]};
 const Calendar=loadModule('src/components/soft-opening/PublicOpenPlayCalendar.tsx',{'@/lib/open-play-reservations':constants,react,'next/link':'a','./public-open-play.module.css':{}},{React,Intl}).default;
 const html=renderToStaticMarkup(Calendar({slots:[{...slot,remaining_children:5,is_closed:false,is_full:false}]}));
 assert.match(html,/href="\/login\?next=%2Flanding%2Fopen-play%3Fslot%3Davailable"/);
 assert.match(html,/Your spot is confirmed after you finish reserving/);
});


test('public guests see the private closing time and blocked arrival windows without any party identity',async()=>{
 const windows=[{...slot,id:'before',starts_at:'2026-11-16T19:00:00Z',ends_at:'2026-11-16T20:00:00Z'}, {...slot,id:'during',starts_at:'2026-11-16T20:00:00Z',ends_at:'2026-11-16T21:00:00Z'}];
 const admin={from(table){const q={select(){return q},eq(){return q},neq(){return q},gte(){return q},lt(){return q},gt(){return q},order(){return q},range(){return Promise.resolve({data:[],error:null})},then(resolve){return resolve({data:table==='open_play_reservation_slots'?windows:[],error:null})}};return q}};
 const privateDays=[privacy.privatePartyWindow('2026-11-16T20:00:00Z')];
 const {loadPublicOpenPlaySlots}=loadModule('src/lib/public-open-play.ts',{'@/lib/open-play-reservations':constants,'@/lib/private-party-open-play':{...privacy,readPrivatePartyDays:async()=>privateDays}});
 const slots=await loadPublicOpenPlaySlots(admin);
 assert.equal(slots[0].is_closed,false);assert.equal(slots[1].is_closed,true);assert.equal(slots[1].is_private_party_blocked,true);assert.equal(slots[0].closing_at,'2026-11-16T21:00:00.000Z');
 const Calendar=loadModule('src/components/soft-opening/PublicOpenPlayCalendar.tsx',{'@/lib/open-play-reservations':constants,react:React,'next/link':'a','./public-open-play.module.css':{}},{React,Intl}).default;
 const html=renderToStaticMarkup(React.createElement(Calendar,{slots}));assert.match(html,/Open Play ends at 4 PM/);assert.match(html,/Private party/);assert.match(html,/disabled=""/);assert.doesNotMatch(JSON.stringify(slots),/PRIVATE|household|party_id/);
 const unavailable=loadModule('src/lib/public-open-play.ts',{'@/lib/open-play-reservations':constants,'@/lib/private-party-open-play':{...privacy,readPrivatePartyDays:async()=>{throw Error('Unable to verify')}}});
 await assert.rejects(unavailable.loadPublicOpenPlaySlots(admin),/Unable to verify/);
});

test('public calendar drops 5–6 PM windows after November 16 even when they are open in the database',async()=>{
 const windows=[{...slot,starts_at:'2026-11-16T21:00:00Z',ends_at:'2026-11-16T22:00:00Z'},{...slot,id:'late',starts_at:'2026-11-16T22:00:00Z',ends_at:'2026-11-16T23:00:00Z'}];
 const admin={from(table){const q={select(){return q},eq(){return q},neq(){return q},gte(){return q},lt(){return q},gt(){return q},order(){return q},range(){return Promise.resolve({data:[],error:null})},then(resolve){return resolve({data:table==='open_play_reservation_slots'?windows:[],error:null})}};return q}};
 const {loadPublicOpenPlaySlots}=loadModule('src/lib/public-open-play.ts',{'@/lib/open-play-reservations':constants,'@/lib/private-party-open-play':{...privacy,readPrivatePartyDays:async()=>[]}});
 const result=await loadPublicOpenPlaySlots(admin);assert.equal(result.length,1);assert.equal(result[0].id,slot.id);
});


test('November 22 calendar shows final 1–2 PM arrival and 3 PM closing without the usual 6 PM message', () => {
 const closing='2026-11-22T20:00:00.000Z';
 const slots=[9,10,11,12,13].map(hour=>({...slot,id:'nov22-'+hour,starts_at:`2026-11-22T${hour+5}:00:00Z`,ends_at:`2026-11-22T${hour+6}:00:00Z`,remaining_children:6,is_closed:false,is_full:false,closing_at:closing}));
 const Calendar=loadModule('src/components/soft-opening/PublicOpenPlayCalendar.tsx',{'@/lib/open-play-reservations':constants,react:React,'next/link':'a','./public-open-play.module.css':{}},{React,Intl}).default;
 const html=renderToStaticMarkup(React.createElement(Calendar,{slots}));
 assert.match(html,/Sunday, November 22/);assert.match(html,/Open Play ends at 3 PM/);assert.match(html,/last arrival window on this date is 1 PM–2 PM/);
 assert.doesNotMatch(html,/we close at 6 PM|last arrival window is 4–5 PM/);
});

test('selected party arrival warns visitors before they continue to sign in', () => {
 const states=['2026-11-14','2026-11','available'];let index=0;
 const react={...React,useState:()=>[states[index++],()=>{}]};
 const Calendar=loadModule('src/components/soft-opening/PublicOpenPlayCalendar.tsx',{'@/lib/open-play-reservations':constants,react,'next/link':'a','./public-open-play.module.css':{}},{React,Intl}).default;
 const html=renderToStaticMarkup(React.createElement(Calendar,{slots:[{...slot,has_shared_party:true,remaining_children:3,is_closed:false,is_full:false}]}));
 assert.match(html,/A birthday party will be taking place during your visit/);
 assert.match(html,/confirm before reserving/);
});

test('January 3 public calendar and booking notice show 10:30am departure',async()=>{
 const windows=[{...slot,starts_at:'2027-01-03T14:00:00Z',ends_at:'2027-01-03T15:00:00Z'}];
 const admin={from(table){const q={select(){return q},eq(){return q},neq(){return q},gte(){return q},lt(){return q},gt(){return q},order(){return q},range(){return Promise.resolve({data:[],error:null})},then(resolve){return resolve({data:table==='open_play_reservation_slots'?windows:[],error:null})}};return q}};
 const privateDays=[privacy.privatePartyWindow('2027-01-03T15:00:00Z')];
 const {loadPublicOpenPlaySlots}=loadModule('src/lib/public-open-play.ts',{'@/lib/open-play-reservations':constants,'@/lib/private-party-open-play':{...privacy,readPrivatePartyDays:async()=>privateDays}});
 const slots=await loadPublicOpenPlaySlots(admin);
 assert.equal(slots[0].closing_at,'2027-01-03T15:30:00.000Z');
 assert.match(slots[0].booking_notice,/leave by 10:30 AM/);
 assert.equal(slots[0].reopens_at,undefined);
 assert.match(slots[0].booking_notice,/No afternoon Open Play/);
 assert.doesNotMatch(slots[0].booking_notice,/resumes/);
 const Calendar=loadModule('src/components/soft-opening/PublicOpenPlayCalendar.tsx',{'@/lib/open-play-reservations':constants,react:React,'next/link':'a','./public-open-play.module.css':{}},{React,Intl}).default;
 const html=renderToStaticMarkup(React.createElement(Calendar,{slots}));
 assert.match(html,/Open Play ends at 10:30 AM/);
 assert.doesNotMatch(html,/Open Play resumes/);
 assert.doesNotMatch(html,/leave by 11 AM/);
});


test('February 27 calendar and booking notice show 10:30am departure and 2pm reopening',async()=>{
 const windows=[{...slot,starts_at:'2027-02-27T14:00:00Z',ends_at:'2027-02-27T15:00:00Z'}];
 const admin={from(table){const q={select(){return q},eq(){return q},neq(){return q},gte(){return q},lt(){return q},gt(){return q},order(){return q},range(){return Promise.resolve({data:[],error:null})},then(resolve){return resolve({data:table==='open_play_reservation_slots'?windows:[],error:null})}};return q}};
 const privateDays=[privacy.privatePartyWindow('2027-02-27T15:00:00Z')];
 const {loadPublicOpenPlaySlots}=loadModule('src/lib/public-open-play.ts',{'@/lib/open-play-reservations':constants,'@/lib/private-party-open-play':{...privacy,readPrivatePartyDays:async()=>privateDays}});
 const slots=await loadPublicOpenPlaySlots(admin);
 assert.equal(slots[0].closing_at,'2027-02-27T15:30:00.000Z');
 assert.match(slots[0].booking_notice,/leave by 10:30 AM/);
 assert.equal(slots[0].reopens_at,'2027-02-27T19:00:00.000Z');
 assert.match(slots[0].booking_notice,/resumes at 2:00 PM/);
 assert.doesNotMatch(slots[0].booking_notice,/resumes at 1/);
 const Calendar=loadModule('src/components/soft-opening/PublicOpenPlayCalendar.tsx',{'@/lib/open-play-reservations':constants,react:React,'next/link':'a','./public-open-play.module.css':{}},{React,Intl}).default;
 const html=renderToStaticMarkup(React.createElement(Calendar,{slots}));
 assert.match(html,/leave by 10:30 AM/);
 assert.match(html,/Open Play resumes at 2 PM/);
 assert.doesNotMatch(html,/leave by 11 AM/);
});
