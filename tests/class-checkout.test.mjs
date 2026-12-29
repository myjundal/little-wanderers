import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { localSquareAdmin, loadSquareModules } from './helpers/admission-pos-harness.mjs';

async function fixture(t, overrides={}) {
 const db=new PGlite();t.after(()=>db.close());
 await db.exec(fs.readFileSync('tests/fixtures/class-checkout-installed.sql','utf8'));
 const user=crypto.randomUUID(),family=crypto.randomUUID(),child=crypto.randomUUID(),sibling=crypto.randomUUID();
 const sessions=[crypto.randomUUID(),crypto.randomUUID()];
 await db.query('insert into auth.users values($1)',[user]);
 await db.query("insert into households values($1,'fictional@example.invalid')",[family]);
 await db.query("insert into people(id,household_id,role,first_name) values($1,$3,'child','Selected'),($2,$3,'child','Sibling')",[child,sibling,family]);
 await db.query("insert into classes values($1,'Baby Music','scheduled',3000,2,'2026-11-17T15:00:00Z'),($2,'Toddler Yoga','scheduled',2500,2,'2026-11-18T15:30:00Z')",sessions);
 const admin=localSquareAdmin(db),orders=new Map(),payments=new Map(),requests=[];
 const provider=async(url,options={})=>{
  const path=new URL(url).pathname,body=options.body&&JSON.parse(options.body); requests.push({path,method:options.method??'GET',body});
  if(options.method==='POST'&&path==='/v2/online-checkout/payment-links') {
   const id=body.order.reference_id,orderId='order-'+id;
   if(!orders.has(orderId))orders.set(orderId,{id:orderId,location_id:'test-location',reference_id:id,state:'OPEN',total_money:{currency:'USD',amount:body.order.line_items.reduce((sum,line)=>sum+line.base_price_money.amount*Number(line.quantity),0)}});
   return Response.json({payment_link:{id:'link-'+id,order_id:orderId,url:'https://sandbox.square.link/u/'+id}});
  }
  if(path==='/v2/orders/batch-retrieve')return Response.json({orders:overrides.batchOmitOrders?[]:body.order_ids.map(id=>orders.get(id)).filter(Boolean)});
  if(path.startsWith('/v2/orders/'))return Response.json({order:orders.get(path.split('/').at(-1))});
  if(path==='/v2/payments')return Response.json({payments:[...payments.values()]});
  if(path.startsWith('/v2/payments/'))return Response.json({payment:payments.get(path.split('/').at(-1))});
  if(options.method==='DELETE'&&path.startsWith('/v2/online-checkout/payment-links/')) {
   if(overrides.deleteFails)return Response.json({errors:[{code:'INTERNAL_ERROR'}]},{status:500});
   const id=path.split('/').at(-1).slice(5);orders.get('order-'+id).state='CANCELED';
   return Response.json({id:'link-'+id,cancelled_order_id:'order-'+id});
  }
  throw Error('Unexpected provider request '+path);
 };
 const runtime=loadSquareModules({fetch:provider,env:{NEXT_PUBLIC_SQUARE_APPLICATION_ID:'sandbox-app'}, now:'2026-11-16T12:00:00Z'});
 const flow=runtime.load('src/lib/class-checkout.ts');
 const request=flow.classCheckoutRequest({person_id:child,items:sessions.map(class_id=>({class_id}))});
 const start=()=>flow.startClassCheckout(admin,{householdId:family,userId:user,email:'fictional@example.invalid',request});
 const pay=(attempt,patch={})=>{
  const order=orders.get(attempt.order_id),id='receipt-'+attempt.id;
  order.tenders=[{payment_id:id}];order.net_amount_due_money={amount:0,currency:'USD'};
  payments.set(id,{id,order_id:order.id,location_id:'test-location',status:'COMPLETED',amount_money:{amount:attempt.expected_amount_cents,currency:'USD'},created_at:new Date().toISOString(),updated_at:new Date().toISOString(),...patch});
 };
 return {db,admin,user,family,child,sibling,sessions,flow,request,start,pay,requests,orders,payments,runtime};
}

async function theatreFixture(t, kind='theatre') {
 const h=await fixture(t);
 const program=h.runtime.load(`src/lib/january-${kind}.ts`);
 const sessions=program[`JANUARY_${kind.toUpperCase()}_SESSIONS`],title=program[`JANUARY_${kind.toUpperCase()}_TITLE`];
 for(const session of sessions) await h.db.query(
  "insert into classes(id,title,status,price_cents,capacity,start_time) values($1,$2,'scheduled',$4,8,$3)",
  [session.id,title,session.start_time,['ballet','spanish'].includes(kind)?2500:3000]);
 const ids=sessions.map(row=>row.id);
 const start=(personId=h.child,selected=ids)=>h.flow.startClassCheckout(h.admin,{householdId:h.family,userId:h.user,
  request:h.flow.classCheckoutRequest({person_id:personId,items:selected.map(class_id=>({class_id}))})});
 return {...h,program,ids,start};
}

test('Spanish three-date $75 payment confirms three seats and retries remain idempotent',async t=>{
 const h=await theatreFixture(t,'spanish'),first=await h.start();
 assert.equal(first.expected_amount_cents,7500);assert.equal(first.payload.assignments.length,3);
 assert.equal((await h.start()).id,first.id);
 h.pay(first);assert.equal((await h.flow.reconcileClassCheckout(h.admin,first)).status,'completed');
 assert.equal((await h.db.query("select count(*)::int n from class_registrations where status='scheduled'")).rows[0].n,3);
 const sibling=await h.start(h.sibling);assert.equal(sibling.expected_amount_cents,7500);
});

test('Spanish drop-ins cost $25 each, and wrong prices/dates are rejected before Square',async t=>{
 const h=await theatreFixture(t,'spanish');
 for(const count of [1,2,3]) {
  const request=h.flow.classCheckoutRequest({person_id:h.child,items:h.ids.slice(0,count).map(class_id=>({class_id}))});
  const result=await h.flow.quoteClassSelection(h.admin,{householdId:h.family,request});
  assert.equal(result.quote.total_cents,count*2500);assert.equal(result.quote.discount_cents,0);
 }
 await h.db.query('update classes set price_cents=1 where id=$1',[h.ids[0]]);await assert.rejects(h.start(),/price changed/);
 await h.db.query("update classes set price_cents=2500,start_time='2027-01-04T15:30:00Z' where id=$1",[h.ids[0]]);await assert.rejects(h.start(),/available upcoming/);
 assert.equal(h.requests.length,0);
});

