import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSquareModules } from './helpers/admission-pos-harness.mjs';
import { memoryAdmin } from './helpers/family-memory-admin.mjs';

function fixture({ prepaid = false, mixed = false, covered = false } = {}) {
 const approvalId='10000000-0000-4000-8000-000000000001', household='10000000-0000-4000-8000-000000000002';
 const approval={version:1,environment:'production',household_id:household,enrollment_id:'enrollment',order_id:'order',payment_id:'payment',amount_cents:1600,visit_date:'2026-11-15',expected_card_last4:'4150',reason:'Owner approved refund of the first visit after membership enrollment.'};
 const admin=memoryAdmin({membership_events:[{id:approvalId,household_id:household,action:'first_visit_refund_authorization',created_by_user_id:'5054a175-2ba6-4023-a289-a9b0635ccc5f',created_by_role:'owner',notes:JSON.stringify(approval)}],founding_memberships:[{id:'enrollment',household_id:household,environment:'production',status:prepaid?'pending':'active',square_card_id:'saved',child_ids:['child'],consent_at:'2026-11-15T22:00:00Z'}],checkins:[{id:'visit',person_id:'child',household_id:household,square_environment:'production',square_order_id:'order',price_cents:prepaid?0:1600,payment_status:prepaid?'prepaid':covered?'covered':'paid',checked_in_at:'2026-11-15T19:00:00Z'}],open_play_reservations:prepaid?[{id:'reservation',household_id:household,payment_environment:'production',payment_status:'paid',square_order_id:'order',amount_cents:1600}]:[]});
 const order={id:'order',location_id:'location',total_money:{amount:mixed?2744:1600,currency:'USD'},total_tax_money:{amount:mixed?44:0,currency:'USD'},tenders:[{payment_id:'payment'}]};
 const payment={id:'payment',order_id:'order',location_id:'location',status:'COMPLETED',source_type:'CARD',amount_money:structuredClone(order.total_money),created_at:'2026-11-15T19:01:00Z',card_details:{card:{card_brand:'VISA',last_4:'4150'}},refund_ids:[]};
 const refunds=new Map(), keys=new Map();let posts=0,lose=false,environment='production';
 const square={squareConfig:()=>({environment,locationId:'location'}),assertUsd:(m,n)=>{assert.equal(m?.currency,'USD');assert.equal(m?.amount,n);},squareRequest:async(path,method='GET',body)=>{
  if(path.startsWith('/v2/orders/'))return{order:structuredClone(order)};
  if(path.startsWith('/v2/payments/'))return{payment:structuredClone(payment)};
  if(path.startsWith('/v2/refunds/'))return{refund:structuredClone(refunds.get(path.split('/').at(-1)))};
  assert.equal(path,'/v2/refunds');assert.equal(method,'POST');assert.equal(body.amount_money.amount,1600);assert.equal(body.payment_id,'payment');assert.equal(body.destination_id,undefined);assert(body.idempotency_key.length<=45);
  if(keys.has(body.idempotency_key))return{refund:structuredClone(keys.get(body.idempotency_key))};
  posts++;const refund={id:'refund',payment_id:'payment',status:'PENDING',reason:body.reason,amount_money:body.amount_money};keys.set(body.idempotency_key,refund);refunds.set('refund',refund);
  if(lose){lose=false;throw Error('Lost response');}
  payment.refund_ids.push('refund');payment.refunded_money={amount:1600,currency:'USD'};return{refund:structuredClone(refund)};
 }};
 const api=loadSquareModules({mocks:{'@/lib/square-client':square}}).load('src/lib/approved-first-visit-refund.ts');
 return{api,admin,order,payment,approvalId,approval,refunds,posts:()=>posts,lose:()=>{lose=true;},sandbox:()=>{environment='sandbox';}};
}

