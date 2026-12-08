import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {loadSquareModules,localSquareAdmin,ids} from './helpers/admission-pos-harness.mjs';
import {loadModule} from './helpers/class-preregistration-harness.mjs';
const checkin='50000000-0000-4000-8000-000000000001',sibling='50000000-0000-4000-8000-000000000002',other='50000000-0000-4000-8000-000000000003';
const date=new Date().toISOString();
async function database(t){
 const db=new PGlite();t.after(()=>db.close());await db.exec(fs.readFileSync('tests/fixtures/admission-pos-schema.sql','utf8'));
 await db.exec("alter table people add column role text default 'child',add column birthdate text; alter table checkins add column notes text; alter table checkins alter column square_environment set default 'sandbox';");
 await db.exec(fs.readFileSync('db/migrations/20261029_qr_admission_pos_family.sql','utf8'));
 await db.query('insert into households values($1,$2),($3,$4)',[ids.household,'Test Family',ids.other,'Other Family']);
 await db.query("insert into people(id,household_id,first_name,last_name) values($1,$2,'First','Child'),($3,$2,'Sibling','Child'),($4,$5,'Other','Child')",[ids.person,ids.household,sibling,ids.otherPerson,ids.other]);
 await db.query("insert into checkins(id,person_id,price_cents,payment_status) values($1,$2,1600,'due'),($3,$3,1000,'due'),($4,$5,1600,'due')",[checkin,ids.person,sibling,other,ids.otherPerson]);
 return {db,admin:localSquareAdmin(db)};
}
function modules(fetch,env={},mocks={}){return loadSquareModules({mocks,env:{ADMISSION_POS_PAYMENTS_ENABLED:'true',ADMISSION_PAYMENTS_ENABLED:'false',SQUARE_APPLICATION_ID:'test-app',...env},fetch});}
const prepare=(admin,selection=[checkin,sibling],user=ids.user)=>admin.rpc('prepare_admission_pos',{p_ids:selection,p_user:user,p_environment:'sandbox',p_location:'test-location'});

test('POS family grouping automatically totals the scanned family and excludes paid and covered visitors',()=>{
 const {admissionGroups,squarePosCallback}=modules().load('src/lib/admission-pos-ui.ts');
 const row={person_id:'a',household_id:'family-a',household_name:'Family A',name:'Child',payment_status:'due'};
 const groups=admissionGroups([{...row,id:'one',price_cents:1600},{...row,id:'two',price_cents:1000},{...row,id:'paid',price_cents:1600,payment_status:'paid'},{...row,id:'member',price_cents:0,payment_status:'covered'},{...row,id:'other',price_cents:1600,household_id:'family-b'}]);
 assert.equal(groups.length,2);assert.equal(groups[0].total,2600);assert.equal(groups[0].visits.length,2);
 assert.equal(squarePosCallback('?data=invalid').status,'error');assert.equal(squarePosCallback('?data=null').status,'error');
 assert.equal(squarePosCallback(''),null);assert.equal(squarePosCallback('?data='+encodeURIComponent(JSON.stringify({status:'ok',state:'sale',transaction_id:'order'}))).transaction_id,'order');
});

test('database permits one full family only and prevents duplicate or conflicting payment launches',async t=>{
 const {db,admin}=await database(t);
 assert.match((await prepare(admin,[checkin,other])).error.message,/one visiting family/);
 assert.match((await prepare(admin,[checkin])).error.message,/Family admission changed/);
 assert.match((await prepare(admin,[checkin,checkin])).error.message,/Choose unpaid/);
 const sale=await prepare(admin);assert.equal(sale.error,null);assert.equal(sale.data.amount_cents,2600);
 assert.equal((await prepare(admin)).data.id,sale.data.id);
 assert.match((await prepare(admin,[checkin,sibling],ids.other)).error.message,/already in progress/);
 await db.exec('set role authenticated');await assert.rejects(db.query('select prepare_admission_pos($1,$2,$3,$4)',[[checkin,sibling],ids.user,'sandbox','test-location']),/permission denied/);await db.exec('reset role');
});

test('Square request uses the frozen server family total, existing app callback and independent POS flag',async t=>{
 const {admin}=await database(t);const pos=modules().load('src/lib/square-admission-pos.ts');
 const first=await pos.startAdmissionPos(admin,[checkin,sibling],ids.user);
 const data=JSON.parse(new URL(first.url).searchParams.get('data'));
 assert.equal(data.amount_money.amount,2600);assert.equal(data.callback_url,'http://localhost:3000/staff/checkin');assert.equal(data.options.clear_default_fees,true);assert.deepEqual(Array.from(data.options.supported_tender_types),['CREDIT_CARD','SQUARE_GIFT_CARD']);
 assert.equal((await pos.startAdmissionPos(admin,[checkin,sibling],ids.user)).url,null);
 const closed=modules(undefined,{ADMISSION_POS_PAYMENTS_ENABLED:'false',ADMISSION_PAYMENTS_ENABLED:'true'}).load('src/lib/square-admission-pos.ts');
 await assert.rejects(closed.startAdmissionPos(admin,[checkin,sibling],ids.user),/not available/);
});