test('Spanish series capacity blocks the ninth child before a payment is created',async t=>{
 const h=await theatreFixture(t,'spanish');
 for(const id of h.ids)for(let i=0;i<7;i++)await h.db.query("insert into class_registrations(class_id,person_id,household_id,status) values($1,$2,$3,'scheduled')",[id,crypto.randomUUID(),crypto.randomUUID()]);
 await h.start();
 const family=crypto.randomUUID(),child=crypto.randomUUID();
 await h.db.query('insert into households(id) values($1)',[family]);await h.db.query("insert into people(id,household_id,role) values($1,$2,'child')",[child,family]);
 await assert.rejects(h.flow.startClassCheckout(h.admin,{householdId:family,userId:h.user,request:h.flow.classCheckoutRequest({person_id:child,items:h.ids.map(class_id=>({class_id}))})}),/enough seats/);
 assert.equal(h.requests.filter(row=>row.method==='POST').length,1);
});

test('January Ballet costs $100 for four dates and $90 for a confirmed same-program sibling series',async t=>{
 const h=await theatreFixture(t,'ballet'),first=await h.start();
 assert.equal(first.expected_amount_cents,10000);assert.equal(first.payload.assignments.length,4);
 assert.equal((await h.start()).id,first.id);
 h.pay(first);assert.equal((await h.flow.reconcileClassCheckout(h.admin,first)).status,'completed');
 const second=await h.start(h.sibling);
 assert.equal(second.expected_amount_cents,9000);assert.equal(second.payload.pricing.discount_cents,1000);
 assert.equal(second.payload.pricing.policy,'january-series-sibling-v1');
 const lines=h.requests.filter(row=>row.body?.order).at(-1).body.order.line_items;
 assert(lines.every(row=>row.base_price_money.amount===2250 && /Additional sibling four-class series/.test(row.note)));
 h.pay(second);assert.equal((await h.flow.reconcileClassCheckout(h.admin,second)).status,'completed');
 assert.equal((await h.db.query("select count(*)::int n from class_registrations where status='scheduled'")).rows[0].n,8);
});

test('January Ballet sibling drop-ins stay $25 and never inherit the legacy 20 percent discount',async t=>{
 const h=await theatreFixture(t,'ballet'),first=await h.start();h.pay(first);await h.flow.reconcileClassCheckout(h.admin,first);
 for(const count of [1,3]) {
  const request=h.flow.classCheckoutRequest({person_id:h.sibling,items:h.ids.slice(0,count).map(class_id=>({class_id}))});
  const result=await h.flow.quoteClassSelection(h.admin,{householdId:h.family,request});
  assert.equal(result.quote.total_cents,count*2500);assert.equal(result.quote.discount_cents,0);
 }
});

test('January Ballet unpaid, cancelled and incomplete sibling series cannot unlock $90',async t=>{
 for(const [status,count] of [['preregistered',4],['cancelled',4],['scheduled',3]]) {
  const h=await theatreFixture(t,'ballet');
  for(const id of h.ids.slice(0,count))await h.db.query('insert into class_registrations(class_id,person_id,household_id,status) values($1,$2,$3,$4)',[id,h.sibling,h.family,status]);
  assert.equal((await h.start()).expected_amount_cents,10000);
 }
});

test('Music seats and a mixed four-date basket never qualify as a January Ballet sibling series',async t=>{
 const h=await theatreFixture(t,'ballet');
 const music=h.runtime.load('src/lib/january-music.ts');
 for(const session of music.JANUARY_MUSIC_SESSIONS) {
  await h.db.query("insert into classes(id,title,status,price_cents,capacity,start_time) values($1,$2,'scheduled',3000,8,$3)",[session.id,music.JANUARY_MUSIC_TITLE,session.start_time]);
  await h.db.query("insert into class_registrations(class_id,person_id,household_id,status) values($1,$2,$3,'scheduled')",[session.id,h.sibling,h.family]);
 }
 for(const [ids,amount] of [[h.ids,10000],[[...h.ids.slice(0,2),...music.JANUARY_MUSIC_SESSIONS.slice(0,2).map(row=>row.id)],11000]]) {
  const request=h.flow.classCheckoutRequest({person_id:h.child,items:ids.map(class_id=>({class_id}))});
  const result=await h.flow.quoteClassSelection(h.admin,{householdId:h.family,request});
  assert.equal(result.quote.total_cents,amount);assert.equal(result.quote.discount_cents,0);
 }
});

test('January Ballet release rejects changed prices, other days and other program titles before Square',async t=>{
 const h=await theatreFixture(t,'ballet');
 await h.db.query('update classes set price_cents=1 where id=$1',[h.ids[0]]);
 await assert.rejects(h.start(),/price changed/);
 await h.db.query("update classes set price_cents=2500,start_time='2027-01-07T21:00:00Z' where id=$1",[h.ids[0]]);
 await assert.rejects(h.start(),/available upcoming/);
 await h.db.query("update classes set start_time='2027-01-06T21:00:00Z',title='Spanish' where id=$1",[h.ids[0]]);
 await assert.rejects(h.start(),/available upcoming/);assert.equal(h.requests.length,0);
});

test('January Ballet eighth-seat hold prevents a ninth payment from being created',async t=>{
 const h=await theatreFixture(t,'ballet');
 for(const id of h.ids)for(let i=0;i<7;i++)await h.db.query("insert into class_registrations(class_id,person_id,household_id,status) values($1,$2,$3,'scheduled')",[id,crypto.randomUUID(),crypto.randomUUID()]);
 await h.start();
 const family=crypto.randomUUID(),child=crypto.randomUUID();
 await h.db.query('insert into households(id) values($1)',[family]);await h.db.query("insert into people(id,household_id,role) values($1,$2,'child')",[child,family]);
 await assert.rejects(h.flow.startClassCheckout(h.admin,{householdId:family,userId:h.user,request:h.flow.classCheckoutRequest({person_id:child,items:h.ids.map(class_id=>({class_id}))})}),/enough seats/);
 assert.equal(h.requests.filter(row=>row.method==='POST').length,1);
});

