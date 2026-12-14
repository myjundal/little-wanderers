import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSquareModules } from './helpers/admission-pos-harness.mjs';
import { memoryAdmin } from './helpers/family-memory-admin.mjs';
const partyId='10000000-0000-4000-8000-000000000001',family='10000000-0000-4000-8000-000000000002';
const money=amount=>({amount,currency:'USD'});
function fixture() {
  const p={id:partyId,household_id:family,status:'confirmed',created_at:'2026-11-30T18:00:00Z',updated_at:'v1',start_time:'2026-12-13T20:00:00Z',end_time:'2026-12-13T23:00:00Z',notes:'Original party note',price_quote_cents:30000,square_environment:'production',square_location_id:'location',square_customer_id:'customer',square_order_id:'deposit-order',square_invoice_id:'deposit-invoice',square_invoice_version:3,square_invoice_status:'PARTIALLY_PAID',square_invoice_url:'https://squareup.com/old',deposit_paid_cents:15000,balance_paid_cents:0,remaining_balance_cents:15000,payment_review_required:false,current_child_count:12,current_adult_count:16};
  const db={party_bookings:[p],households:[{id:family,name:'Wei Bao Family',email:'parent@example.test'}],membership_events:[]},admin=memoryAdmin(db),from=admin.from;let update=1;
  admin.from=table=>{const q=from(table),write=q.update;if(table==='party_bookings')q.update=patch=>{assert(!['square_invoice_id','square_order_id','square_environment'].some(k=>Object.hasOwn(patch,k)),'provider associations must remain immutable');return write({...patch,updated_at:'v'+(++update)});};return q;};
  const oldInvoice={id:'deposit-invoice',version:3,location_id:'location',order_id:'deposit-order',primary_recipient:{customer_id:'customer',email_address:'parent@example.test'},delivery_method:'SHARE_MANUALLY',status:'PARTIALLY_PAID',payment_requests:[{request_type:'DEPOSIT',computed_amount_money:money(15000),total_completed_amount_money:money(15000),automatic_payment_source:'NONE'},{request_type:'BALANCE',computed_amount_money:money(15000),total_completed_amount_money:money(0),automatic_payment_source:'NONE'}]};
  const oldOrder={id:'deposit-order',location_id:'location',customer_id:'customer',reference_id:partyId,state:'OPEN',total_money:money(30000),tenders:[{payment_id:'deposit-payment'}],line_items:[{name:'Birthday party',total_money:money(30000)}]};
  const payments={'deposit-payment':{id:'deposit-payment',order_id:'deposit-order',location_id:'location',status:'COMPLETED',amount_money:money(15000),refunded_money:money(0),created_at:'2026-11-30T18:00:00Z'}};
  let newOrder,newInvoice,lose='',cancelCount=0,publishCount=0,orderCount=0,invoiceCount=0;
  const calls=[],once=new Map();
  const square={squareConfig:()=>({environment:'production',locationId:'location'}),assertUsd:(m,n)=>{assert.equal(m?.currency,'USD');assert.equal(m?.amount,n);},assertSquarePaymentUrl:u=>{assert(u?.startsWith('https://squareup.com/'));return u;},squareRequest:async(path,method='GET',body)=>{
    calls.push({path,method,body:structuredClone(body)});
    if(method==='POST'&&body.idempotency_key&&once.has(body.idempotency_key))return structuredClone(once.get(body.idempotency_key));
    let result;
    if(path==='/v2/invoices/deposit-invoice/cancel'){assert.equal(method,'POST');assert.equal(body.version,oldInvoice.version);assert.equal(oldInvoice.status,'PARTIALLY_PAID');oldInvoice.status='CANCELED';oldInvoice.version++;oldOrder.state='COMPLETED';oldOrder.total_money=money(15000);oldOrder.line_items=[{name:'Custom amount',total_money:money(15000)}];cancelCount++;result={invoice:oldInvoice};}
    else if(path==='/v2/orders'&&method==='POST'){assert(body.order.reference_id.length<=40,'Square order reference limit is 40 characters');assert.match(body.order.reference_id,/^pf:[0-9a-f-]{36}$/i);assert.equal(oldInvoice.status,'CANCELED','close previous balance first');newOrder={...structuredClone(body.order),id:'balance-order',state:'OPEN',total_money:money(35000)};newOrder.line_items=[{name:'Birthday party balance',total_money:money(35000)}];orderCount++;result={order:newOrder};}
    else if(path==='/v2/invoices'&&method==='POST'){assert.equal(body.invoice.delivery_method,'EMAIL');assert.equal(body.invoice.payment_requests[0].automatic_payment_source,'NONE');assert.equal(body.invoice.store_payment_method_enabled,false);assert.equal(body.invoice.payment_requests[0].tipping_enabled,false);newInvoice={...structuredClone(body.invoice),id:'balance-invoice',version:0,status:'DRAFT'};newInvoice.primary_recipient.email_address='parent@example.test';newInvoice.payment_requests[0].computed_amount_money=money(35000);newInvoice.payment_requests[0].total_completed_amount_money=money(0);invoiceCount++;result={invoice:newInvoice};}
    else if(path==='/v2/invoices/balance-invoice/publish'){assert.equal(method,'POST');assert.equal(newInvoice.status,'DRAFT');assert.equal(body.version,newInvoice.version);newInvoice.status='UNPAID';newInvoice.version++;newInvoice.public_url='https://squareup.com/balance';publishCount++;result={invoice:newInvoice};}
    else if(method==='GET'&&path==='/v2/invoices/deposit-invoice')result={invoice:oldInvoice};
    else if(method==='GET'&&path==='/v2/orders/deposit-order')result={order:oldOrder};
    else if(method==='GET'&&path==='/v2/invoices/balance-invoice')result={invoice:newInvoice};
    else if(method==='GET'&&path==='/v2/orders/balance-order')result={order:newOrder};
    else if(method==='GET'&&path.startsWith('/v2/payments/'))result={payment:payments[path.split('/').pop()]};
    else throw Error('Unexpected provider call '+method+' '+path);
    if(method==='POST'&&body.idempotency_key)once.set(body.idempotency_key,structuredClone(result));
    if(lose===path&&method==='POST'){lose='';throw Error('Provider response lost');}
    return structuredClone(result);
  }};
  const loader=loadSquareModules({env:{VERCEL_ENV:'production'},now:'2026-12-13T23:05:00Z',mocks:{'@/lib/square-client':square}}),api=loader.load('src/lib/party-final-invoices.ts');
  const input={partyId,balanceCents:35000,message:'Hi Wejia, thank you for celebrating Giovana’s birthday with us today! Your remaining balance is $350.00. Thank you for choosing Little Wanderers!'};
  return {api,loader,admin,db,p,oldInvoice,oldOrder,calls,input,get invoice(){return newInvoice;},get order(){return newOrder;},counts:()=>({cancelCount,publishCount,orderCount,invoiceCount}),lose:path=>{lose=path;},pay:(amount=35000)=>{newInvoice.status=amount===35000?'PAID':'PARTIALLY_PAID';newInvoice.version++;newInvoice.payment_requests[0].total_completed_amount_money=money(amount);newOrder.state=amount===35000?'COMPLETED':'OPEN';newOrder.tenders=[{payment_id:'balance-payment'}];payments['balance-payment']={id:'balance-payment',order_id:'balance-order',location_id:'location',status:'COMPLETED',amount_money:money(amount),refunded_money:money(0),created_at:'2026-12-13T23:30:00Z'};},payments};
}
test('preview is read-only; sending replaces only the old unpaid balance, retaining the deposit and sending one thankful $350 invoice',async()=>{
  const h=fixture(),preview=await h.api.previewFinalPartyInvoice(h.admin,h.input);assert.equal(preview.journal.balance_cents,35000);assert.equal(preview.journal.total_cents,50000);assert.equal(h.admin.writes.length,0);assert(h.calls.every(c=>c.method==='GET'));
  const result=await h.api.sendFinalPartyInvoice(h.admin,h.input);assert.equal(result.status,'UNPAID');assert.equal(result.email,'parent@example.test');assert.equal(result.balance_cents,35000);assert.equal(result.sent_at,'2026-12-13T23:05:00.000Z');assert.equal(h.p.price_quote_cents,50000);assert.equal(h.p.deposit_paid_cents,15000);assert.equal(h.p.balance_paid_cents,0);assert.equal(h.p.remaining_balance_cents,35000);assert.equal(h.p.square_order_id,'deposit-order');assert.equal(h.p.square_invoice_id,'deposit-invoice');assert.equal(h.p.current_child_count,12);assert.equal(h.p.current_adult_count,16);
  assert.equal(h.invoice.description,h.input.message);assert.equal(h.invoice.sale_or_service_date,'2026-12-13');assert.equal(h.invoice.payment_requests[0].due_date,'2026-12-13');assert.equal(h.db.membership_events.filter(e=>e.action==='party_receipt_link').length,2);assert.equal(h.db.membership_events.filter(e=>e.action==='party_final_invoice_snapshot').length,1);
  assert.deepEqual(h.counts(),{cancelCount:1,publishCount:1,orderCount:1,invoiceCount:1});await h.api.sendFinalPartyInvoice(h.admin,h.input);assert.deepEqual(h.counts(),{cancelCount:1,publishCount:1,orderCount:1,invoiceCount:1});assert(!h.calls.some(c=>/refund|\/payments$|\/pay$/.test(c.path)));
});
test('live completed balance funds settle the same booking and legacy reconciliation delegates to the final receipt',async()=>{
  const h=fixture();await h.api.sendFinalPartyInvoice(h.admin,h.input);h.pay();await h.api.reconcileFinalPartyInvoice(h.admin,partyId);assert.equal(h.p.deposit_paid_cents,15000);assert.equal(h.p.balance_paid_cents,35000);assert.equal(h.p.remaining_balance_cents,0);assert.equal(h.p.price_quote_cents,50000);assert.equal(await h.api.reconcileFinalPartyInvoiceEvent(h.admin,h.invoice),true);
  const legacy=h.loader.load('src/lib/square-party.ts');await legacy.reconcilePartyInvoice(h.admin,h.p);assert.equal(h.p.remaining_balance_cents,0);assert.deepEqual(h.counts(),{cancelCount:1,publishCount:1,orderCount:1,invoiceCount:1});
});
test('changed recipient, pending/refunded deposit, unexpected original totals and already paid original balance block all writes',async()=>{
  const cases=[h=>{h.oldInvoice.primary_recipient.email_address='other@example.test';},h=>{h.payments['deposit-payment'].status='PENDING';},h=>{h.payments['deposit-payment'].refunded_money=money(100);},h=>{h.oldOrder.total_money=money(31000);},h=>{h.oldInvoice.status='PAID';h.oldInvoice.payment_requests[1].total_completed_amount_money=money(15000);}];
  for(const change of cases){const h=fixture();change(h);await assert.rejects(h.api.sendFinalPartyInvoice(h.admin,h.input));assert.equal(h.admin.writes.length,0);assert(h.calls.every(c=>c.method==='GET'));}
});
test('lost cancel, order, invoice and publication responses resume without another email, new balance, or refund',async()=>{
  for(const path of ['/v2/invoices/deposit-invoice/cancel','/v2/orders','/v2/invoices','/v2/invoices/balance-invoice/publish']){const h=fixture();h.lose(path);await assert.rejects(h.api.sendFinalPartyInvoice(h.admin,h.input));const done=await h.api.sendFinalPartyInvoice(h.admin,h.input);assert.equal(done.status,'UNPAID');assert.deepEqual(h.counts(),{cancelCount:1,publishCount:1,orderCount:1,invoiceCount:1});assert.equal(h.p.remaining_balance_cents,35000);}
});
test('changed final invoice, pending payment and refund never become completed party revenue',async()=>{
  for(const change of [h=>{h.invoice.primary_recipient.email_address='other@example.test';},h=>{h.invoice.payment_requests[0].computed_amount_money=money(36000);},h=>{h.invoice.status='REFUNDED';},h=>{h.invoice.payment_requests[0].automatic_payment_source='CARD_ON_FILE';},h=>{h.pay();h.payments['balance-payment'].status='PENDING';},h=>{h.pay();h.payments['balance-payment'].refunded_money=money(100);}]){const h=fixture();await h.api.sendFinalPartyInvoice(h.admin,h.input);change(h);await assert.rejects(h.api.reconcileFinalPartyInvoice(h.admin,partyId));assert.equal(h.p.balance_paid_cents,0);assert.equal(h.p.remaining_balance_cents,35000);assert.equal(h.p.payment_review_required,true);}
});
test('different final balance/message is refused and concurrent sends produce one invoice',async()=>{
  const h=fixture();await h.api.sendFinalPartyInvoice(h.admin,h.input);await assert.rejects(h.api.sendFinalPartyInvoice(h.admin,{...h.input,balanceCents:36000}));await assert.rejects(h.api.sendFinalPartyInvoice(h.admin,{...h.input,message:'changed'}));assert.equal(h.p.remaining_balance_cents,35000);
  const f=fixture(),results=await Promise.allSettled([f.api.sendFinalPartyInvoice(f.admin,f.input),f.api.sendFinalPartyInvoice(f.admin,f.input)]);assert(results.some(r=>r.status==='fulfilled'));assert.deepEqual(f.counts(),{cancelCount:1,publishCount:1,orderCount:1,invoiceCount:1});
});

