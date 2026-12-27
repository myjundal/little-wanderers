import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './helpers/class-preregistration-harness.mjs';
function harness({refs=false,conflict=false,paid=false,denied=false}={}) {
 let writes=0,closes=0;
 const booking={id:'party',status:'pending',updated_at:'v1',square_environment:'production',square_customer_id:refs?'customer':null,square_order_id:refs?'order':null,square_invoice_id:refs?'invoice':null,deposit_paid_cents:paid?15000:0,balance_paid_cents:0,payment_review_required:false};
 const q={select(){return q},eq(){return q},update(){writes++;return q},async maybeSingle(){return {data:writes?(conflict?null:{id:'party',status:'cancelled'}):booking,error:null}}};
 const route=loadModule('src/app/api/admin/party-bookings/[id]/status/route.ts',{
  '@/lib/authz':{requireOwnerContext:async()=>denied?{ok:false,response:Response.json({ok:false},{status:403})}:{ok:true,admin:{from:()=>q}}},
  '@/lib/party-deposit':{partyCheckoutFromBooking:b=>b,closePartyCheckout:async()=>{closes++;return {status:paid?'completed':'cancelled'}}},
 });
 return {get writes(){return writes},get closes(){return closes},run:()=>route.PATCH({json:async()=>({status:'cancelled'})},{params:Promise.resolve({id:'party'})})};
}
test('an unpaid checkout with no Square references cancels without creating or reconciling an invoice',async()=>{const h=harness();assert.equal((await h.run()).status,200);assert.equal(h.writes,1);assert.equal(h.closes,0)});
test('linked or paid checkouts retain provider verification and never silently release a paid booking',async()=>{for(const paid of [false,true]){const h=harness({refs:true,paid});assert.equal((await h.run()).status,paid?409:200);assert.equal(h.closes,1);assert.equal(h.writes,0)}});
test('cancellation reports concurrent changes and still requires owner authority',async()=>{assert.equal((await harness({conflict:true}).run()).status,409);const h=harness({denied:true});assert.equal((await h.run()).status,403);assert.equal(h.writes,0)});