test('provider-verified completed card receipt marks both check-ins paid; forged and refunded receipts cannot',async t=>{
 const {db,admin}=await database(t);const calls=[];
 const order={id:'pos-order',location_id:'test-location',state:'COMPLETED',total_money:{amount:2600,currency:'USD'},tenders:[{payment_id:'pos-payment'}]};
 const payment={id:'pos-payment',source_type:'CARD',order_id:order.id,location_id:'test-location',status:'COMPLETED',amount_money:{amount:2600,currency:'USD'},created_at:date,updated_at:date,note:'forged'};
 const pos=modules(async(url,options)=>{calls.push(options.method);return Response.json(new URL(url).pathname.includes('/orders/')?{order}:{payment});}).load('src/lib/square-admission-pos.ts');
 const launch=await pos.startAdmissionPos(admin,[checkin,sibling],ids.user);const sale=(await db.query('select * from admission_pos_sales where id=$1',[launch.id])).rows[0];
 await assert.rejects(pos.verifyAdmissionPos(admin,sale,order.id),/reference/);
 payment.note=`LW admission ${sale.id}`;payment.amount_money.amount=100;await assert.rejects(pos.verifyAdmissionPos(admin,sale,order.id),/paid amount/);payment.amount_money.amount=2600;
 payment.refunded_money={amount:1,currency:'USD'};await assert.rejects(pos.verifyAdmissionPos(admin,sale,order.id),/review/);delete payment.refunded_money;
 payment.location_id='other-location';await assert.rejects(pos.verifyAdmissionPos(admin,sale,order.id),/review/);payment.location_id='test-location';
 payment.status='FAILED';await assert.rejects(pos.verifyAdmissionPos(admin,sale,order.id),/review/);payment.status='COMPLETED';
 assert.equal((await db.query("select count(*)::integer n from checkins where payment_status='paid'")).rows[0].n,0);
 order.total_tip_money={amount:200,currency:'USD'};order.total_money.amount=2800;payment.tip_money={amount:200,currency:'USD'};
 await pos.verifyAdmissionPos(admin,sale,order.id);await pos.verifyAdmissionPos(admin,sale,order.id);
 assert.equal((await db.query("select count(*)::integer n from checkins where payment_status='paid'")).rows[0].n,2);
 assert.equal((await db.query('select count(*)::integer n from square_payment_receipts')).rows[0].n,1);
 assert.ok(calls.every(method=>method==='GET'));
});

test('completed Square receipt can be retried after a database failure without another payment launch',async t=>{
 const {db,admin}=await database(t);const sale=(await prepare(admin)).data;
 const order={id:'retry-order',location_id:'test-location',state:'COMPLETED',total_money:{amount:2600,currency:'USD'},tenders:[{payment_id:'retry-payment'}]};
 const payment={id:'retry-payment',source_type:'CARD',order_id:order.id,location_id:'test-location',status:'COMPLETED',amount_money:{amount:2600,currency:'USD'},note:`LW admission ${sale.id}`,created_at:date,updated_at:date};
 const pos=modules(async url=>Response.json(new URL(url).pathname.includes('/orders/')?{order}:{payment})).load('src/lib/square-admission-pos.ts');
 let fail=true;const flaky={...admin,rpc:async(name,args)=>name==='fulfill_admission_pos'&&fail?{error:{message:'DB unavailable'}}:admin.rpc(name,args)};
 await assert.rejects(pos.verifyAdmissionPos(flaky,sale,order.id),/DB unavailable/);fail=false;await pos.verifyAdmissionPos(flaky,sale,order.id);
 assert.equal((await db.query("select count(*)::integer n from checkins where payment_status='paid'")).rows[0].n,2);
});

test('POS API requires staff and verification looks up the signed-in operator’s stored sale',async()=>{
 let expected;
 const base={'@/lib/service-day-revenue':{validRevenueDate:()=>true},'@/lib/admission-credits':{},'@/lib/admission-prepayments':{},'@/lib/infant-sibling-admission':{},'@/lib/founding-admission-coverage':{},'@/lib/admission-checkout':{getAdmissionCheckouts:async()=>new Map()},'@/lib/square-client':{squareConfig:()=>({environment:'production'}),paymentFlowEnabled:()=>true},'@/lib/square-admission-pos':{startAdmissionPos:()=>{throw Error('must not launch')},verifyAdmissionPos:async()=>({status:'paid'})},'@/lib/party-config':{},'@/lib/open-play-reservations':{isUuid:value=>/^[a-f0-9-]{36}$/.test(value)}};
 const denied=loadModule('src/app/api/admin/admission/pos/route.ts',{...base,'@/lib/authz':{requireStaffContext:async()=>({ok:false,response:Response.json({}, {status:403})})}});
 assert.equal((await denied.POST({json:async()=>({})})).status,403);
 const query={select(){return this},eq(key,value){expected??={};expected[key]=value;return this},async maybeSingle(){return {data:null,error:null}}};
 const api=loadModule('src/app/api/admin/admission/pos/route.ts',{...base,'@/lib/authz':{requireStaffContext:async()=>({ok:true,user:{id:'operator'},admin:{from:()=>query}})}});
 const response=await api.POST({json:async()=>({mode:'verify',state:checkin,transaction_id:'order',created_by_user_id:'forged'})});
 assert.equal(response.status,409);assert.equal(expected.created_by_user_id,'operator');assert.equal(expected.environment,'production');
});

test('staff-reviewed cancellation reconciles Square before releasing a frozen unpaid checkout',async t=>{
 const {db,admin}=await database(t);const sale=(await prepare(admin)).data;
 await db.query("update admission_pos_sales set launched_at=now()-interval '2 minutes' where id=$1",[sale.id]);
 sale.launched_at=new Date(Date.now()-120000).toISOString();
 let payments=[];
 const pos=modules(async()=>Response.json({payments})).load('src/lib/square-admission-pos.ts');
 await assert.rejects(pos.recoverAdmissionPos(admin,sale,ids.user,false),/confirm/);
 await assert.rejects(pos.recoverAdmissionPos(admin,{...sale,launched_at:new Date().toISOString()},ids.user,true),/one minute/);
 payments=[{id:'pending',note:`LW admission ${sale.id}`,status:'APPROVED'}];
 await assert.rejects(pos.recoverAdmissionPos(admin,sale,ids.user,true),/pending payment/);
 assert.equal((await db.query('select status from admission_pos_sales where id=$1',[sale.id])).rows[0].status,'open');
 payments=[];
 assert.equal((await pos.recoverAdmissionPos(admin,sale,ids.user,true)).status,'cancelled');
 const stored=(await db.query('select * from admission_pos_sales where id=$1',[sale.id])).rows[0];
 assert.equal(stored.cancelled_by_user_id,ids.user);assert.ok(stored.cancelled_at);
 const retry=await pos.startAdmissionPos(admin,[checkin,sibling],ids.user);assert.notEqual(retry.id,sale.id);assert.ok(retry.url);
});

