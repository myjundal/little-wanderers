import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule } from './helpers/class-preregistration-harness.mjs';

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
    const q = {select(){return q;},eq(){return q;},gte(){return q;},order(){return q;},in(key, value){assert(value.length <= 100);ids=value;return q;},range(a,b){from=a;to=b;return q;},then(resolve){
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
    '@/lib/party-config': {},
    '@/lib/reservation-admission-status': {getReservationAdmissionStatuses:async()=>new Map()},
    '@/lib/square-client': {squareEnvironment:()=> 'production'},
  });
  const response = await route.GET();
  const result = await response.json();
  assert.equal(response.status,200);
  assert.equal(result.reservations.length,1102);
  assert.equal(result.reservations.at(-1).household_name,'h-1101');
});
