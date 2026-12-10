import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {loadSquareModules} from '../../helpers/admission-pos-harness.mjs';
import {sampleDataset} from './fixtures.mjs';
const owner=fs.readFileSync('src/lib/revenue-access.ts','utf8').match(/REVENUE_OWNER_ID = '([^']+)'/)[1];
function app(context,env={}){let reads=0,writes=0;const {load}=loadSquareModules({now:'2099-05-01T13:00:00Z',env:{CEO_COMMAND_CENTER_ENABLED:'true',...env},mocks:{'@/lib/authz':{getCurrentUserRole:async()=>context},'@/lib/supabase/admin':{createAdminSupabaseClient:()=>({})},'@/lib/ceo/finance/store':{loadFinanceRevision:async()=>{reads++;return{dataset:sampleDataset(),revision:1,content_hash:'a'.repeat(64)}},saveFinanceRevision:async()=>{writes++;return{revision:2}}}}});return{route:load('src/app/api/admin/ceo/finance/route.ts'),reads:()=>reads,writes:()=>writes};}
const context={user:{id:owner},role:'owner',isKiosk:false},url='https://example.test/api/admin/ceo/finance';
test('new financial endpoint denies unauthorized identities and disabled feature before reads',async()=>{
 for(const c of [{user:null,role:null,isKiosk:false},...['staff','admin','instructor','user','owner'].map(role=>({user:{id:'another'},role,isKiosk:false})),{...context,isKiosk:true}]){const a=app(c),r=await a.route.GET(new Request(url));assert.ok([401,403].includes(r.status));assert.equal(a.reads(),0);assert.match(r.headers.get('cache-control'),/no-store/);}
 const a=app(context,{CEO_COMMAND_CENTER_ENABLED:'false'});assert.equal((await a.route.GET(new Request(url))).status,503);assert.equal(a.reads(),0);
});
test('owner financial export has privacy headers and invalid/current periods do not query data',async()=>{
 const a=app(context);for(const query of ['?start=2099-04-01','?start=2099-04-01&end=2099-05-01','?format=xml','?unexpected=1'])assert.equal((await a.route.GET(new Request(url+query))).status,400);
 assert.equal(a.reads(),0);const r=await a.route.GET(new Request(url+'?format=json'));assert.equal(r.status,200);assert.match(r.headers.get('cache-control'),/private, no-store/);assert.equal(r.headers.get('vary'),'Cookie');const body=await r.json();assert.equal(body.metrics.find(m=>m.metric_id==='EARNED_REVENUE').value,11000);assert.ok(!JSON.stringify(body).includes('source_refs'));
});
test('financial imports require write flag, same origin, strict format and bounded body',async()=>{
 const req=(body,origin='https://example.test')=>new Request(url,{method:'POST',headers:{origin},body});let a=app(context);assert.equal((await a.route.POST(req('{}'))).status,403);assert.equal(a.writes(),0);
 a=app(context,{CEO_COMMAND_CENTER_WRITES_ENABLED:'true'});assert.equal((await a.route.POST(req('{}','https://attacker.test'))).status,403);assert.equal((await a.route.POST(req('x'.repeat(2000001)))).status,413);assert.equal((await a.route.POST(req('{}'))).status,400);assert.equal(a.writes(),0);assert.equal((await a.route.POST(req(JSON.stringify({parent_hash:null,dataset:sampleDataset()})))).status,200);assert.equal(a.writes(),1);
});
test('Square evidence uses GET only, follows short-page cursors and excludes private provider properties',async()=>{
 const calls=[];const {load}=loadSquareModules({mocks:{'@/lib/square-client':{squareConfig:()=>({environment:'production',locationId:'synthetic-location'}),squareRequest:async(path,options)=>{calls.push({path,options});if(path.startsWith('/v2/payouts?'))return path.includes('cursor=next')?{payouts:[]}:{payouts:[{id:'p',location_id:'synthetic-location',status:'PAID',customer_name:'NEVER_EXPORT',amount_money:{amount:9700,currency:'USD'}}],cursor:'next'};return path.includes('cursor=more')?{payout_entries:[]}:{payout_entries:[{id:'e',type:'CHARGE',gross_amount_money:{amount:10000,currency:'USD'},customer_email:'NEVER_EXPORT'}],cursor:'more'};}}}});
 const r=await load('src/lib/ceo/finance/square-read.ts').readSquarePayouts({start:'2099-04-01',end:'2099-04-30'});assert.equal(calls.length,4);assert.ok(calls.every(c=>!c.options));assert.equal(r.window_basis,'payout_created_at');assert.equal(r.verified,false);assert.ok(!JSON.stringify(r).includes('NEVER_EXPORT'));
});
test('Square evidence fails closed on sandbox, repeating cursors and duplicate entries',async()=>{
 const read=(config,reply)=>loadSquareModules({mocks:{'@/lib/square-client':{squareConfig:()=>config,squareRequest:reply}}}).load('src/lib/ceo/finance/square-read.ts').readSquarePayouts({start:'2099-04-01',end:'2099-04-30'});
 await assert.rejects(read({environment:'sandbox'},async()=>({})),/production read/);await assert.rejects(read({environment:'production',locationId:'x'},async()=>({payouts:[],cursor:'repeat'})),/pagination/);
 await assert.rejects(read({environment:'production',locationId:'x'},async(path)=>path.startsWith('/v2/payouts?')?{payouts:[{id:'p',location_id:'x',status:'PAID'}]}:{payout_entries:[{id:'e',type:'CHARGE'},{id:'e',type:'CHARGE'}]}),/Duplicate/);
});
