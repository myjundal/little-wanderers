import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSquareModules } from './helpers/admission-pos-harness.mjs';

const ids = [1, 2, 3].map(n => `10000000-0000-4000-8000-${String(n).padStart(12,'0')}`);
function harness({ missing = false, mixed = false, failAt = -1, duplicateAt = -1, paymentFailure = false, pricingFailure = false, correctionFailure = false, infant = false, member = false } = {}) {
  const calls = [], corrections = [];
  const admin = { from(table) {
    let values;
    const q = { select(){ return q; }, in(){ return q; }, eq(key,value){ calls.push(['guard',key,value]); return q; },
      is(key,value){ calls.push(['guard',key,value]); return q; }, update(value){ values = value; return q; },
      then(resolve){
        calls.push(['read',table]);
        if (table === 'people') resolve({data:ids.slice(0,missing?2:3).map((id,i)=>({id,household_id:mixed&&i===2?'other':'family'})),error:null});
        else { corrections.push(values); resolve({data:correctionFailure?[]:[{id:'saved'}],error:null}); }
      },
    }; return q;
  }, async rpc(name,args){
    const index=ids.indexOf(args.p_person_id);calls.push(['rpc',name,args]);
    return {data:index===failAt?{ok:false,code:'waiver_required',error:'Waiver required'}:index===duplicateAt?{ok:false,code:'already_checked_in'}:{ok:true,checkin_id:'visit-'+index},error:null};
  } };
  const mod=loadSquareModules({mocks:{
    '@/lib/family-gift-card':{autoPayAfterCheckin:async()=>{calls.push(['gift-card']);return {status:'not_configured'};}},
    '@/lib/open-play-reservations':{isUuid:value=>ids.includes(value)},
    '@/lib/square-client':{squareEnvironment:()=> 'production'},
    '@/lib/soft-opening-payments':{reconcileOpenPlayPayments:async(_db,family,options)=>{calls.push(['payment',family,options]);if(paymentFailure)throw Error('Pending review');}},
    '@/lib/infant-sibling-admission':{readInfantSiblingAdmission:async(_db,selected)=>{
      calls.push(['pricing',Array.from(selected)]);if(pricingFailure)throw Error('Offline');
      const visits=ids.map((person_id,i)=>({id:'visit-'+i,person_id,price_cents:1600,payment_status:'due'}));
      return {householdId:'family',visits,priced:visits.map(row=>({...row,price_cents:infant||member?0:1600,payment_status:infant||member?'covered':'due',infant_sibling_free:infant,founding_membership_applied:member}))};
    }},
  }}).load('src/lib/family-checkin.ts');
  return {calls,corrections,run:(selected=ids,options)=>mod.checkInFamily({admin,user:{id:'authenticated-staff'},role:'staff'},selected,'staff_manual',options)};
}
test('three visitors share one family lookup, one online-payment check and one pricing review',async()=>{
  const h=harness();const response=await h.run();const result=await response.json();
  assert.equal(response.status,200);assert.equal(result.results.length,3);
  assert.equal(h.calls.filter(c=>c[0]==='payment').length,1);assert.equal(h.calls.filter(c=>c[0]==='pricing').length,1);
  assert.equal(h.calls.filter(c=>c[0]==='read').length,1);assert.equal(h.calls.filter(c=>c[0]==='rpc').length,3);
  for(const c of h.calls.filter(c=>c[0]==='rpc')){assert.equal(c[2].p_staff_user_id,'authenticated-staff');assert.equal(c[2].p_staff_role,'staff');assert.equal(c[2].p_source,'staff_manual');assert.equal(Object.keys(c[2]).length,5);}
  assert.equal(h.calls.find(c=>c[0]==='payment')[2].allowPending,true);
});
test('server waiver/capacity failures stop later entries and price successful partial entries once',async()=>{
  const h=harness({failAt:1});const response=await h.run();const result=await response.json();
  assert.equal(response.status,409);assert.equal(result.code,'waiver_required');assert.equal(result.results.length,2);
  assert.equal(h.calls.filter(c=>c[0]==='rpc').length,2);assert.deepEqual(h.calls.find(c=>c[0]==='pricing')[1],['visit-0']);
});
test('already checked-in visitors are accepted idempotently and only new entries are repriced',async()=>{
  const h=harness({duplicateAt:0});const response=await h.run();assert.equal(response.status,200);
  assert.deepEqual(h.calls.find(c=>c[0]==='pricing')[1],['visit-1','visit-2']);
});
test('invalid, repeated, missing and mixed-family visitors cannot start check-in or payment verification',async()=>{
  for(const selection of [[],[ids[0],ids[0]],['invalid'],Array(31).fill(ids[0])]){
    const h=harness();assert.equal((await h.run(selection)).status,400);assert.equal(h.calls.length,0);
  }
  for(const [options,status] of [[{missing:true},404],[{mixed:true},400]]){
    const h=harness(options);assert.equal((await h.run()).status,status);assert(!h.calls.some(c=>c[0]==='payment'||c[0]==='rpc'));
  }
});
test('unverified online payment blocks entries and unavailable pricing keeps saved visits visibly unconfirmed',async()=>{
  const p=harness({paymentFailure:true});assert.equal((await p.run()).status,503);assert(!p.calls.some(c=>c[0]==='rpc'));
  const h=harness({pricingFailure:true});const response=await h.run();assert.equal(response.status,503);assert.equal((await response.json()).results.length,3);
});
test('infant and membership corrections retain unpaid/no-order guards; failed corrections require refresh',async()=>{
  for(const options of [{infant:true},{member:true}]){
    const h=harness(options);assert.equal((await h.run()).status,200);assert.equal(h.corrections.length,3);
    assert(h.corrections.every(row=>row.price_cents===0&&row.payment_status==='covered'));
    assert(h.calls.some(c=>c[0]==='guard'&&c[1]==='payment_status'&&c[2]==='due'));
    assert(h.calls.some(c=>c[0]==='guard'&&c[1]==='square_order_id'&&c[2]===null));
  }
  const h=harness({infant:true,correctionFailure:true});assert.equal((await h.run()).status,503);
});


