import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule } from './helpers/class-preregistration-harness.mjs';
import { loadSquareModules } from './helpers/admission-pos-harness.mjs';

const batching = loadModule('src/lib/batched-query.ts');
test('642 families and more than 1000 related rows load without oversized URLs or truncation', async () => {
  const ids = Array.from({length:642}, (_, i) => `family-${i}`);
  const expected = ids.flatMap(id => Array.from({length:6}, (_, i) => ({id:`${id}-${i}`})));
  let calls = 0;
  const result = await batching.readBatchedIds(ids, batch => ({async range(from, to) {
    calls++;
    assert(batch.length <= 100);
    const rows = batch.flatMap(id => expected.filter(row => row.id.startsWith(`${id}-`)));
    return {data:rows.slice(from, to + 1), error:null};
  }}));
  assert.equal(result.error, null);
  assert.deepEqual(Array.from(result.data, row => row.id), expected.map(row => row.id));
  assert(calls > 7);
});

test('calendar reads only the selected month and enriches only the selected Eastern day', async () => {
  const source = [
    ['nov','2026-12-01T04:59:00Z'], ['earlier','2026-12-12T15:00:00Z'],
    ['today','2026-12-30T05:00:00Z'], ['cancelled','2026-12-31T04:59:00Z'],
    ['tomorrow','2026-12-31T05:00:00Z'], ['jan','2027-01-01T05:00:00Z'],
  ].map(([id, starts_at]) => ({id,household_id:`family-${id}`,slot_id:`slot-${id}`,status:id==='cancelled'?'cancelled':'reserved',child_ids:[],slot:{starts_at}}));
  const calls = [], enriched = [], verified = [];
  const db = {from(table) {
    const call={table,filters:[],select:''};calls.push(call);
    let ids=[],from=0,to=999;
    const q={select(fields){call.select=fields;return q;},eq(){return q;},gte(key,value){call.filters.push(['gte',key,value]);return q;},lt(key,value){call.filters.push(['lt',key,value]);return q;},order(){return q;},in(key,value){ids=value;enriched.push(...value);return q;},range(a,b){from=a;to=b;return q;},then(resolve){
      let data=table==='open_play_reservations'?source:table==='households'?ids.map(id=>({id,name:id})):[];
      data=data.filter(row=>call.filters.every(([op,key,value])=>{const actual=key==='slot.starts_at'?row.slot.starts_at:row[key];return op==='gte'?Date.parse(actual)>=Date.parse(value):Date.parse(actual)<Date.parse(value)}));
      resolve({data:data.slice(from,to+1),error:null});
    }};return q;
  }};
  const route=loadSquareModules({mocks:{
    '@/lib/authz':{requireStaffContext:async()=>({ok:true,admin:db})},
    '@/lib/private-party-open-play':{readPrivatePartyDays:async()=>[],overlapsPrivateParty:()=>false},
    '@/lib/waivers':{WAIVER_STATUS_SELECT:'signed_at',getWaiverStatus:()=>({status:'completed'})},
    '@/lib/reservation-admission-status':{getReservationAdmissionStatuses:async(_db,rows)=>{verified.push(...rows.map(row=>row.id));return new Map()}},
    '@/lib/square-client':{squareEnvironment:()=> 'production'},
  }}).load('src/app/api/admin/open-play-reservations/route.ts');
  const result=await (await route.GET(new Request('https://example.test?date=2026-12-30'))).json();
  assert.deepEqual(result.reservations.map(row=>row.id),['today','cancelled']);
  assert.deepEqual(result.calendar_reservations.map(row=>row.id),['earlier','today','cancelled','tomorrow']);
  assert.deepEqual([...new Set(enriched)].sort(),['family-cancelled','family-today']);
  assert.deepEqual(verified,['today','cancelled']);
  const summary=calls.find(call=>call.select.startsWith('id,slot_id,child_count'));
  assert.doesNotMatch(summary.select,/household|contact|payment|people|waiver/);
  assert(summary.select.includes('!inner'));
  for (const date of ['2026-02-30','invalid','2026-13-01']) assert.equal((await route.GET(new Request(`https://example.test?date=${date}`))).status,400);
});

test('a failed later batch returns an error instead of incomplete family data', async () => {
  const result = await batching.readBatchedIds(Array.from({length:101}, (_, i) => `${i}`), batch => ({async range() {
    return batch[0] === '100' ? {data:null,error:{message:'unavailable'}} : {data:[{id:'first'}],error:null};
  }}));
  assert.equal(result.data, null);
  assert.equal(result.error.message, 'unavailable');
});

test('staff calendar resolves every family and reservation above the database page limit', async () => {
  const rows = Array.from({length:1102}, (_, i) => ({id:`r-${i}`,household_id:`h-${i}`,child_ids:[]}));
  const db = {from(table) {
    let ids = [], from = 0, to = 999;
    const q = {select(){return q;},eq(){return q;},gte(){return q;},lt(){return q;},order(){return q;},in(key, value){assert(value.length <= 100);ids=value;return q;},range(a,b){from=a;to=b;return q;},then(resolve){
      const data = table === 'open_play_reservations' ? rows : table === 'households' ? ids.map(id=>({id,name:id})) : [];
      resolve({data:data.slice(from,to+1),error:null});
    }};
    return q;
  }};
  const policy = loadModule('src/lib/open-play-reservations.ts');
  const route = loadModule('src/app/api/admin/open-play-reservations/route.ts', {
    '@/lib/open-play-reservations': policy,
    '@/lib/batched-query': batching,
    '@/lib/authz': {requireStaffContext:async()=>({ok:true,admin:db})},
    '@/lib/private-party-open-play': {readPrivatePartyDays:async()=>[],overlapsPrivateParty:()=>false},
    '@/lib/waivers': {WAIVER_STATUS_SELECT:'signed_at',getWaiverStatus:()=>({status:'valid'})},
    '@/lib/party-config': loadModule('src/lib/party-config.ts'),
    '@/lib/reservation-admission-status': {getReservationAdmissionStatuses:async()=>new Map()},
    '@/lib/square-client': {squareEnvironment:()=> 'production'},
  });
  const response = await route.GET();
  const result = await response.json();
  assert.equal(response.status,200);
  assert.equal(result.reservations.length,1102);
  assert.equal(result.reservations.at(-1).household_name,'h-1101');
});