test('recovery finds completed Square payment and verifies it without permitting a second sale',async t=>{
 const {db,admin}=await database(t);const sale=(await prepare(admin)).data;sale.launched_at=new Date(Date.now()-120000).toISOString();
 const payment={id:'recovered-payment',source_type:'CARD',order_id:'recovered-order',location_id:'test-location',status:'COMPLETED',amount_money:{amount:2600,currency:'USD'},note:`LW admission ${sale.id}`,created_at:date,updated_at:date};
 const order={id:'recovered-order',location_id:'test-location',state:'COMPLETED',total_money:{amount:2600,currency:'USD'},tenders:[{payment_id:payment.id}]};
 const calls=[];const pos=modules(async(url,o)=>{calls.push(o.method);const u=new URL(url);return Response.json(u.pathname==='/v2/payments'?{payments:[payment]}:u.pathname.includes('/orders/')?{order}:{payment});}).load('src/lib/square-admission-pos.ts');
 assert.equal((await pos.recoverAdmissionPos(admin,sale,ids.user,true)).status,'paid');
 assert.equal((await db.query("select count(*)::integer n from checkins where payment_status='paid'")).rows[0].n,2);
 assert.ok(calls.every(method=>method==='GET'));
});

test('recovery refuses to release when Square history cannot be completely checked',async t=>{
 const {admin}=await database(t);const sale=(await prepare(admin)).data;sale.launched_at=new Date(Date.now()-120000).toISOString();
 const pos=modules(async()=>Response.json({payments:[],cursor:'another-page'})).load('src/lib/square-admission-pos.ts');
 await assert.rejects(pos.recoverAdmissionPos(admin,sale,ids.user,true),/Too many transactions/);
});

test('automatic resume reconciles a completed provider receipt without a callback, cancellation or another charge', async t => {
 const {db,admin}=await database(t);
 const sale=(await prepare(admin)).data;
 await db.query('update admission_pos_sales set launched_at=now() where id=$1',[sale.id]);
 sale.launched_at=date;
 const payment={id:'resume-payment',source_type:'CARD',order_id:'resume-order',location_id:'test-location',status:'COMPLETED',amount_money:{amount:2600,currency:'USD'},note:`LW admission ${sale.id}`,created_at:date,updated_at:date};
 const order={id:'resume-order',location_id:'test-location',state:'COMPLETED',total_money:{amount:2600,currency:'USD'},tenders:[{payment_id:payment.id}]};
 const calls=[];
 const pos=modules(async(url,options)=>{calls.push(options.method);const path=new URL(url).pathname;return Response.json(path==='/v2/payments'?{payments:[payment]}:path.includes('/orders/')?{order}:{payment});}).load('src/lib/square-admission-pos.ts');
 assert.equal((await pos.reconcileAdmissionPos(admin,sale)).status,'paid');
 assert.equal((await db.query("select count(*)::int n from checkins where payment_status='paid'")).rows[0].n,2);
 assert.equal((await db.query('select count(*)::int n from admission_pos_sales')).rows[0].n,1);
 assert.ok(calls.every(method=>method==='GET'));
});

test('automatic resume keeps missing or pending receipts open and never releases a checkout', async t => {
 const {db,admin}=await database(t);const sale=(await prepare(admin)).data;sale.launched_at=date;
 let payments=[];
 const pos=modules(async()=>Response.json({payments})).load('src/lib/square-admission-pos.ts');
 assert.equal((await pos.reconcileAdmissionPos(admin,sale)).status,'pending');
 payments=[{id:'pending',status:'APPROVED',note:`LW admission ${sale.id}`}];
 assert.equal((await pos.reconcileAdmissionPos(admin,sale)).status,'pending');
 assert.equal((await db.query('select status from admission_pos_sales where id=$1',[sale.id])).rows[0].status,'open');
 assert.equal((await db.query("select count(*)::int n from checkins where payment_status='paid'")).rows[0].n,0);
});

test('staff sync is bound to its stored sale and a transaction callback can resolve the provider order', async () => {
 const selected={}, calls=[];
 const sale={id:checkin,status:'open',environment:'production',created_by_user_id:ids.user};
 const query={select(){return this},eq(key,value){selected[key]=value;return this},async maybeSingle(){return {data:sale,error:null}}};
 const api=loadModule('src/app/api/admin/admission/pos/route.ts',{
  '@/lib/service-day-revenue':{validRevenueDate:()=>true},'@/lib/admission-credits':{},'@/lib/admission-prepayments':{}, '@/lib/infant-sibling-admission':{},'@/lib/founding-admission-coverage':{},
  '@/lib/authz':{requireStaffContext:async()=>({ok:true,user:{id:ids.user},admin:{from:()=>query}})},
  '@/lib/square-client':{squareConfig:()=>({environment:'production'})},'@/lib/admission-checkout':{},
  '@/lib/party-config':{},'@/lib/open-play-reservations':{isUuid:value=>/^[a-f0-9-]{36}$/.test(value)},
  '@/lib/square-admission-pos':{verifyAdmissionPos:async()=>{calls.push('direct');throw Error('transaction is not an order')},reconcileAdmissionPos:async()=>{calls.push('provider');return {status:'paid'}}},
 });
 const request=body=>new Request('https://example.test',{method:'POST',body:JSON.stringify(body)});
 const result=await (await api.POST(request({mode:'verify',state:checkin,transaction_id:'native-transaction'}))).json();
 assert.equal(result.status,'paid');assert.deepEqual(calls,['direct','provider']);
 calls.length=0;
 assert.equal((await (await api.POST(request({mode:'sync',state:checkin,created_by_user_id:ids.other}))).json()).status,'paid');
 assert.deepEqual(calls,['provider']);assert.equal(selected.created_by_user_id,ids.user);assert.equal(selected.environment,'production');
});