test('January Music four-date payment is $120, then a sibling pays $100 and confirms four own seats',async t=>{
 const h=await theatreFixture(t,'music'),first=await h.start();
 assert.equal(first.expected_amount_cents,12000);assert.equal(first.payload.assignments.length,4);
 assert.equal((await h.start()).id,first.id);
 h.pay(first);assert.equal((await h.flow.reconcileClassCheckout(h.admin,first)).status,'completed');
 const second=await h.start(h.sibling);
 assert.equal(second.expected_amount_cents,10000);assert.equal(second.payload.pricing.discount_cents,2000);
 assert.equal(second.payload.pricing.policy,'january-series-sibling-v1');
 const lines=h.requests.filter(row=>row.body?.order).at(-1).body.order.line_items;
 assert(lines.every(row=>row.base_price_money.amount===2500 && /Additional sibling four-class series/.test(row.note)));
 h.pay(second);assert.equal((await h.flow.reconcileClassCheckout(h.admin,second)).status,'completed');
 const rows=(await h.db.query("select * from class_registrations where status='scheduled'")).rows;
 assert.equal(rows.length,8);assert.equal(rows.filter(row=>row.person_id===h.sibling).length,4);
});

test('Music sibling drop-ins and partial series remain $30 per date',async t=>{
 const h=await theatreFixture(t,'music'),first=await h.start();h.pay(first);await h.flow.reconcileClassCheckout(h.admin,first);
 for(const count of [1,3]) {
  const request=h.flow.classCheckoutRequest({person_id:h.sibling,items:h.ids.slice(0,count).map(class_id=>({class_id}))});
  const result=await h.flow.quoteClassSelection(h.admin,{householdId:h.family,request});
  assert.equal(result.quote.total_cents,count*3000);assert.equal(result.quote.discount_cents,0);
 }
});

test('Music unpaid/cancelled sibling registrations never qualify for a series discount',async t=>{
 for(const status of ['preregistered','cancelled']) {
  const h=await theatreFixture(t,'music');
  for(const id of h.ids)await h.db.query('insert into class_registrations(class_id,person_id,household_id,status) values($1,$2,$3,$4)',[id,h.sibling,h.family,status]);
  assert.equal((await h.start()).expected_amount_cents,12000);
 }
});

test('Theatre sibling registrations do not discount Music or a mixed four-date selection',async t=>{
 const h=await theatreFixture(t,'music');
 const theatre=h.runtime.load('src/lib/january-theatre.ts');
 for(const session of theatre.JANUARY_THEATRE_SESSIONS) {
  await h.db.query("insert into classes(id,title,status,price_cents,capacity,start_time) values($1,$2,'scheduled',3000,8,$3)",[session.id,theatre.JANUARY_THEATRE_TITLE,session.start_time]);
  await h.db.query("insert into class_registrations(class_id,person_id,household_id,status) values($1,$2,$3,'scheduled')",[session.id,h.sibling,h.family]);
 }
 for(const ids of [h.ids,[...h.ids.slice(0,2),...theatre.JANUARY_THEATRE_SESSIONS.slice(0,2).map(row=>row.id)]]) {
  const request=h.flow.classCheckoutRequest({person_id:h.child,items:ids.map(class_id=>({class_id}))});
  const result=await h.flow.quoteClassSelection(h.admin,{householdId:h.family,request});
  assert.equal(result.quote.total_cents,12000);assert.equal(result.quote.discount_cents,0);
 }
});

test('Music exact release dates and prices are enforced without opening other January classes',async t=>{
 const h=await theatreFixture(t,'music');
 await h.db.query('update classes set price_cents=1 where id=$1',[h.ids[0]]);
 await assert.rejects(h.start(),/price changed/);
 await h.db.query("update classes set price_cents=3000,start_time='2027-01-05T14:30:00Z' where id=$1",[h.ids[0]]);
 await assert.rejects(h.start(),/available upcoming/);
 await h.db.query("update classes set start_time='2027-01-04T14:30:00Z',title='Ballet' where id=$1",[h.ids[0]]);
 await assert.rejects(h.start(),/available upcoming/);assert.equal(h.requests.length,0);
});

test('Music capacity holds its eighth seat and rejects a ninth before sending to Square',async t=>{
 const h=await theatreFixture(t,'music');
 for(const id of h.ids)for(let i=0;i<7;i++)await h.db.query("insert into class_registrations(class_id,person_id,household_id,status) values($1,$2,$3,'scheduled')",[id,crypto.randomUUID(),crypto.randomUUID()]);
 await h.start();
 const family=crypto.randomUUID(),child=crypto.randomUUID();
 await h.db.query('insert into households(id) values($1)',[family]);await h.db.query("insert into people(id,household_id,role) values($1,$2,'child')",[child,family]);
 await assert.rejects(h.flow.startClassCheckout(h.admin,{householdId:family,userId:h.user,request:h.flow.classCheckoutRequest({person_id:child,items:h.ids.map(class_id=>({class_id}))})}),/enough seats/);
 assert.equal(h.requests.filter(row=>row.method==='POST').length,1);
});

test('January theatre four-date $120 checkout confirms all dates; additional sibling pays exactly $100',async t=>{
 const h=await theatreFixture(t),first=await h.start();
 assert.equal(first.expected_amount_cents,12000);assert.equal(first.payload.assignments.length,4);
 assert(first.payload.assignments.every(row=>row.person_id===h.child));
 assert.equal((await h.start()).id,first.id);
 h.pay(first);assert.equal((await h.flow.reconcileClassCheckout(h.admin,first)).status,'completed');
 const second=await h.start(h.sibling);
 assert.equal(second.expected_amount_cents,10000);assert.equal(second.payload.pricing.discount_cents,2000);
 assert.equal(second.payload.pricing.policy,'january-theatre-sibling-v1');
 assert(second.payload.line_items.every(row=>row.base_price_money.amount===2500));
 const provider=h.requests.filter(row=>row.body?.order).at(-1).body.order;
 assert(provider.line_items.every(row=>/Additional sibling four-class series/.test(row.note)));
 assert(provider.line_items.every(row=>!/20%/.test(row.note)));
 h.pay(second);assert.equal((await h.flow.reconcileClassCheckout(h.admin,second)).status,'completed');
 assert.equal((await h.db.query("select count(*)::int n from class_registrations where status='scheduled'")).rows[0].n,8);
});