test('owner invoice API rejects missing owner access, cross-origin requests and unconfirmed sends before provider work',async()=>{
  for(const scenario of ['denied','origin','confirmation','amount']){
    let calls=0;
    const route=loadSquareModules({mocks:{'@/lib/revenue-access':{requireRevenueContext:async()=>scenario==='denied'?{ok:false,response:Response.json({ok:false},{status:403})}:{ok:true,admin:{}}},'@/lib/request-origin':{isSameOriginRequest:()=>scenario!=='origin'},'@/lib/party-final-invoices':{previewFinalPartyInvoice:async()=>{calls++;},sendFinalPartyInvoice:async()=>{calls++;}}}}).load('src/app/api/admin/party-bookings/final-invoices/route.ts');
    const body={action:'send',party_id:partyId,balance_cents:scenario==='amount'?'35000':35000,message:'Thank you',confirmation:scenario==='confirmation'?'':'SEND PARTY FINAL BALANCE INVOICE'};
    const response=await route.POST(new Request('https://example.test/api/admin/party-bookings/final-invoices',{method:'POST',body:JSON.stringify(body)}));assert.equal(response.status,['denied','origin'].includes(scenario)?403:400);assert.equal(calls,0);
  }
});
test('signed final invoice events verify the live invoice before legacy logging; unsigned and unavailable proofs remain safe',async()=>{
  for(const scenario of ['valid','unsigned','unavailable']){
    let verifies=0,privateReads=0;
    const route=loadSquareModules({mocks:{'next/server':{},'@supabase/supabase-js':{createClient:()=>({from(){privateReads++;throw Error('Unexpected legacy write');}})},'@/lib/square-webhook':{verifySquareWebhook:()=>scenario!=='unsigned'},'@/lib/party-final-invoices':{reconcileFinalPartyInvoiceEvent:async()=>{verifies++;if(scenario==='unavailable')throw Error('Provider unavailable');return true;}}}}).load('src/app/api/webhooks/square/route.ts');
    const response=await route.POST(new Request('https://example.test/api/webhooks/square',{method:'POST',body:JSON.stringify({type:'invoice.payment_made',data:{object:{invoice:{id:'balance-invoice',order_id:'balance-order',title:'Little Wanderers Birthday Party Balance'}}}})}));assert.equal(response.status,scenario==='valid'?200:scenario==='unsigned'?401:503);assert.equal(verifies,scenario==='unsigned'?0:1);assert.equal(privateReads,0);
  }
});
test('deposit and a separate final invoice conserve $500 on the party service date without recognizing unpaid invoice money',async()=>{
 const h=fixture();await h.api.sendFinalPartyInvoice(h.admin,h.input);const {revenueServices,calculateRevenue}=h.loader.load('src/lib/service-day-revenue.ts'),{allocatePartyRevenue}=h.loader.load('src/lib/party-revenue-allocation.ts'),{readRevenueEvidence}=h.loader.load('src/lib/service-day-revenue-data.ts');
 for(const paid of [false,true]){if(paid)h.pay();const evidence=await Promise.all(['deposit-order','balance-order'].map(id=>readRevenueEvidence(id))),sources={parties:[h.p],bookings:[],slots:[],visits:[],series:[],classes:[],registrations:[],partyReceiptLinks:h.db.membership_events.filter(e=>e.action==='party_receipt_link')};const services=allocatePartyRevenue(revenueServices(sources),evidence,sources),report=calculateRevenue(services,new Map(evidence.map(e=>[e.order_id,e])),'2026-12-13');assert.equal(report.rows.length,1);assert.equal(report.net_cents,paid?50000:15000);assert.equal(report.due_cents,paid?0:35000);assert.equal(report.party_cents,paid?50000:15000);assert.equal(report.rows[0].expected_cents,50000);}
});
test('installed database permits the final $500 quote and $350 settled balance while retaining protected provider associations',async t=>{
 const {PGlite}=await import('@electric-sql/pglite'),fs=await import('node:fs'),{localSquareAdmin}=await import('./helpers/admission-pos-harness.mjs');const pg=new PGlite();t.after(()=>pg.close());await pg.exec(fs.readFileSync('tests/fixtures/party-invoice-installed.sql','utf8'));const db=localSquareAdmin(pg),h=fixture(),row={...h.p,updated_at:'2026-12-13T20:00:00Z'};delete row.current_child_count;delete row.current_adult_count;assert.equal((await db.from('party_bookings').insert(row).select('*').single()).error,null);const changed=await db.from('party_bookings').update({price_quote_cents:50000,balance_paid_cents:35000,remaining_balance_cents:0,square_invoice_status:'CANCELED',remaining_balance_payment_url:'https://squareup.com/balance',square_invoice_url:'https://squareup.com/balance'}).eq('id',partyId).select('*').single();assert.equal(changed.error,null);assert.equal(changed.data.square_invoice_id,'deposit-invoice');assert.equal(changed.data.square_order_id,'deposit-order');assert.equal(changed.data.deposit_paid_cents,15000);assert.equal(changed.data.balance_paid_cents,35000);
});