test('Square freezes $26 for two older children and an infant, including when infant was scanned first',async t=>{
 const {db,admin}=await database(t);
 const third='50000000-0000-4000-8000-000000000004';
 const birthday=new Date();birthday.setUTCMonth(birthday.getUTCMonth()-1);
 await db.query('update people set birthdate=$1 where id=$2',[birthday.toISOString().slice(0,10),sibling]);
 await db.query("update checkins set checked_in_at=now()-interval '1 minute' where id=$1",[sibling]);
 await db.query("insert into people(id,household_id,first_name,role,birthdate) values($1,$2,'Older sibling','child','2023-01-01')",[third,ids.household]);
 await db.query("insert into checkins(id,person_id,price_cents,payment_status) values($1,$1,1000,'due')",[third]);
 const pos=modules().load('src/lib/square-admission-pos.ts');
 // Free infant is hidden from the list of payable visitors. The server adds its
 // original fee row to the atomic full-family freeze before reducing the total.
 const launch=await pos.startAdmissionPos(admin,[checkin,third],ids.user);
 assert.equal(JSON.parse(new URL(launch.url).searchParams.get('data')).amount_money.amount,2600);
 const sale=(await db.query('select * from admission_pos_sales where id=$1',[launch.id])).rows[0];
 assert.equal(sale.amount_cents,2600);assert.equal(sale.checkin_ids.length,3);
 const infant=(await db.query('select * from checkins where id=$1',[sibling])).rows[0];
 assert.equal(infant.price_cents,0);assert.equal(infant.payment_status,'due');assert.match(infant.notes,/original unpaid fee \$10.00/);
 const {projectInfantSiblingAdmission}=modules().load('src/lib/infant-sibling-admission.ts');
 const rows=JSON.parse(JSON.stringify((await db.query('select * from checkins')).rows)),people=(await db.query('select * from people')).rows;
 const shown=projectInfantSiblingAdmission(rows,people,'sandbox');assert.equal(shown.find(r=>r.id===sibling).payment_status,'covered');
 assert.equal((await pos.startAdmissionPos(admin,[checkin,third],ids.user)).url,null);
 const order={id:'discounted-order',location_id:'test-location',state:'COMPLETED',total_money:{amount:2600,currency:'USD'},tenders:[{payment_id:'discounted-payment'}]};
 const payment={id:'discounted-payment',source_type:'CARD',order_id:order.id,location_id:'test-location',status:'COMPLETED',amount_money:{amount:2600,currency:'USD'},note:`LW admission ${sale.id}`,created_at:date,updated_at:date};
 const verify=modules(async url=>Response.json(new URL(url).pathname.includes('/orders/')?{order}:{payment})).load('src/lib/square-admission-pos.ts');
 await verify.verifyAdmissionPos(admin,sale,order.id);
 assert.equal((await db.query("select count(*)::int n from checkins where payment_status='paid' and id=any($1)",[sale.checkin_ids])).rows[0].n,3);
});

test('age discount preserves completed receipts, prepaid children, other environments and frozen checkouts',()=>{
 const {projectInfantSiblingAdmission}=modules().load('src/lib/infant-sibling-admission.ts');
 const older={id:'older',household_id:'family',role:'child',birthdate:'2023-01-01'}, baby={id:'baby',household_id:'family',role:'child',birthdate:'2026-10-11'};
 const visits=[{id:'first',person_id:'older',price_cents:1600,payment_status:'due',checked_in_at:'2026-11-11T15:00:00Z'},
 {id:'infant',person_id:'baby',price_cents:1000,payment_status:'due',checked_in_at:'2026-11-11T15:00:01Z'}];
 assert.equal(projectInfantSiblingAdmission(visits,[older,baby],'production')[1].price_cents,0);
 for(const status of ['paid','prepaid','terminal_paid'])assert.equal(projectInfantSiblingAdmission([visits[0],{...visits[1],payment_status:status}],[older,baby],'production')[1].price_cents,1000);
 assert.equal(projectInfantSiblingAdmission(visits,[older,baby],'sandbox')[1].price_cents,1000);
 assert.equal(projectInfantSiblingAdmission(visits,[older,baby],'production',new Set(['infant']))[1].price_cents,1000);
 assert.equal(projectInfantSiblingAdmission([visits[1]],[older,baby],'production')[0].price_cents,1000);
 assert.equal(projectInfantSiblingAdmission([visits[0],{...visits[1],checked_in_at:'2026-11-12T15:00:01Z'}],[older,baby],'production')[1].price_cents,1000);
});