test('January theatre drop-in remains $30 per child even when a sibling has all four dates',async t=>{
 const h=await theatreFixture(t),first=await h.start();h.pay(first);await h.flow.reconcileClassCheckout(h.admin,first);
 const dropin=await h.start(h.sibling,[h.ids[0]]);
 assert.equal(dropin.expected_amount_cents,3000);assert.equal(dropin.payload.assignments.length,1);
});

test('unpaid interest, cancelled bookings, or dates split between siblings do not unlock $100 series',async t=>{
 for(const status of ['preregistered','cancelled']) {
  const h=await theatreFixture(t);
  for(const id of h.ids) await h.db.query('insert into class_registrations(class_id,person_id,household_id,status) values($1,$2,$3,$4)',[id,h.sibling,h.family,status]);
  assert.equal((await h.start()).expected_amount_cents,12000);
 }
 const h=await theatreFixture(t),third=crypto.randomUUID();
 await h.db.query("insert into people(id,household_id,role) values($1,$2,'child')",[third,h.family]);
 for(const [index,id] of h.ids.entries()) await h.db.query("insert into class_registrations(class_id,person_id,household_id,status) values($1,$2,$3,'scheduled')",[id,index%2?h.sibling:third,h.family]);
 assert.equal((await h.start()).expected_amount_cents,12000);
});

test('January theatre prices and exact dates are enforced; other January classes stay closed',async t=>{
 const h=await theatreFixture(t);
 await h.db.query('update classes set price_cents=1 where id=$1',[h.ids[0]]);
 await assert.rejects(h.start(),/price changed/);
 await h.db.query("update classes set price_cents=3000,start_time='2027-01-08T15:00:00Z' where id=$1",[h.ids[0]]);
 await assert.rejects(h.start(),/available upcoming/);
 await h.db.query("update classes set start_time='2027-01-07T15:00:00Z',title='Spanish' where id=$1",[h.ids[0]]);
 await assert.rejects(h.start(),/available upcoming/);
 assert.equal(h.requests.length,0);
});

test('January theatre holds the eighth seat and blocks a ninth before creating any payment',async t=>{
 const h=await theatreFixture(t);
 for(const id of h.ids) for(let i=0;i<7;i++) await h.db.query("insert into class_registrations(class_id,person_id,household_id,status) values($1,$2,$3,'scheduled')",[id,crypto.randomUUID(),crypto.randomUUID()]);
 const eighth=await h.start();assert.equal(eighth.payload.assignments.length,4);
 const family=crypto.randomUUID(),child=crypto.randomUUID();
 await h.db.query('insert into households(id) values($1)',[family]);await h.db.query("insert into people(id,household_id,role) values($1,$2,'child')",[child,family]);
 await assert.rejects(h.flow.startClassCheckout(h.admin,{householdId:family,userId:h.user,request:h.flow.classCheckoutRequest({person_id:child,items:h.ids.map(class_id=>({class_id}))})}),/enough seats/);
 assert.equal(h.requests.filter(row=>row.method==='POST').length,1);
});

test('new families can buy multiple dates once; server pricing and selected child are retained across retries',async t=>{
 const h=await fixture(t),a=await h.start();
 assert.equal(a.expected_amount_cents,5500);assert.equal(a.payload.assignments.length,2);
 assert(a.payload.assignments.every(r=>r.person_id===h.child));
 assert.equal((await h.start()).id,a.id);
 assert.equal(h.requests.filter(r=>r.method==='POST'&&r.path.includes('payment-links')).length,1);
 assert.equal((await h.db.query('select count(*)::int n from class_registrations')).rows[0].n,0);
 const lines=h.requests.find(r=>r.body?.order).body.order.line_items;
 assert(lines.every(l=>/Nov 1[78]/.test(l.note)));
 assert.equal((await h.flow.reconcileClassCheckout(h.admin,a)).status,'open');
});

test('ballet second-child discount is frozen before Square and exact discounted payment confirms the seat', async t => {
 const h=await fixture(t);
 await h.db.query("update classes set title='PreK+ Ballet' where id=$1",[h.sessions[1]]);
 await h.db.query("insert into class_registrations(class_id,person_id,household_id,child_id,status) values($1,$2,$3,$2,'scheduled')",[h.sessions[1],h.sibling,h.family]);
 const attempt=await h.start();
 assert.equal(attempt.expected_amount_cents,5000); assert.equal(attempt.payload.pricing.discount_cents,500);
 const balletLine=h.requests.find(row=>row.body?.order).body.order.line_items.find(row=>row.name==='PreK+ Ballet');
 assert.equal(balletLine.base_price_money.amount,2000);
 assert.match(balletLine.note,/20% sibling discount/);
 assert.equal((await h.start()).id,attempt.id);
 assert.equal(h.requests.filter(row=>row.method==='POST').length,1);
 h.pay(attempt); assert.equal((await h.flow.reconcileClassCheckout(h.admin,attempt)).status,'completed');
 assert.equal((await h.db.query("select count(*)::int n from class_registrations where status='scheduled'")).rows[0].n,3);
});

test('unpaid sibling interest does not qualify for a ballet discount', async t => {
 const h=await fixture(t);
 await h.db.query("update classes set title='PreK+ Ballet' where id=$1",[h.sessions[1]]);
 await h.db.query("insert into class_registrations(class_id,person_id,household_id,child_id,status) values($1,$2,$3,$2,'preregistered')",[h.sessions[1],h.sibling,h.family]);
 assert.equal((await h.start()).expected_amount_cents,5500);
});

