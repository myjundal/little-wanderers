import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {loadSquareModules} from './helpers/admission-pos-harness.mjs';
import {loadModule} from './helpers/class-preregistration-harness.mjs';
const redirects=loadModule('src/lib/auth-redirect.ts');
const token='a'.repeat(64),origin='https://www.thelittlewanderers.com';
function harness({expired=false}={}) {
 let verifications=0,clients=0;
 const api=loadSquareModules({mocks:{
  '@/lib/complete-account-link':{completeAccountLink:async()=>null},
  '@/lib/waitlist-claim':{getPostAuthRedirectForUser:async(_user,next)=>next},
  '@supabase/ssr':{createServerClient:(_url,_key,options)=>{clients++;return {auth:{verifyOtp:async input=>{verifications++;assert.equal(input.token_hash,token);if(!expired)options.cookies.set('test-session','verified',{httpOnly:true});return {error:expired?{message:'Token has expired or is invalid'}:null}},getUser:async()=>({data:{user:expired?null:{id:'verified-user'}}})}}}},
 }}).load('src/app/auth/callback/route.ts');
 const request=(suffix='',{method='GET',requestOrigin=origin,body}={})=>Object.assign(new Request(origin+'/auth/callback'+suffix,{method,headers:method==='POST'?{origin:requestOrigin,'content-type':'application/x-www-form-urlencoded'}:undefined,...(body!==undefined?{body}: {})}),{cookies:{get(){}}});
 const post=(extra={},requestOrigin=origin)=>api.POST(request('',{method:'POST',requestOrigin,body:new URLSearchParams({token_hash:token,type:'email',next:'/landing/open-play?slot=arrival',...extra}).toString()}));
 return {api,request,post,get verifications(){return verifications},get clients(){return clients}};
}
test('email-preview GETs never consume a sign-in token or create a session',async()=>{
 const h=harness();for(let i=0;i<3;i++){const r=await h.api.GET(h.request('?token_hash='+token+'&type=email&next=%2Flanding'));assert.equal(new URL(r.headers.get('location')).pathname,'/auth/link');assert.match(r.headers.get('cache-control'),/no-store/)}assert.equal(h.verifications,0);assert.equal(h.clients,0);
 const r=await h.post();assert.equal(r.status,303);assert.equal(h.verifications,1);assert.match(r.headers.get('set-cookie'),/test-session=verified/);assert.equal(r.headers.get('location'),origin+'/landing/open-play?slot=arrival');assert.equal(r.headers.get('referrer-policy'),'no-referrer');
});
test('cross-site and malformed sign-in submissions never reach token verification',async()=>{
 const h=harness();for(const requestOrigin of ['https://evil.test','null',''])assert.equal((await h.post({},requestOrigin)).status,403);for(const extra of [{token_hash:''},{type:'invalid'},{token_hash:'x'.repeat(9000)}])assert.equal((await h.post(extra)).status,400);assert.equal(h.clients,0);
});
test('expired tokens remain rejected and preserve the booking or membership return path',async()=>{
 const h=harness({expired:true});const r=await h.post({mode:'continue',next:'/general-founding'});assert.equal(r.status,303);const u=new URL(r.headers.get('location'));assert.equal(u.pathname,'/login');assert.equal(u.searchParams.get('next'),'/general-founding');assert.equal(u.searchParams.get('mode'),'continue');assert.match(u.searchParams.get('error'),/expired/);assert(!r.headers.has('set-cookie'));
});
test('encoded email return URLs retain local destinations without allowing external redirects',()=>{
 for(const [target,next,mode] of [['https://thelittlewanderers.com/auth/link?mode=continue&next=%2Fgeneral-founding','/general-founding','continue'],[origin+'/auth/link?next=%2Flanding%2Fopen-play%3Fslot%3Dabc','/landing/open-play?slot=abc',null],['https://evil.test/auth/link?next=%2Fstaff','/landing',null],['javascript:alert(1)','/landing',null]]){const result=redirects.authEmailContext(new URLSearchParams({redirect_to:target}),origin);assert.equal(result.next,next);assert.equal(result.mode,mode)}
 assert.equal(redirects.authEmailContext(new URLSearchParams({next:'//evil.test',redirect_to:origin+'/landing'}),origin).next,'/landing');
});
test('the email landing page requires a human form submission and does not initialize automatic verification',()=>{
 let clients=0;const react={...React,useState:initial=>[initial,()=>{}],useEffect:fn=>fn()};
 const Page=loadModule('src/app/auth/link/page.tsx',{
  react,'next/navigation':{useSearchParams:()=>new URLSearchParams({token_hash:token,type:'signup',redirect_to:origin+'/auth/link?mode=new&next=%2Flanding%2Fopen-play'})},
  '@/lib/auth-redirect':redirects,'@/lib/browser-session':{persistBrowserSession:async()=>{}},'@/lib/supabase/browser':{createBrowserSupabaseClient:()=>{clients++;throw Error('Must not initialize on token preview')}},
 },{React,window:{location:{origin}}}).default;
 const html=renderToStaticMarkup(React.createElement(Page));assert.match(html,/<form action="\/auth\/callback" method="post"/);assert.match(html,/name="next" value="\/landing\/open-play"/);assert.match(html,/type="submit"/);assert.equal(clients,0);assert.doesNotMatch(html,/href="[^\"]*auth\/callback/);
});
test('signup and repeat-login templates send the token to the application confirmation page',()=>{
 for(const name of ['confirmation','magic_link']){const html=fs.readFileSync(`supabase/templates/${name}.html`,'utf8');assert.match(html,/\.SiteURL }}\/auth\/link\?token_hash=/);assert.match(html,/\.TokenHash/);assert.match(html,/\.RedirectTo \| urlquery/);assert.doesNotMatch(html,/ConfirmationURL|auth\/v1\/verify/)}
});
test('the confirmation document preserves the native form POST origin without sharing token URLs',()=>{
 const layout=loadModule('src/app/auth/link/layout.tsx', {react:React});
 assert.equal(layout.metadata.referrer,'strict-origin');
 assert.deepEqual({...layout.metadata.robots},{index:false,follow:false});
});