test('simultaneous operators cannot each launch the same discounted sale',async t=>{
 const {db,admin}=await database(t);
 const birthday=new Date();birthday.setUTCMonth(birthday.getUTCMonth()-1);
 await db.query('update people set birthdate=$1 where id=$2',[birthday.toISOString().slice(0,10),sibling]);
 const pos=modules().load('src/lib/square-admission-pos.ts');
 const results=await Promise.allSettled([pos.startAdmissionPos(admin,[checkin],ids.user),pos.startAdmissionPos(admin,[checkin],ids.user)]);
 const launched=results.filter(r=>r.status==='fulfilled'&&r.value.url);
 assert.equal(launched.length,1);
 assert.equal(JSON.parse(new URL(launched[0].value.url).searchParams.get('data')).amount_money.amount,1600);
 assert.equal((await db.query('select count(*)::int n from admission_pos_sales')).rows[0].n,1);
});

test('shared desk refresh settles exact receipts from every operator using one provider history read',async t=>{
 const {db,admin}=await database(t);
 const first=(await prepare(admin)).data;
 const second=(await prepare(admin,[other],ids.other)).data;
 for(const sale of [first,second]) { await db.query('update admission_pos_sales set launched_at=now() where id=$1',[sale.id]);sale.launched_at=date; }
 const sales=[first,second];const calls=[];
 const payments=sales.map((sale,i)=>({id:`batch-payment-${i}`,source_type:'CARD',order_id:`batch-order-${i}`,location_id:'test-location',status:'COMPLETED',amount_money:{amount:sale.amount_cents,currency:'USD'},created_at:date,updated_at:date,...(i===0?{note:`LW admission ${sale.id}`}:{})}));
 const orders=sales.map((sale,i)=>({id:`batch-order-${i}`,location_id:'test-location',state:'COMPLETED',total_money:{amount:sale.amount_cents,currency:'USD'},tenders:[{payment_id:`batch-payment-${i}`}],line_items:[{note:`LW admission ${sale.id}`}]}));
 const mod=modules(async(url,options)=>{const p=new URL(url).pathname;calls.push({p,method:options.method});return Response.json(p==='/v2/payments'?{payments}:p.includes('/orders/')?{order:orders.find(order=>p.endsWith(order.id))}:{payment:payments.find(payment=>p.endsWith(payment.id))});},{},{
  '@/lib/authz':{requireStaffContext:async()=>({ok:true,admin,user:{id:ids.otherPerson}})},
  '@/lib/admission-checkout':{getAdmissionCheckouts:async()=>new Map()},
 });
 const response=await mod.load('src/app/api/admin/admission/pos/route.ts').GET();
 const shown=await response.json();assert.equal(shown.ok,true);assert.equal(shown.settled_count,2);
 assert.equal(shown.visits.length,3);assert.ok(shown.visits.every(visit=>visit.payment_status==='paid'));
 assert.equal(shown.pending_sales.length,0);
 assert.equal(calls.filter(call=>call.p==='/v2/payments').length,1);
 assert.ok(calls.every(call=>call.method==='GET'));
 assert.equal((await db.query("select count(*)::int n from checkins where payment_status='paid'")).rows[0].n,3);
 assert.equal((await db.query('select count(*)::int n from admission_pos_sales')).rows[0].n,2);
});

test('unmatched equal-value receipts and provider failures never become paid or start another checkout',async t=>{
 const {db,admin}=await database(t);const sale=(await prepare(admin)).data;sale.launched_at=date;
 const {refreshAdmissionPosSales}=modules(async url=>Response.json(new URL(url).pathname==='/v2/payments'?{payments:[{id:'other-payment',order_id:'other-order',status:'COMPLETED',amount_money:{amount:2600,currency:'USD'}}]}:{order:{id:'other-order',line_items:[{note:'Unrelated purchase'}]}})).load('src/lib/square-admission-pos.ts');
 assert.equal((await refreshAdmissionPosSales(admin,[sale])).get(sale.id),'pending');
 const fail=modules(async()=>{throw Error('Provider temporarily unavailable')}).load('src/lib/square-admission-pos.ts');
 assert.equal((await fail.refreshAdmissionPosSales(admin,[sale])).get(sale.id),'review');
 assert.equal((await db.query("select count(*)::int n from checkins where payment_status='paid'")).rows[0].n,0);
 assert.equal((await db.query('select count(*)::int n from admission_pos_sales')).rows[0].n,1);
});

test('a settled online reservation suppresses a stale due check-in and blocks a new POS charge',async t=>{
 const {db,admin}=await database(t);
 await db.query('insert into open_play_reservation_slots(id,starts_at) values($1,now())',[ids.klass]);
 await db.query("insert into open_play_reservations(id,household_id,child_ids,payment_status,payment_environment,status,slot_id) values($1,$2,$3,'paid','sandbox','reserved',$4)",[ids.klass,ids.household,[ids.person,sibling],ids.klass]);
 const mod=modules();const {getAdmissionPrepayments}=mod.load('src/lib/admission-prepayments.ts');
 const visits=JSON.parse(JSON.stringify((await db.query('select * from checkins where person_id=$1 or person_id=$2',[ids.person,sibling])).rows)).map(row=>({...row,household_id:ids.household}));
 const shown=await getAdmissionPrepayments(admin,visits,'sandbox');assert.ok(shown.every(row=>row.payment_status==='prepaid'&&row.price_cents===0));
 await assert.rejects(mod.load('src/lib/square-admission-pos.ts').startAdmissionPos(admin,[checkin,sibling],ids.user),/already prepaid/);
 assert.equal((await db.query('select count(*)::int n from admission_pos_sales')).rows[0].n,0);
});
test('Square POS charges $10 from seven months and preserves a completed receipt',async t=>{
 const {db,admin}=await database(t);await db.query('delete from checkins where id=$1',[sibling]);
 const birthday=new Date();birthday.setUTCMonth(birthday.getUTCMonth()-7);
 await db.query('update people set birthdate=$1 where id=$2',[birthday.toISOString().slice(0,10),ids.person]);
 const m=modules();const launch=await m.load('src/lib/square-admission-pos.ts').startAdmissionPos(admin,[checkin],ids.user);
 assert.equal(JSON.parse(new URL(launch.url).searchParams.get('data')).amount_money.amount,1000);
 assert.equal((await db.query('select price_cents from checkins where id=$1',[checkin])).rows[0].price_cents,1000);
 assert.equal((await db.query('select amount_cents from admission_pos_sales where id=$1',[launch.id])).rows[0].amount_cents,1000);
 const {projectInfantSiblingAdmission}=m.load('src/lib/infant-sibling-admission.ts');
 const visit={id:checkin,person_id:ids.person,price_cents:1600,payment_status:'paid',checked_in_at:new Date().toISOString(),square_environment:'sandbox'};
 assert.equal(projectInfantSiblingAdmission([visit],[{id:ids.person,household_id:ids.household,role:'child',birthdate:birthday.toISOString().slice(0,10)}],'sandbox')[0].price_cents,1600);
});