test('pay-on-arrival records interest only, is idempotent and preserves paid registrations', async t => {
 const h=await fixture(t);
 const {saveClassArrivalPayment}=loadSquareModules({now:'2026-11-16T12:00:00Z'}).load('src/lib/class-arrival-payment.ts');
 const first=await saveClassArrivalPayment(h.admin,{householdId:h.family,userId:h.user,request:h.request});
 assert.equal(first.seat_confirmed,false); assert.equal(first.registration_ids.length,2);
 const rows=(await h.db.query('select * from class_registrations')).rows;
 assert(rows.every(row=>row.status==='preregistered'&&row.customer_note.includes('Pay at counter')));
 await saveClassArrivalPayment(h.admin,{householdId:h.family,userId:h.user,request:h.request});
 assert.equal((await h.db.query('select count(*)::int n from class_registrations')).rows[0].n,2);
 await h.db.query("update class_registrations set status='scheduled',customer_note='Paid receipt confirmed' where class_id=$1",[h.sessions[0]]);
 await saveClassArrivalPayment(h.admin,{householdId:h.family,userId:h.user,request:h.request});
 const paid=(await h.db.query('select * from class_registrations where class_id=$1',[h.sessions[0]])).rows[0];
 assert.equal(paid.status,'scheduled'); assert.equal(paid.customer_note,'Paid receipt confirmed');
 const foreign={...h.request,person_id:crypto.randomUUID()};
 await assert.rejects(saveClassArrivalPayment(h.admin,{householdId:h.family,userId:h.user,request:foreign}),/child in your family/);
});

test('completed exact-amount Square receipts atomically confirm all dates and preserve preregistration IDs',async t=>{
 const h=await fixture(t),existing=crypto.randomUUID();
 await h.db.query("insert into class_registrations(id,class_id,person_id,household_id,child_id,status) values($1,$2,$3,$4,$3,'preregistered')",[existing,h.sessions[0],h.child,h.family]);
 const a=await h.start();h.pay(a);
 const paid=await h.flow.reconcileClassCheckout(h.admin,a);assert.equal(paid.status,'completed');
 const regs=(await h.db.query('select * from class_registrations')).rows;
 assert.equal(regs.length,2);assert(regs.every(r=>r.person_id===h.child&&r.status==='scheduled'));
 assert(regs.some(r=>r.id===existing));assert.equal(paid.payload.summary.total_price_cents,5500);
 assert.equal((await h.flow.reconcileClassCheckout(h.admin,paid)).status,'completed');
 assert.equal((await h.db.query('select count(*)::int n from square_payment_receipts')).rows[0].n,1);
});

test('forged redirects, short payments, foreign receipts, pending/refunded payments and duplicate tenders cannot confirm seats',async t=>{
 for(const patch of [{status:'PENDING'},{amount_money:{amount:5000,currency:'USD'}},{order_id:'foreign'},{id:'different'},{refunded_money:{amount:1}},{tip_money:{amount:1}},{created_at:'2020-01-01'}]){
  const h=await fixture(t),a=await h.start();h.pay(a,patch);
  await assert.rejects(h.flow.reconcileClassCheckout(h.admin,a));
  assert.equal((await h.db.query('select count(*)::int n from class_registrations')).rows[0].n,0);
 }
 const h=await fixture(t),a=await h.start();h.pay(a);h.orders.get(a.order_id).tenders.push(h.orders.get(a.order_id).tenders[0]);
 await assert.rejects(h.flow.reconcileClassCheckout(h.admin,a),/receipts/);
});

test('unpaid checkout closes at Square before capacity is released, and failed deletion keeps it open',async t=>{
 for(const deleteFails of [false,true]){
  const h=await fixture(t,{deleteFails}),a=await h.start();
  if(deleteFails){await assert.rejects(h.flow.closeClassCheckout(h.admin,a),/not closed/);assert.equal((await h.flow.readClassCheckout(h.admin,h.family)).status,'open');}
  else {assert.equal((await h.flow.closeClassCheckout(h.admin,a)).status,'cancelled');assert.equal(await h.flow.readClassCheckout(h.admin,h.family),null);}
 }
});

test('payment completed before cancellation confirms seats instead of closing its page',async t=>{
 const h=await fixture(t),a=await h.start();h.pay(a);
 assert.equal((await h.flow.closeClassCheckout(h.admin,a)).status,'completed');
 assert.equal(h.requests.some(r=>r.method==='DELETE'),false);
});

test('a selected child already confirmed cannot be silently replaced by a sibling; other-family children are rejected',async t=>{
 const h=await fixture(t);
 await h.db.query("insert into class_registrations(class_id,person_id,household_id,child_id,status) values($1,$2,$3,$2,'scheduled')",[h.sessions[1],h.child,h.family]);
 await assert.rejects(h.start(),/Selected participant/);
 const foreign=crypto.randomUUID();
 await assert.rejects(h.flow.startClassCheckout(h.admin,{householdId:h.family,userId:h.user,request:{...h.request,person_id:foreign}}),/in your family/);
 assert.equal((await h.db.query('select count(*)::int n from square_checkout_attempts')).rows[0].n,0);
});

test('closed, Thanksgiving and post-term dates cannot enter general checkout',async t=>{
 for(const patch of ["status='cancelled'","start_time='2026-11-26T15:00:00Z'","start_time='2026-12-21T15:00:00Z'"]){
  const h=await fixture(t);await h.db.query('update classes set '+patch+' where id=$1',[h.sessions[0]]);
  await assert.rejects(h.start(),/Choose an available|separate five-session/);
  assert.equal(h.requests.length,0);
 }
});

test('atomic checkout holds prevent another family from being charged for the last seat',async t=>{
 const h=await fixture(t);await h.db.exec('update classes set capacity=1');await h.start();
 const other=crypto.randomUUID(),child=crypto.randomUUID();
 await h.db.query("insert into households values($1,'other@example.invalid')",[other]);
 await h.db.query("insert into people(id,household_id,role,first_name) values($1,$2,'child','Other')",[child,other]);
 await assert.rejects(h.flow.startClassCheckout(h.admin,{householdId:other,userId:h.user,request:{...h.request,person_id:child}}),/enough seats/);
 assert.equal(h.requests.filter(r=>r.method==='POST'&&r.path.includes('payment-links')).length,1);
});