test('owner-approved refunds preserve mixed purchases, covered admission and pending prepaid membership',async()=>{
 for(const options of [{mixed:true},{covered:true},{prepaid:true}]){
  const h=fixture(options);const before=structuredClone({visits:h.admin.tables.checkins,members:h.admin.tables.founding_memberships});
  const preview=await h.api.previewApprovedFirstVisitRefund(h.admin,h.approvalId);assert.equal(preview.a.amount_cents,1600);assert.equal(h.admin.writes.length,0);assert.equal(h.posts(),0);
  const r=await h.api.refundApprovedFirstVisit(h.admin,h.approvalId);assert.equal(r.audit_saved,true);assert.equal(r.status,'PENDING');assert.equal(h.posts(),1);
  assert.deepEqual(h.admin.tables.checkins,before.visits);assert.deepEqual(h.admin.tables.founding_memberships,before.members);
  assert.equal((await h.api.refundApprovedFirstVisit(h.admin,h.approvalId)).refund_id,r.refund_id);assert.equal(h.posts(),1);
 }
});
test('lost responses and concurrent attempts share one original-payment refund',async()=>{
 const h=fixture();h.lose();await assert.rejects(h.api.refundApprovedFirstVisit(h.admin,h.approvalId),/Lost response/);
 await Promise.all([h.api.refundApprovedFirstVisit(h.admin,h.approvalId),h.api.refundApprovedFirstVisit(h.admin,h.approvalId)]);assert.equal(h.posts(),1);
});
test('missing approval, another family, incorrect card, later visits, changed amount and unrelated refunds stop all money movement',async()=>{
 for(const scenario of ['approval','actor','family','enrollment','allocation','card','date','paid_after_consent','unpaid','cash','sandbox','prior','split','audit']){
  const h=fixture();
  if(scenario==='approval')h.admin.tables.membership_events[0].action='other';
  if(scenario==='actor')h.admin.tables.membership_events[0].created_by_user_id='other';
  if(scenario==='family')h.admin.tables.checkins[0].household_id='other';
  if(scenario==='enrollment')h.admin.tables.founding_memberships[0].status='canceled';
  if(scenario==='allocation')h.admin.tables.checkins[0].price_cents=1500;
  if(scenario==='card')h.payment.card_details.card.last_4='3146';
  if(scenario==='date')h.payment.created_at='2026-11-16T19:00:00Z';
  if(scenario==='paid_after_consent')h.payment.created_at='2026-11-15T23:00:00Z';
  if(scenario==='unpaid')h.payment.status='APPROVED';
  if(scenario==='cash')h.payment.source_type='CASH';
  if(scenario==='sandbox')h.sandbox();
  if(scenario==='prior')h.payment.refunded_money={amount:100,currency:'USD'};
  if(scenario==='split')h.order.tenders.push({payment_id:'other'});
  if(scenario==='audit')h.admin.failNext('membership_events');
  await assert.rejects(h.api.refundApprovedFirstVisit(h.admin,h.approvalId),scenario);assert.equal(h.posts(),0,scenario);
 }
});
test('changed frozen approval cannot produce another refund',async()=>{
 const h=fixture();await h.api.refundApprovedFirstVisit(h.admin,h.approvalId);
 const a=h.admin.tables.membership_events[0];const v=JSON.parse(a.notes);v.reason='changed';a.notes=JSON.stringify(v);
 await assert.rejects(h.api.refundApprovedFirstVisit(h.admin,h.approvalId),/Frozen refund changed/);assert.equal(h.posts(),1);
});
test('endpoint excludes PIN/staff sessions, cross-origin requests and missing confirmation',async()=>{
 let context={ok:false,response:new Response(null,{status:403})},calls=0;
 const route=loadSquareModules({mocks:{'@/lib/revenue-access':{requireRevenueContext:async()=>context},'@/lib/approved-first-visit-refund':{previewApprovedFirstVisitRefund:async()=>{calls++;return{a:{amount_cents:1600},payment:{id:'payment'},existing:null};},refundApprovedFirstVisit:async()=>{calls++;return{status:'PENDING'};}}}}).load('src/app/api/admin/admission/first-visit-refund/route.ts');
 const req=(extra={},origin='https://example.test')=>new Request('https://example.test/api/admin/admission/first-visit-refund',{method:'POST',headers:{origin},body:JSON.stringify({authorization_id:'10000000-0000-4000-8000-000000000001',action:'refund',...extra})});
 assert.equal((await route.POST(req())).status,403);context={ok:true,admin:{}};
 assert.equal((await route.POST(req({},'https://other.test'))).status,403);assert.equal((await route.POST(req())).status,400);assert.equal(calls,0);
 assert.equal((await route.POST(req({action:'preview'}))).status,200);assert.equal((await route.POST(req({confirmation:'REFUND ORIGINAL ADMISSION PAYMENT'}))).status,200);assert.equal(calls,2);
});
