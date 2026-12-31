import {test} from 'node:test';
import assert from 'node:assert/strict';
import {loadSquareModules} from './helpers/admission-pos-harness.mjs';

const saleId='50000000-0000-4000-8000-000000000001';
function fixture() {
 const state={enabled:true,prepaid:false,balance:20000,visits:[{id:'visit',person_id:'adrian',price_cents:1600,payment_status:'due',square_order_id:null}],sales:[],journals:new Map(),calls:[],charged:false,loseResponse:false};
 const consent={version:1,enabled:true,household_id:'family',gift_card_id:'gftc:test',customer_id:'customer',person_ids:['adrian'],max_visit_cents:1600,consent_text:'Please use this card for Adrian every visit, including today.',consent_at:new Date().toISOString(),consent_phone:'+18605935887'};
 const admin={from(table){let filters={},op='read',record;const q={select(){return q;},eq(k,v){filters[k]=v;return q;},is(k,v){filters[k]=v;return q;},gte(){return q;},lt(){return q;},limit(){return q;},overlaps(){return q;},maybeSingle(){return q;},single(){return q;},insert(r){op='insert';record=r;return q;},update(r){op='update';record=r;return q;},async then(resolve){
  if(table==='webhook_log'){
   if(filters.provider==='family-gift-card-consent')return resolve({data:{payload:{...consent,enabled:state.enabled}}});
   const key=record?.event_id||filters.event_id;
   if(op==='insert'){if(state.journals.has(key))return resolve({error:{code:'23505'}});state.journals.set(key,structuredClone(record));return resolve({error:null});}
   return resolve({data:state.journals.get(key)||null});
  }
  if(table==='checkins')return resolve({data:structuredClone(state.visits)});
  if(table==='admission_pos_sales'){
   if(op==='update'){const sale=state.sales.find(s=>s.id===filters.id&&s.launched_at==null);if(!sale)return resolve({data:null});Object.assign(sale,record);return resolve({data:structuredClone(sale)});}
   return resolve({data:state.sales.filter(s=>s.status==='open')});
  }
  throw Error(table);
 }};return q;},async rpc(name,args){assert.equal(name,'prepare_admission_pos');state.calls.push(['prepare',args]);const sale={id:saleId,status:'open',environment:'production',location_id:'location',created_by_user_id:args.p_user,checkin_ids:['visit'],amount_cents:1600,order_id:null,launched_at:null};state.sales.push(sale);return {data:structuredClone(sale)};}};
 const api=loadSquareModules({mocks:{
  '@/lib/admission-prepayments':{getAdmissionPrepayments:async(_admin,visits)=>state.prepaid?visits.map(visit=>({...visit,payment_status:'prepaid',price_cents:0})):visits},
  '@/lib/square-client':{paymentFlowEnabled:()=>true,squareEnvironment:()=> 'production',squareConfig:()=>({environment:'production',locationId:'location'}),assertUsd:(m,a)=>assert.deepEqual(m,{amount:a,currency:'USD'}),squareRequest:async(path,method,body)=>{
   state.calls.push([path,method,structuredClone(body)]);
   if(body?.idempotency_key)assert.ok(body.idempotency_key.length<=45,'Square idempotency key limit');
   if(path==='/v2/orders')return {order:{id:'order',location_id:'location',total_money:{amount:1600,currency:'USD'},tenders:state.charged?[{payment_id:'payment'}]:[]}};
   if(path.startsWith('/v2/gift-cards/'))return {gift_card:{id:'gftc:test',state:'ACTIVE',customer_ids:['customer'],balance_money:{amount:state.balance,currency:'USD'}}};
   if(path==='/v2/payments'){assert.equal(body.idempotency_key,'fg-pay:'+saleId);assert.equal(body.source_id,'gftc:test');assert.equal(body.note,`LW admission ${saleId}`);assert.equal(body.amount_money.amount,1600);assert.equal(state.charged,false);state.charged=true;state.balance-=1600;if(state.loseResponse)throw Error('response lost');return {payment:{id:'payment',status:'COMPLETED',order_id:'order'}};}
   throw Error(path);
  }},
  '@/lib/square-admission-pos':{verifyAdmissionPos:async(_admin,sale,order)=>{assert.equal(sale.id,saleId);assert.equal(order,'order');assert.equal(state.charged,true);state.sales[0].status='paid';state.visits[0].payment_status='paid';state.visits[0].square_order_id=order;}},
 }}).load('src/lib/family-gift-card.ts');
 return {api,admin,state,consent,pay:()=>api.autoPayFamilyGiftCard(admin,'family','staff')};
}
test('consented family gift card settles the exact visit and repeated check-in never charges twice',async()=>{
 const h=fixture();assert.equal((await h.pay()).status,'paid');assert.equal(h.state.balance,18400);assert.equal(h.state.visits[0].payment_status,'paid');assert.equal((await h.pay()).status,'nothing_due');assert.equal(h.state.calls.filter(c=>c[0]==='/v2/payments').length,1);
});
test('a lost payment response resumes the frozen provider order without a second debit',async()=>{
 const h=fixture();h.state.loseResponse=true;await assert.rejects(h.pay,/response lost/);assert.equal(h.state.balance,18400);assert.equal((await h.pay()).status,'paid');assert.equal(h.state.balance,18400);assert.equal(h.state.calls.filter(c=>c[0]==='/v2/payments').length,1);
});
test('disabled consent, another child, higher daily total and insufficient funds never debit',async()=>{
 for(const edit of [h=>h.state.enabled=false,h=>h.state.visits[0].person_id='other',h=>h.state.visits[0].price_cents=2600,h=>h.state.balance=1000]){
  const h=fixture();edit(h);await h.pay().catch(()=>{});assert.equal(h.state.calls.filter(c=>c[0]==='/v2/payments').length,0);assert.equal(h.state.visits[0].payment_status,'due');
 }
});
test('an already launched iPad checkout cannot silently turn into another gift-card charge',async()=>{
 const h=fixture();h.state.sales.push({id:'ipad',status:'open',order_id:null,launched_at:new Date().toISOString()});await assert.rejects(h.pay,/already open/);assert.equal(h.state.calls.length,0);
});
test('uncertain charge leaves the frozen sale for reconciliation and returns a do-not-collect warning',async()=>{
 const h=fixture();h.state.loseResponse=true;const result=await h.api.autoPayAfterCheckin(h.admin,'family','staff');assert.equal(result.status,'review');assert.match(result.message,/do not collect/i);assert.equal(h.state.sales[0].order_id,'gift:'+saleId);assert.equal(h.state.balance,18400);
});
test('verified online admission prevents a saved gift card debit before any sale is prepared',async()=>{
 const h=fixture();h.state.prepaid=true;assert.equal((await h.pay()).status,'nothing_due');assert.equal(h.state.balance,20000);assert.equal(h.state.calls.length,0);assert.equal(h.state.sales.length,0);
});