test('a verified payment with a changed class is retained for staff review without confirming any partial basket',async t=>{
 const h=await fixture(t),a=await h.start();h.pay(a);await h.db.query("update classes set status='cancelled' where id=$1",[h.sessions[1]]);
 assert.equal((await h.flow.reconcileClassCheckout(h.admin,a)).status,'needs_review');
 assert.equal((await h.db.query('select count(*)::int n from class_registrations')).rows[0].n,0);
 assert.equal((await h.db.query('select count(*)::int n from square_payment_receipts')).rows[0].n,1);
});

test('checkout input rejects invalid IDs, duplicate dates and quantities that could choose a sibling',async t=>{
 const h=await fixture(t);
 for(const body of [{person_id:h.child,items:[]},{person_id:h.child,items:[{class_id:h.sessions[0],quantity:2}]},{person_id:h.child,items:[{class_id:h.sessions[0]},{class_id:h.sessions[0]}]},{person_id:'invalid',items:[{class_id:h.sessions[0]}]}])assert.throws(()=>h.flow.classCheckoutRequest(body));
});

test('server checkout requires authentication, isolates households, and verifies returns instead of trusting browser payment claims',async t=>{
 const h=await fixture(t);
 const {loadModule}=await import('./helpers/class-preregistration-harness.mjs');
 const api=(user=h.user,household=h.family)=>loadModule('src/app/api/classes/checkout/route.ts',{
  '@vercel/functions':{waitUntil(){}},
  '@/lib/supabase/server':{createServerSupabaseClient:async()=>({auth:{getUser:async()=>({data:{user:user?{id:user,email:'fictional@example.invalid'}:null}})}})},
  '@/lib/supabase/admin':{createAdminSupabaseClient:()=>h.admin},
  '@/lib/households':{getLatestHouseholdIdForUser:async()=>household},
  '@/lib/family-profile':{parseGuardianName:()=>({firstName:'Parent',lastName:'Test'}),ensureGuardianProfile:async()=>{}},
  '@/lib/class-arrival-payment':{}, '@/lib/request-origin':{}, '@/lib/class-checkout':{...h.flow,cleanupClassCheckouts:async()=>{}},
 },{console}).POST;
 const post=(handler,body)=>handler(new Request('https://example.test/api/classes/checkout',{method:'POST',body:JSON.stringify(body)}));
 assert.equal((await post(api(null),h.request)).status,401);
 assert.equal((await post(api(),{mode:'finalize',status:'completed',items:h.request.items,person_id:h.child})).status,400);
 const response=await post(api(),h.request),body=await response.json();assert.equal(response.status,200);assert.equal(body.checkout.status,'open');
 const retry=await (await post(api(),{...h.request,items:[...h.request.items].reverse()})).json();assert.equal(retry.checkout.id,body.checkout.id);
 const denied=await post(api(h.user,crypto.randomUUID()),{mode:'finalize',checkout_id:body.checkout.id,status:'completed'});assert.equal(denied.status,404);
 const pending=await (await post(api(),{mode:'finalize',checkout_id:body.checkout.id,status:'completed'})).json();assert.equal(pending.checkout.status,'open');
 assert.equal((await h.db.query('select count(*)::int n from class_registrations')).rows[0].n,0);
});

test('signed class payment webhook routes to persisted checkout and retries verification failures before logging',async t=>{
 const h=await fixture(t),a=await h.start();h.pay(a);let fail=false,called=0;
 const runtime=loadSquareModules({fetch:async()=>Response.json({order:h.orders.get(a.order_id)}),mocks:{
  'next/server':{},'@supabase/supabase-js':{createClient:()=>({...h.admin,from:table=>table==='party_bookings'?{select(){return this;},eq(){return this;},maybeSingle:async()=>({data:null,error:null})}:h.admin.from(table)})},
  '@/lib/square-webhook':{verifySquareWebhook:()=>true},
  '@/lib/soft-opening-payments':{},'@/lib/class-series-payments':{},'@/lib/households':{},'@/lib/founding-square':{},
  '@vercel/functions':{},'@/lib/membership-notifications':{},'@/lib/square-admission-pos':{},
  '@/lib/class-arrival-payment':{}, '@/lib/request-origin':{}, '@/lib/class-checkout':{reconcileClassCheckout:async(...args)=>{called++;if(fail)throw Error('provider unavailable');return h.flow.reconcileClassCheckout(...args);}},
 }});
 const route=runtime.load('src/app/api/webhooks/square/route.ts');
 const req=()=>new Request('https://example.test/api/webhooks/square',{method:'POST',body:JSON.stringify({type:'payment.updated',data:{object:{payment:{status:'COMPLETED',order_id:a.order_id}}}})});
 fail=true;assert.equal((await route.POST(req())).status,503);
 fail=false;assert.equal((await route.POST(req())).status,200);assert.equal(called,2);
 assert.equal((await h.flow.readClassCheckout(h.admin,h.family,a.id)).status,'completed');
});


test('Jamie drop-in charges one $30 date and preserves the $150 full-series class price and other dates',async t=>{
 const h=await fixture(t);
 await h.db.query("update classes set title='Little Hands, Big Canvases',price_cents=15000 where id=$1",[h.sessions[0]]);
 h.request.items=[h.request.items.find(item=>item.class_id===h.sessions[0])];
 const a=await h.start();
 assert.equal(a.expected_amount_cents,3000);assert.equal(a.payload.assignments.length,1);
 assert.equal(a.payload.line_items[0].base_price_money.amount,3000);
 assert.equal((await h.db.query('select price_cents from classes where id=$1',[h.sessions[0]])).rows[0].price_cents,15000);
 assert.equal((await h.start()).id,a.id);
 h.pay(a);const paid=await h.flow.reconcileClassCheckout(h.admin,a);
 assert.equal(paid.status,'completed');
 const rows=(await h.db.query('select * from class_registrations')).rows;
 assert.equal(rows.length,1);assert.equal(rows[0].class_id,h.sessions[0]);assert.equal(rows[0].status,'scheduled');
});


