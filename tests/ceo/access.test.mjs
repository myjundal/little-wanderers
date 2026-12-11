import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadSquareModules } from '../helpers/admission-pos-harness.mjs';
import { config, finance } from './fixtures.mjs';
const owner=fs.readFileSync('src/lib/revenue-access.ts','utf8').match(/REVENUE_OWNER_ID = '([^']+)'/)[1];
function app(context,extra={}){let reads=0,writes=0;const admin={from(){reads++;return {select(){return this},order(){return this},limit(){return this},eq(){return this},maybeSingle(){return Promise.resolve({data:null,error:null})},then(resolve){resolve({data:[],error:null})},update(){writes++;return this},upsert(){writes++;return this}}}};const modules=loadSquareModules({now:'2028-01-15T13:00:00Z',env:{CEO_COMMAND_CENTER_ENABLED:'true',...extra.env},mocks:{'@/lib/authz':{getCurrentUserRole:async()=>context},'@/lib/supabase/admin':{createAdminSupabaseClient:()=>admin},'@/lib/ceo/store':{loadConfig:async()=>config()},'@/lib/ceo/jobs':{previewReport:async()=>({cadence:'daily',period:{start:'2027-01-01',end:'2027-01-01'},metrics:[],exceptions:[]}),runKey:()=> 'synthetic'},...extra.mocks}});return {route:modules.load('src/app/api/admin/ceo/route.ts'),reads:()=>reads,writes:()=>writes};}
test('financial APIs deny anonymous, staff, admin, instructor, other owner, household owner and owner kiosk before reading business data',async()=>{
 for(const c of [{user:null,role:null,isKiosk:false},...['staff','admin','instructor','user','owner'].map(role=>({user:{id:'another-user'},role,isKiosk:false})),{user:{id:owner},role:'owner',isKiosk:true}]){const a=app(c);const r=await a.route.GET(new Request('https://example.test/api/admin/ceo'));assert.ok([401,403].includes(r.status));assert.equal(a.reads(),0);assert.match(r.headers.get('cache-control'),/no-store/);}
});
test('verified personal owner receives aggregate private/no-store export without raw identity sources',async()=>{
 const a=app({user:{id:owner},role:'owner',isKiosk:false});const r=await a.route.GET(new Request('https://example.test/api/admin/ceo?cadence=daily&start=2027-01-01&export=json'));assert.equal(r.status,200);assert.match(r.headers.get('content-disposition'),/attachment/);assert.match(r.headers.get('cache-control'),/private, no-store/);assert.equal(r.headers.get('vary'),'Cookie');const body=await r.text();assert.ok(!/household_id|person_id|email|customer|child_name|square_order/.test(body));
});
test('writes require explicit server activation and same-origin requests',async()=>{
 const context={user:{id:owner},role:'owner',isKiosk:false};
 let a=app(context);let r=await a.route.POST(new Request('https://example.test/api/admin/ceo',{method:'POST',headers:{origin:'https://example.test'},body:'{}'}));assert.equal(r.status,403);assert.equal(a.writes(),0);
 a=app(context,{env:{CEO_COMMAND_CENTER_WRITES_ENABLED:'true'}});r=await a.route.POST(new Request('https://example.test/api/admin/ceo',{method:'POST',headers:{origin:'https://attacker.test'},body:'{}'}));assert.equal(r.status,403);assert.equal(a.writes(),0);
});
test('owner cannot activate schedules through the planning input editor',async()=>{
 const a=app({user:{id:owner},role:'owner',isKiosk:false},{env:{CEO_COMMAND_CENTER_WRITES_ENABLED:'true'}});const r=await a.route.POST(new Request('https://example.test/api/admin/ceo',{method:'POST',headers:{origin:'https://example.test'},body:JSON.stringify({action:'config',config:{...config(),schedules_enabled:true}})}));assert.equal(r.status,403);assert.equal(a.writes(),0);
});
test('retired manual financial inputs cannot silently bypass the canonical ledger',async()=>{
 const a=app({user:{id:owner},role:'owner',isKiosk:false},{env:{CEO_COMMAND_CENTER_WRITES_ENABLED:'true'}});const r=await a.route.POST(new Request('https://example.test/api/admin/ceo',{method:'POST',headers:{origin:'https://example.test'},body:JSON.stringify({action:'finance',input:finance()})}));assert.equal(r.status,409);assert.equal(a.writes(),0);
});
test('scheduler requires a dedicated strong bearer token and all activation switches',async()=>{
 const secret='synthetic-32-character-reporting-secret';const {load}=loadSquareModules({env:{CEO_REPORT_CRON_SECRET:secret}});const route=load('src/app/api/internal/ceo/tick/route.ts');let r=await route.POST(new Request('https://example.test/api/internal/ceo/tick',{method:'POST'}));assert.equal(r.status,401);r=await route.POST(new Request('https://example.test/api/internal/ceo/tick',{method:'POST',headers:{authorization:'Bearer '+secret}}));assert.equal(r.status,503);
});
test('GET cron authentication diagnoses missing, weak and mismatched configuration without exposing secrets or invoking jobs',async t=>{
 const warnings=[];t.mock.method(console,'warn',entry=>warnings.push(entry));let invoked=0;
 const strong='synthetic-strong-cron-secret-at-least-32';
 const cases=[{env:{},reason:'not_configured'},{env:{CRON_SECRET:'synthetic-short'},header:'Bearer synthetic-short',reason:'secret_too_short'},{env:{CRON_SECRET:strong},reason:'missing_header'},{env:{CRON_SECRET:strong},header:'Bearer synthetic-wrong-secret',reason:'mismatch'}];
 for(const c of cases){
  const {load}=loadSquareModules({env:{CEO_REPORT_MODE:'staging',CEO_REPORT_STAGING_ENABLED:'true',...c.env},mocks:{'@/lib/supabase/admin':{createAdminSupabaseClient(){invoked++;throw Error('Must not access sources');}},'@/lib/ceo/scheduler':{schedulerTick(){invoked++;}},'@/lib/ceo/staging':{scheduledStagingTest(){invoked++;}}}});
  const response=await load('src/app/api/internal/ceo/tick/route.ts').GET(new Request('https://example.test/api/internal/ceo/tick',{headers:c.header?{authorization:c.header}:{}}));
  assert.equal(response.status,401);assert.equal(await response.text(),'{"ok":false}');assert.equal(warnings.at(-1).reason,c.reason);
 }
 assert.equal(invoked,0);assert.ok(warnings.every(w=>Object.keys(w).sort().join(',')==='event,reason'));assert.ok(!JSON.stringify(warnings).includes(strong));
});
test('failure alerts contain only private dashboard link, no metrics or raw error payloads',()=>{
 const {load}=loadSquareModules();const {failureAlert}=load('src/lib/ceo/alerts.ts');const alert=failureAlert('owner@example.test','https://example.test','synthetic');assert.match(alert.html,/https:\/\/example.test\/staff\/ceo/);assert.ok(!/household|customer|secret|revenue|\$/.test(alert.html));assert.throws(()=>failureAlert('owner@example.test','http://example.test','synthetic'));
});
test('source pagination fails closed at errors, handles exact 500 boundary, and never calls mutation methods',async()=>{
 const {load}=loadSquareModules();const {readAll}=load('src/lib/ceo/data.ts');let calls=0;const admin={from(){return {select(){return this},order(){return this},limit(){return this},gt(){return this},then(resolve){calls++;resolve(calls===1?{data:Array.from({length:500},(_,i)=>({id:String(i).padStart(4,'0')})),error:null}:{data:[],error:null});}}}};assert.equal((await readAll(admin,'synthetic','id')).length,500);assert.equal(calls,2);
 await assert.rejects(readAll({from(){return{select(){return this},order(){return this},limit(){return this},then(resolve){resolve({data:null,error:{}})}}}},'synthetic','id'));
});