test('historical admission status is read-only and validates dates before database reads',async()=>{
 let reads=0,reconciliations=0;
 const admin={from(){reads++;const q={select(){return q},gte(){return q},lt(){return q},in(){return q},then(resolve){return resolve({data:[],error:null})}};return q}};
 const api=loadSquareModules({mocks:{
  '@/lib/authz':{requireStaffContext:async()=>({ok:true,user:{id:'operator'},admin})},
  '@/lib/admission-checkout':{getAdmissionCheckouts:async()=>new Map()},
  '@/lib/admission-prepayments':{getAdmissionPrepayments:async(_admin,rows)=>rows},
  '@/lib/infant-sibling-admission':{projectInfantSiblingAdmission:rows=>rows},
  '@/lib/square-admission-pos':{refreshAdmissionPosSales(){reconciliations++;throw Error('History must not reconcile payments')}},
 }}).load('src/app/api/admin/admission/pos/route.ts');
 assert.equal((await api.GET(new Request('https://example.test?date=2026-02-30'))).status,400);assert.equal(reads,0);
 const response=await api.GET(new Request('https://example.test?date=2026-11-01'));const result=await response.json();
 assert.equal(result.date,'2026-11-01');assert.equal(result.enabled,false);assert.equal(reconciliations,0);assert.equal(result.pending_sales.length,0);assert.equal(response.status,200);
});


test('an unfinished same-day online checkout permits attendance but blocks a second POS sale before preparation', async t => {
 const {db,admin}=await database(t);
 const slot=crypto.randomUUID(), booking=crypto.randomUUID();
 await db.query('insert into open_play_reservation_slots values($1,$2)',[slot,new Date().toISOString()]);
 await db.query("insert into open_play_reservations(id,household_id,slot_id,child_ids,status,payment_choice,payment_status,payment_environment,square_order_id,amount_cents,created_at) values($1,$2,$3,$4,'reserved','now','due','sandbox','unfinished-order',2600,now())",[booking,ids.household,slot,[ids.person,sibling]]);
 const m=modules(async()=>Response.json({order:{id:'unfinished-order',reference_id:`op_${booking}`,location_id:'test-location',state:'DRAFT'}}));
 await m.load('src/lib/soft-opening-payments.ts').reconcileOpenPlayPayments(admin,ids.household,{allowPending:true});
 await assert.rejects(m.load('src/lib/square-admission-pos.ts').startAdmissionPos(admin,[checkin,sibling],ids.user),/pending/);
 assert.equal((await db.query('select count(*)::int n from admission_pos_sales')).rows[0].n,0);
 await db.query("update open_play_reservation_slots set starts_at=starts_at-interval '1 day' where id=$1",[slot]);
 const launch=await m.load('src/lib/square-admission-pos.ts').startAdmissionPos(admin,[checkin,sibling],ids.user);
 assert.ok(launch.url); // An old abandoned checkout cannot block today's arrival.
});

function cashProvider({losePaymentResponse=false}={}) {
 const orders=new Map(),payments=new Map(),calls=[];let lose=losePaymentResponse;
 return {orders,payments,calls,fetch:async(url,options)=>{
  const path=new URL(url).pathname;const body=options.body?JSON.parse(options.body):null;calls.push({path,body,method:options.method});
  if(path==='/v2/orders'&&body){
   if(!orders.has(body.idempotency_key))orders.set(body.idempotency_key,{...body.order,id:'cash-order',state:'OPEN',total_money:body.order.line_items[0].base_price_money,tenders:[]});
   return Response.json({order:orders.get(body.idempotency_key)});
  }
  if(path==='/v2/payments'&&body){
   assert.equal(body.source_id,'CASH');assert.deepEqual(body.cash_details.buyer_supplied_money,body.amount_money);
   if(!payments.has(body.idempotency_key))payments.set(body.idempotency_key,{id:'cash-payment',source_type:'CASH',status:'COMPLETED',location_id:body.location_id,order_id:body.order_id,amount_money:body.amount_money,note:body.note,created_at:date,updated_at:date});
   const order=[...orders.values()][0];order.state='COMPLETED';order.tenders=[{payment_id:'cash-payment'}];
   if(lose){lose=false;throw Error('Connection lost after cash receipt was saved');}
   return Response.json({payment:payments.get(body.idempotency_key)});
  }
  if(path==='/v2/payments')return Response.json({payments:[...payments.values()]});
  if(path.startsWith('/v2/orders/'))return Response.json({order:[...orders.values()][0]});
  if(path.startsWith('/v2/payments/'))return Response.json({payment:[...payments.values()][0]});
  throw Error('Unexpected provider call '+path);
 }};
}
async function cashDatabase(t){const result=await database(t);await result.db.exec('alter table membership_events add column created_by_user_id uuid,add column created_by_role text');return result;}