async function counterFixture(t,overrides={}) {
 const h=await fixture(t,overrides);
 await h.db.exec("alter table classes add column end_time timestamptz; update classes set end_time=start_time+interval '45 minutes'");
 const registration=crypto.randomUUID();
 await h.db.query("insert into class_registrations(id,class_id,person_id,household_id,child_id,status,customer_note) values($1,$2,$3,$4,$3,'preregistered','Payment choice: Pay at counter.')",[registration,h.sessions[0],h.child,h.family]);
 const pos=h.runtime.load('src/lib/class-counter-pos.ts');
 const launch=()=>pos.startClassCounterPos(h.admin,{classId:h.sessions[0],registrationId:registration,userId:h.user,role:'staff'});
 const read=async()=>h.flow.readClassCheckout(h.admin,h.family);
 const addReceipt=(attempt,patch={})=>{
  const id='pos-payment-'+attempt.id,orderId='pos-order-'+attempt.id;
  h.orders.set(orderId,{id:orderId,location_id:'test-location',state:'COMPLETED',total_money:{amount:attempt.expected_amount_cents,currency:'USD'},net_amount_due_money:{amount:0,currency:'USD'},tenders:[{payment_id:id}]});
  h.payments.set(id,{id,order_id:orderId,location_id:'test-location',source_type:'CARD',status:'COMPLETED',note:'LW class '+attempt.id,amount_money:{amount:attempt.expected_amount_cents,currency:'USD'},created_at:new Date().toISOString(),updated_at:new Date().toISOString(),...patch});
  return {id,orderId};
 };
 return {...h,pos,launch,read,registration,addReceipt};
}
test('counter class launch freezes price and one child/date, opens the iPad card reader, and never confirms unpaid interest',async t=>{
 const h=await counterFixture(t),launch=await h.launch();
 assert.match(launch.url,/^square-commerce-v1:/);
 const data=JSON.parse(new URL(launch.url).searchParams.get('data'));
 assert.deepEqual(data.amount_money,{amount:3000,currency_code:'USD'});
 assert.deepEqual(data.options.supported_tender_types,['CREDIT_CARD']);
 assert.equal(data.callback_url,'http://localhost:3000/staff/checkin');
 assert.match(data.state,/^class\./);assert.equal(data.notes,'LW class '+launch.id);
 const pending=await h.launch();assert.equal(pending.url,null);assert.equal(pending.id,launch.id);
 assert.equal((await h.db.query('select status from class_registrations where id=$1',[h.registration])).rows[0].status,'preregistered');
 assert.equal(h.requests.filter(row=>row.path.includes('payment-links')).length,0);
 await assert.rejects(h.start(),/Square counter payment|existing checkout/);
 await assert.rejects(h.flow.closeClassCheckout(h.admin,await h.read()),/Reconcile this Square counter/);
});
test('provider-verified class POS receipt preserves registration ID and promotes Paid exactly once',async t=>{
 const h=await counterFixture(t);await h.launch();const attempt=await h.read(),receipt=h.addReceipt(attempt);
 const settled=await h.pos.verifyClassCounterPos(h.admin,attempt,receipt.orderId);
 assert.equal(settled.status,'completed');
 assert.equal((await h.pos.verifyClassCounterPos(h.admin,settled,receipt.orderId)).status,'completed');
 const rows=(await h.db.query('select id,status from class_registrations')).rows;
 assert.deepEqual(rows,[{id:h.registration,status:'scheduled'}]);
 assert.equal((await h.db.query('select count(*)::int n from square_payment_receipts')).rows[0].n,1);
 assert.equal((await h.launch()).status,'paid');
});
test('class POS rejects unrelated, short, refunded, pending, foreign-location and non-card receipts before binding an order',async t=>{
 for(const patch of [{note:'LW admission wrong'},{amount_money:{amount:1,currency:'USD'}},{refunded_money:{amount:1}},{status:'PENDING'},{location_id:'foreign'},{source_type:'CASH'}]){
  const h=await counterFixture(t);await h.launch();const attempt=await h.read(),receipt=h.addReceipt(attempt,patch);
  await assert.rejects(h.pos.verifyClassCounterPos(h.admin,attempt,receipt.orderId));
  assert.equal((await h.read()).order_id,null);
  assert.equal((await h.db.query('select status from class_registrations')).rows[0].status,'preregistered');
 }
});
test('class POS receipt scan settles an interrupted browser and verified tips do not change class tuition',async t=>{
 const h=await counterFixture(t);await h.launch();const attempt=await h.read(),receipt=h.addReceipt(attempt,{tip_money:{amount:500,currency:'USD'}});
 const order=h.orders.get(receipt.orderId);order.total_money.amount+=500;order.total_tip_money={amount:500,currency:'USD'};
 assert.equal((await h.pos.reconcileClassCounterPos(h.admin,attempt)).status,'completed');
 assert.equal((await h.db.query('select amount_cents from square_payment_receipts')).rows[0].amount_cents,3000);
});
test('counter checkout cannot override another online family payment, and reset requires explicit confirmation and a server scan',async t=>{
 const h=await counterFixture(t);await h.start();await assert.rejects(h.launch(),/online class payment/);
 const p=await counterFixture(t);await p.launch();const attempt=await p.read();
 await assert.rejects(p.pos.resetClassCounterPos(p.admin,attempt,p.user,false),/Check Square/);
 const payload={...attempt.payload,counter_pos:{...attempt.payload.counter_pos,launched_at:'2026-11-16T11:58:00Z'}};
 await p.admin.from('square_checkout_attempts').update({payload}).eq('id',attempt.id);
 const old=await p.read();p.addReceipt(old);
 assert.equal((await p.pos.resetClassCounterPos(p.admin,old,p.user,true)).status,'completed');
});