test('batch route authenticates once and cannot accept forged amounts or a mixed request format', async()=>{
  let authenticated=0,received;
  const mod=loadSquareModules({mocks:{
    '@/lib/authz':{requireStaffContext:async()=>{authenticated++;return {ok:true,user:{id:'staff'},role:'staff',admin:{}};}},
    '@/lib/family-checkin':{checkInFamily:async(context,selected,source,options)=>{received={context,selected:Array.from(selected),source,options};return Response.json({ok:true});}},
  }}).load('src/app/api/checkin/route.ts');
  assert.equal((await mod.POST({json:async()=>({person_ids:ids,source:'staff_manual',price_cents:0,p_staff_role:'owner'})})).status,200);
  assert.equal(authenticated,1);assert.equal(received.context.role,'staff');assert.deepEqual(received.selected,ids);
  assert.equal((await mod.POST({json:async()=>({person_ids:ids,source:'staff_manual',payment_method:'cash'})})).status,200);
  assert.equal(received.options.paymentMethod,'cash');
  assert.equal((await mod.POST({json:async()=>({person_ids:ids,payment_method:'forged'})})).status,400);
  assert.equal((await mod.POST({json:async()=>({person_ids:ids,person_id:ids[0]})})).status,400);
  const denied=loadSquareModules({mocks:{'@/lib/authz':{requireStaffContext:async()=>({ok:false,response:Response.json({ok:false},{status:403})})}}}).load('src/app/api/checkin/route.ts');
  assert.equal((await denied.POST({json:async()=>({person_ids:ids})})).status,403);
});


test('explicit cash check-in preserves pricing and waiver checks while skipping gift-card autopay', async () => {
  const cash = harness();
  const result = await (await cash.run(ids, { paymentMethod: 'cash' })).json();
  assert.equal(result.ok, true);
  assert.equal(result.results.length, 3);
  assert.ok(cash.calls.some(call => call[0] === 'pricing'));
  assert.ok(!cash.calls.some(call => call[0] === 'gift-card'));
  assert.ok(result.results.every(entry => entry.payment_status === 'due'));
  const standard = harness(); await standard.run();
  assert.equal(standard.calls.filter(call => call[0] === 'gift-card').length, 1);
});