test('cash receipt uses the frozen family amount, audited operator and normal paid fulfillment',async t=>{
 const {db,admin}=await cashDatabase(t),provider=cashProvider();
 const m=modules(provider.fetch);const pos=m.load('src/lib/square-admission-pos.ts');
 const result=await pos.startAdmissionPos(admin,[checkin,sibling],ids.user,'CASH','owner');
 assert.equal(result.status,'paid');assert.equal(result.payment_method,'cash');
 assert.equal(provider.orders.size,1);assert.equal(provider.payments.size,1);
 assert.equal([...provider.payments.values()][0].amount_money.amount,2600);
 const saved=(await db.query('select payment_status,square_order_id from checkins where id=any($1)',[[checkin,sibling]])).rows;
 assert.ok(saved.every(row=>row.payment_status==='paid'&&row.square_order_id==='cash-order'));
 const audit=(await db.query("select * from membership_events where action='admission_cash_payment'")).rows[0];
 assert.equal(audit.created_by_user_id,ids.user);assert.equal(audit.created_by_role,'owner');
 assert.equal(JSON.parse(audit.notes).amount_cents,2600);
 assert.equal(m.load('src/lib/admission-payment-status.ts').admissionPaymentLabel({payment_status:'paid',price_cents:1600,payment_method:'cash'}),'Paid by cash');
 const api=modules(provider.fetch,{}, {'@/lib/authz':{requireStaffContext:async()=>({ok:true,admin,user:{id:ids.user},role:'owner'})},'@/lib/admission-checkout':{getAdmissionCheckouts:async()=>new Map()}}).load('src/app/api/admin/admission/pos/route.ts');
 const shown=await (await api.GET()).json();
 assert.equal(shown.ok,true);assert.equal(shown.visits.filter(v=>v.payment_method==='cash').length,2);
});

test('cash retry after an uncertain provider response reuses one receipt and blocks a card launch or cancellation',async t=>{
 const {db,admin}=await cashDatabase(t),provider=cashProvider({losePaymentResponse:true});
 const pos=modules(provider.fetch).load('src/lib/square-admission-pos.ts');
 await assert.rejects(pos.startAdmissionPos(admin,[checkin,sibling],ids.user,'CASH','staff'),/Connection lost/);
 const sale=(await db.query('select * from admission_pos_sales')).rows[0];
 assert.equal(sale.order_id,`cash:${sale.id}`);
 assert.equal((await pos.startAdmissionPos(admin,[checkin,sibling],ids.user)).url,null);
 await assert.rejects(pos.recoverAdmissionPos(admin,sale,ids.user,true),/Retry cash recording/);
 await assert.rejects(pos.startAdmissionPos(admin,[checkin,sibling],ids.other,'CASH'),/already in progress/);
 assert.equal((await pos.startAdmissionPos(admin,[checkin,sibling],ids.user,'CASH')).status,'paid');
 assert.equal(provider.payments.size,1);assert.equal(provider.orders.size,1);
 assert.equal((await db.query("select count(*)::int n from checkins where payment_status='paid'")).rows[0].n,2);
});

test('shared refresh completes an interrupted cash recording with its cash audit',async t=>{
 const {db,admin}=await cashDatabase(t),provider=cashProvider({losePaymentResponse:true});
 const pos=modules(provider.fetch).load('src/lib/square-admission-pos.ts');
 await assert.rejects(pos.startAdmissionPos(admin,[checkin,sibling],ids.user,'CASH','owner'),/Connection lost/);
 const sale=(await db.query('select * from admission_pos_sales')).rows[0];
 assert.equal((await pos.refreshAdmissionPosSales(admin,[sale])).get(sale.id),'paid');
 assert.equal((await db.query('select created_by_role from membership_events')).rows[0].created_by_role,'owner');
 assert.equal(provider.payments.size,1);
});

test('cash mode refuses an existing card checkout and requires explicit cash confirmation at the staff API',async t=>{
 const {admin}=await cashDatabase(t),provider=cashProvider();
 const pos=modules(provider.fetch).load('src/lib/square-admission-pos.ts');
 await pos.startAdmissionPos(admin,[checkin,sibling],ids.user);
 await assert.rejects(pos.startAdmissionPos(admin,[checkin,sibling],ids.user,'CASH'),/card checkout is already open/);
 assert.equal(provider.payments.size,0);
 const api=modules(provider.fetch,{}, {'@/lib/authz':{requireStaffContext:async()=>({ok:true,admin,user:{id:ids.user},role:'staff'})}}).load('src/app/api/admin/admission/pos/route.ts');
 const response=await api.POST({json:async()=>({mode:'cash',checkin_ids:[checkin,sibling]})});
 assert.equal(response.status,409);assert.match((await response.json()).error,/Confirm/);
});