test('a frozen counter mode prevents a simultaneous online link and can resume before the one-time POS launch',async t=>{
 const h=await counterFixture(t);
 const request=h.flow.classCheckoutRequest({person_id:h.child,items:[{class_id:h.sessions[0]}]});
 const prepared=await h.flow.startClassCheckout(h.admin,{householdId:h.family,userId:h.user,request,counterPos:true});
 await h.admin.rpc('freeze_square_checkout_request',{p_id:prepared.id,p_request:{checkout_mode:'counter_pos'}});
 await assert.rejects(h.flow.startClassCheckout(h.admin,{householdId:h.family,userId:h.user,request}),/Square counter payment/);
 assert.equal(h.requests.filter(row=>row.path.includes('payment-links')).length,0);
 assert.match((await h.launch()).url,/^square-commerce-v1:/);
});
test('staff counter API binds the saved registration to its date and never accepts a browser price',async t=>{
 const h=await counterFixture(t);
 const modules=loadSquareModules({now:'2026-11-16T12:00:00Z',mocks:{
  '@/lib/authz':{requireStaffContext:async()=>({ok:true,role:'staff',user:{id:h.user},admin:h.admin})},
  '@/lib/class-checkout':h.flow,'@/lib/class-counter-pos':h.pos,
 }});
 const api=modules.load('src/app/api/admin/classes/[id]/payment/route.ts');
 const post=(classId,body,origin='http://localhost:3000')=>api.POST(new Request('http://localhost:3000/api/admin/classes/'+classId+'/payment',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(body)}),{params:Promise.resolve({id:classId})});
 assert.equal((await post(h.sessions[0],{mode:'start',registration_id:h.registration},'https://elsewhere.test')).status,403);
 assert.equal((await post(h.sessions[1],{mode:'start',registration_id:h.registration})).status,409);
 const result=await(await post(h.sessions[0],{mode:'start',registration_id:h.registration,amount:1,person_id:h.sibling})).json();
 assert.equal(result.ok,true);
 assert.equal(JSON.parse(new URL(result.url).searchParams.get('data')).amount_money.amount,3000);
 assert.equal((await h.read()).payload.request.person_id,h.child);
});
test('public class POS return rejects a forged capability before reading private data',async()=>{
 const route=loadSquareModules({mocks:{'@/lib/supabase/admin':{createAdminSupabaseClient(){throw Error('No database access expected');}}}}).load('src/app/api/square/class-pos-return/route.ts');
 const post=(state,origin='http://localhost:3000')=>route.POST(new Request('http://localhost:3000/api/square/class-pos-return',{method:'POST',headers:{origin},body:JSON.stringify({state,transaction_id:'fake-receipt'})}));
 assert.equal((await post('class.fake')).status,400);
 assert.equal((await post('class.fake','https://elsewhere.test')).status,403);
});

test('a prepared counter mode with no issued launch can be safely closed without a Square charge',async t=>{
 const h=await counterFixture(t),request=h.flow.classCheckoutRequest({person_id:h.child,items:[{class_id:h.sessions[0]}]});
 const prepared=await h.flow.startClassCheckout(h.admin,{householdId:h.family,userId:h.user,request,counterPos:true});
 await h.admin.rpc('freeze_square_checkout_request',{p_id:prepared.id,p_request:{checkout_mode:'counter_pos'}});
 assert.equal((await h.flow.closeClassCheckout(h.admin,await h.read())).status,'cancelled');
 assert.equal(h.requests.length,0);
});


test('class counter launch uses the existing server-side application ID before a legacy public ID',async t=>{
 const h=await counterFixture(t);h.runtime.env.SQUARE_APPLICATION_ID='existing-server-app';
 const launched=await h.launch();assert.equal(JSON.parse(new URL(launched.url).searchParams.get('data')).client_id,'existing-server-app');
 const p=await counterFixture(t);p.runtime.env.SQUARE_APPLICATION_ID='server-only-app';delete p.runtime.env.NEXT_PUBLIC_SQUARE_APPLICATION_ID;
 assert.equal(JSON.parse(new URL((await p.launch()).url).searchParams.get('data')).client_id,'server-only-app');
});
test('interrupted class payment recovery finds the reference saved only on an order line',async t=>{
 const h=await counterFixture(t);await h.launch();const attempt=await h.read(),receipt=h.addReceipt(attempt,{note:undefined});
 h.orders.get(receipt.orderId).line_items=[{note:'LW class '+attempt.id}];
 assert.equal((await h.pos.reconcileClassCounterPos(h.admin,attempt)).status,'completed');
 assert.equal((await h.db.query('select status from class_registrations where id=$1',[h.registration])).rows[0].status,'scheduled');
 assert.equal(h.requests.filter(row=>row.path==='/v2/orders/batch-retrieve').length,1);
});
test('reset settles completed order-line receipts and refuses a pending order-line payment',async t=>{
 for(const status of ['COMPLETED','PENDING']) {
  const h=await counterFixture(t);await h.launch();const initial=await h.read();
  await h.admin.from('square_checkout_attempts').update({payload:{...initial.payload,counter_pos:{...initial.payload.counter_pos,launched_at:'2026-11-16T11:58:00Z'}}}).eq('id',initial.id);
  const attempt=await h.read(),receipt=h.addReceipt(attempt,{note:undefined,status});h.orders.get(receipt.orderId).line_items=[{note:'LW class '+attempt.id}];
  if(status==='COMPLETED')assert.equal((await h.pos.resetClassCounterPos(h.admin,attempt,h.user,true)).status,'completed');
  else{await assert.rejects(h.pos.resetClassCounterPos(h.admin,attempt,h.user,true),/pending/);assert.equal((await h.read()).status,'open');}
 }
});
test('incomplete order discovery blocks a reset rather than releasing a possible paid checkout',async t=>{
 const h=await counterFixture(t,{batchOmitOrders:true});await h.launch();const initial=await h.read();
 await h.admin.from('square_checkout_attempts').update({payload:{...initial.payload,counter_pos:{...initial.payload.counter_pos,launched_at:'2026-11-16T11:58:00Z'}}}).eq('id',initial.id);
 const attempt=await h.read();h.addReceipt(attempt,{note:undefined});
 await assert.rejects(h.pos.resetClassCounterPos(h.admin,attempt,h.user,true),/incomplete/);
 assert.equal((await h.read()).status,'open');
});