async function giftCardCheckout(t,{split=false,tip=0}={}){
 const {db,admin}=await database(t),sale=(await prepare(admin)).data,calls=[];
 sale.launched_at=new Date(Date.now()-120000).toISOString();
 const base={source_type:'CARD',order_id:'gift-order',location_id:'test-location',status:'COMPLETED',created_at:date,updated_at:date,note:`LW admission ${sale.id}`};
 const payments=[{...base,id:'gift-payment',amount_money:{amount:split?1000:2600,currency:'USD'},card_details:{status:'CAPTURED',card:{card_brand:'SQUARE_GIFT_CARD'}}}];
 if(split)payments.push({...base,id:'bank-payment',amount_money:{amount:1600,currency:'USD'},card_details:{status:'CAPTURED',card:{card_brand:'VISA'}}});
 if(tip)payments.at(-1).tip_money={amount:tip,currency:'USD'};
 const order={id:'gift-order',location_id:'test-location',state:'COMPLETED',total_money:{amount:2600+tip,currency:'USD'},...(tip?{total_tip_money:{amount:tip,currency:'USD'}}:{}),tenders:payments.map(payment=>({payment_id:payment.id}))};
 const pos=modules(async(url,options)=>{
  calls.push(options.method);
  const path=new URL(url).pathname;
  if(path==='/v2/payments')return Response.json({payments});
  if(path.includes('/orders/'))return Response.json({order});
  return Response.json({payment:payments.find(payment=>path.endsWith('/'+payment.id))});
 }).load('src/lib/square-admission-pos.ts');
 return {db,admin,sale,payments,order,pos,calls};
}

test('full gift card payment settles the family once through resume and repeated callback verification',async t=>{
 const h=await giftCardCheckout(t);
 assert.equal((await h.pos.reconcileAdmissionPos(h.admin,h.sale)).status,'paid');
 const stored=(await h.db.query('select * from admission_pos_sales where id=$1',[h.sale.id])).rows[0];
 assert.equal((await h.pos.verifyAdmissionPos(h.admin,stored,h.order.id)).status,'paid');
 assert.equal((await h.db.query("select count(*)::int n from checkins where payment_status='paid'")).rows[0].n,2);
 assert.equal((await h.db.query('select count(*)::int n from square_payment_receipts')).rows[0].n,1);
 assert.ok(h.calls.every(method=>method==='GET'));
});

test('gift card plus bank card with tip settles only the full admission amount through recovery',async t=>{
 const h=await giftCardCheckout(t,{split:true,tip:200});
 // POS can put the common reference on the order instead of each tender.
 h.order.line_items=[{note:`LW admission ${h.sale.id}`}];
 for(const payment of h.payments)delete payment.note;
 assert.equal((await h.pos.recoverAdmissionPos(h.admin,h.sale,ids.user,true)).status,'paid');
 assert.equal((await h.db.query("select count(*)::int n from checkins where payment_status='paid'")).rows[0].n,2);
 const saved=(await h.db.query('select count(*)::int n,sum(amount_cents)::int amount from square_payment_receipts')).rows[0];
 assert.deepEqual(saved,{n:2,amount:2600});
 assert.ok(h.calls.every(method=>method==='GET'));
});

test('unfinished gift card split cannot mark paid or release the checkout, and can finish without another launch',async t=>{
 const h=await giftCardCheckout(t,{split:true});
 h.order.state='OPEN';h.payments[1].status='APPROVED';
 assert.equal((await h.pos.reconcileAdmissionPos(h.admin,h.sale)).status,'pending');
 await assert.rejects(h.pos.verifyAdmissionPos(h.admin,h.sale,h.order.id),/review/);
 await assert.rejects(h.pos.recoverAdmissionPos(h.admin,h.sale,ids.user,true),/pending payment/);
 const bank=h.payments.pop();h.order.tenders.pop();
 await assert.rejects(h.pos.verifyAdmissionPos(h.admin,h.sale,h.order.id),/paid amount/);
 await assert.rejects(h.pos.recoverAdmissionPos(h.admin,h.sale,ids.user,true),/paid amount/);
 assert.equal((await h.db.query('select count(*)::int n from square_payment_receipts')).rows[0].n,0);
 assert.equal((await h.db.query('select status from admission_pos_sales where id=$1',[h.sale.id])).rows[0].status,'open');
 bank.status='COMPLETED';h.payments.push(bank);h.order.tenders.push({payment_id:bank.id});h.order.state='COMPLETED';
 assert.equal((await h.pos.reconcileAdmissionPos(h.admin,h.sale)).status,'paid');
 assert.equal((await h.db.query('select count(*)::int n from admission_pos_sales')).rows[0].n,1);
});

test('duplicate payment references cannot count one gift card payment twice',async t=>{
 const h=await giftCardCheckout(t);
 h.payments[0].amount_money.amount=1300;
 h.order.tenders.push({payment_id:h.payments[0].id});
 await assert.rejects(h.pos.verifyAdmissionPos(h.admin,h.sale,h.order.id),/references/);
 assert.equal((await h.db.query('select count(*)::int n from square_payment_receipts')).rows[0].n,0);
 assert.equal((await h.db.query("select count(*)::int n from checkins where payment_status='paid'")).rows[0].n,0);
});

test('gift card splits reject invalid tenders before persisting any receipts',async t=>{
 const h=await giftCardCheckout(t,{split:true});
 const invalid=[
  {status:'FAILED'},{status:'CANCELED'},{status:'APPROVED'},
  {refunded_money:{amount:1,currency:'USD'}},{location_id:'other-location'},
  {order_id:'other-order'},{source_type:'CASH'},{source_type:'EXTERNAL'},
  {amount_money:{amount:1600,currency:'EUR'}},{amount_money:{amount:0,currency:'USD'}},
  {amount_money:{amount:-100,currency:'USD'}},{amount_money:{amount:1600.5,currency:'USD'}},
  {note:'unrelated sale'},{tip_money:{amount:100,currency:'USD'}},
 ];
 const original=structuredClone(h.payments[1]);
 for(const overrides of invalid){
  h.payments[1]={...original,...overrides};
  await assert.rejects(h.pos.verifyAdmissionPos(h.admin,h.sale,h.order.id),/review|reference|operator/);
  assert.equal((await h.db.query('select count(*)::int n from square_payment_receipts')).rows[0].n,0);
 }
 assert.equal((await h.db.query("select count(*)::int n from checkins where payment_status='paid'")).rows[0].n,0);
});
