import {test} from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {loadModule} from './helpers/class-preregistration-harness.mjs';

const NOW=Date.parse('2026-12-06T17:00:00Z');
class FixedDate extends Date {constructor(...args){super(...(args.length?args:[NOW]));}static now(){return NOW;}}
const session={id:'january-art',title:'New <Art> Series',start_time:'2027-01-07T15:30:00Z',end_time:'2027-01-07T16:15:00Z',age_range:'2–4 years',instructor_name:'Ms. Yara',status:'scheduled'};
const contact=(id,extra={})=>({id,email:`${id}@example.com`,normalized_email:`${id}@example.com`,first_name:id,unsubscribe_token:`token-${id}`,unsubscribed_at:null,bounced_at:null,complained_at:null,...extra});
function harness({contacts=[contact('one')],classes=[session],tags,mail}={}) {
  const tables={contacts:structuredClone(contacts),classes:structuredClone(classes),contact_tags:tags??contacts.map(row=>({contact_id:row.id,tag:'classes_2027_01_interest'})),webhook_log:[]};
  const sends=[];
  const writes=[];
  const db={from(table){
    assert.ok(table in tables,`Unexpected table ${table}`);
    const filters=[];let action='',value,one=false,options,offset=0,end=Infinity;
    const q={
      select(){return q;},order(){return q;},range(from,to){offset=from;end=to;return q;},
      eq(key,v){filters.push(row=>key==='payload'?JSON.stringify(row[key])===v:row[key]===v);return q;},
      gte(key,v){filters.push(row=>row[key]>=v);return q;},lt(key,v){filters.push(row=>row[key]<v);return q;},
      in(key,values){filters.push(row=>values.includes(row[key]));return q;},
      insert(v){action='insert';value=v;return q;},update(v){action='update';value=v;return q;},
      upsert(v,o){action='upsert';value=v;options=o;return q;},delete(){action='delete';return q;},
      maybeSingle(){one=true;return q;},
      then(resolve){
        let rows=tables[table].filter(row=>filters.every(f=>f(row)));
        const clean=v=>JSON.parse(JSON.stringify(v));
        if(action==='insert') {
          if(tables[table].some(row=>row.id===value.id))return resolve({data:null,error:{code:'23505',message:'duplicate'}});
          const row=clean(value);tables[table].push(row);rows=[row];
        }
        if(action==='update') rows.forEach(row=>Object.assign(row,clean(value)));
        if(action==='upsert') {
          const keys=options.onConflict.split(',');
          const existing=tables[table].find(row=>keys.every(key=>row[key]===value[key]));
          if(!existing)tables[table].push(table==='contacts'?contact('new',value):clean(value));
        }
        if(action==='delete')tables[table]=tables[table].filter(row=>!rows.includes(row));
        if(action)writes.push({table,action,value:clean(value??null)});
        rows=rows.slice(offset,end+1);
        return resolve({data:clean(one?rows[0]??null:rows),error:null});
      },
    };return q;
  }};
  const lib=loadModule('src/lib/january-class-interest.ts',{
    'node:crypto':crypto,
    '@/lib/email-campaigns':{
      getSiteUrl:()=> 'https://www.thelittlewanderers.com',
      normalizeContactEmail:s=>s.trim().toLowerCase(),
      validateEmail:s=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)?s.trim().toLowerCase():null,
      renderMarketingEmail:({campaign,unsubscribeUrl})=>campaign.body_html+`<a href="${unsubscribeUrl}">Unsubscribe</a>`,
      sendResendEmail:async payload=>{sends.push(payload);return mail?mail(payload):{ok:true,id:'provider-'+sends.length};},
    },
  },{Date:FixedDate,setTimeout:fn=>fn()});
  return {db,tables,sends,writes,...lib};
}
test('interest toggles idempotently without registering a child or sending email',async()=>{
  const h=harness({tags:[]});
  await h.saveJanuaryInterest(h.db,'ONE@example.com',true);
  await h.saveJanuaryInterest(h.db,'one@example.com',true);
  assert.equal(h.tables.contact_tags.length,1);
  assert.equal(await h.hasJanuaryInterest(h.db,'one'),true);
  await h.saveJanuaryInterest(h.db,'one@example.com',false);
  assert.equal(h.tables.contact_tags.length,0);
  assert.equal(h.sends.length,0);
  assert.ok(h.writes.every(row=>['contacts','contact_tags'].includes(row.table)));
});
test('existing email suppression is preserved by interest opt-in',async()=>{
  const h=harness({contacts:[contact('one',{unsubscribed_at:'2026-11-01'})]});
  const result=await h.saveJanuaryInterest(h.db,'one@example.com',true);
  assert.equal(result.email_updates_enabled,false);
  assert.equal(h.tables.contacts[0].unsubscribed_at,'2026-11-01');
});
test('no release means no email; preview does not publish or send',async()=>{
  const h=harness();
  assert.equal((await h.dispatchJanuaryAnnouncements(h.db)).published,false);
  const copy=h.januaryAnnouncement(await h.readJanuarySessions(h.db));
  assert.match(copy.body_html,/New &lt;Art&gt; Series/);
  assert.match(copy.body_html,/Jan 7/);
  assert.equal(h.tables.webhook_log.length,0);
  assert.equal(h.sends.length,0);
});
test('owner confirmation rejects empty, stale, or past schedules',async()=>{
  const empty=harness({classes:[]});
  await assert.rejects(empty.publishJanuarySchedule(empty.db,'owner','digest'),/upcoming January/);
  const h=harness();
  await assert.rejects(h.publishJanuarySchedule(h.db,'owner','stale'),/schedule changed/);
  assert.equal(h.tables.webhook_log.length,0);
});
test('publish snapshots eligible opt-ins, then sends once despite repeated and concurrent attempts',async()=>{
  const h=harness({contacts:[contact('one'),contact('two',{unsubscribed_at:'2026-10-01'}),contact('three')]});
  const digest=h.januaryScheduleDigest(await h.readJanuarySessions(h.db));
  const release=await h.publishJanuarySchedule(h.db,'owner',digest);
  assert.deepEqual(Array.from(release.contact_ids),['one','three']);
  assert.equal(h.sends.length,0);
  assert.equal((await h.dispatchJanuaryAnnouncements(h.db,true)).pending,2);
  assert.equal(h.sends.length,0);
  await Promise.all([h.dispatchJanuaryAnnouncements(h.db),h.dispatchJanuaryAnnouncements(h.db)]);
  await h.publishJanuarySchedule(h.db,'owner',digest);
  await h.dispatchJanuaryAnnouncements(h.db);
  assert.equal(h.sends.length,2);
  assert.deepEqual(h.sends.map(row=>row.to).sort(),['one@example.com','three@example.com']);
  assert.ok(h.sends.every(row=>row.idempotencyKey&&row.html.includes('Unsubscribe')));
  await assert.rejects(h.publishJanuarySchedule(h.db,'owner','different'),/already announced/);
});
test('removal or unsubscribe after confirmation suppresses unsent announcements',async()=>{
  const h=harness({contacts:[contact('one'),contact('two')]});
  await h.publishJanuarySchedule(h.db,'owner',h.januaryScheduleDigest(await h.readJanuarySessions(h.db)));
  await h.saveJanuaryInterest(h.db,'one@example.com',false);
  h.tables.contacts[1].complained_at='2026-12-06';
  await h.dispatchJanuaryAnnouncements(h.db);
  assert.equal(h.sends.length,0);
  assert.equal(h.tables.webhook_log.filter(row=>row.payload.state==='skipped').length,2);
});
test('provider failure retries a frozen payload and key, and old ambiguous attempts require review',async()=>{
  let attempt=0;
  const h=harness({mail:()=>++attempt===1?{ok:false,error:'timeout'}:{ok:true,id:'delivered'}});
  await h.publishJanuarySchedule(h.db,'owner',h.januaryScheduleDigest(await h.readJanuarySessions(h.db)));
  assert.equal((await h.dispatchJanuaryAnnouncements(h.db)).pending,1);
  h.tables.classes[0].title='Edited after publication';
  await h.dispatchJanuaryAnnouncements(h.db);
  assert.deepEqual(h.sends[0],h.sends[1]);
  assert.equal(h.januaryDeliveryDisposition({state:'pending',first_attempt_at:'2026-12-05T12:00:00Z'}),'review');
  assert.equal(h.januaryDeliveryDisposition({state:'sending',lease_until:'2026-12-06T17:02:00Z'}),'busy');
});
test('public interest API ignores caller-supplied email and requires verified sign-in',async()=>{
  let user={id:'user',email:'account@example.com',email_confirmed_at:'2026-12-01'};
  const saves=[];
  const route=loadModule('src/app/api/classes/january-interest/route.ts',{
    '@/lib/supabase/server':{createServerSupabaseClient:async()=>({auth:{getUser:async()=>({data:{user}})}})},
    '@/lib/supabase/admin':{createAdminSupabaseClient:()=>({})},
    '@/lib/january-class-interest':{readJanuaryRelease:async()=>null,saveJanuaryInterest:async(db,email,interested)=>{saves.push({email,interested});return {interested,email_updates_enabled:true};}},
  });
  const request=()=>new Request('https://example.com/api/classes/january-interest',{method:'POST',body:JSON.stringify({email:'someoneelse@example.com',interested:true})});
  assert.equal((await route.POST(request())).status,200);
  assert.deepEqual(saves,[{email:'account@example.com',interested:true}]);
  user={id:'unverified',email:'unverified@example.com'};
  assert.equal((await route.POST(request())).status,401);
  user=null;assert.equal((await route.POST(request())).status,401);
  assert.equal(saves.length,1);
});
test('owner announcement API denies unauthorized access before loading recipients',async()=>{
  const route=loadModule('src/app/api/admin/classes/january-announcement/route.ts',{
    '@/lib/authz':{requireClassManagementContext:async()=>({ok:false,response:Response.json({ok:false},{status:403})})},
    '@/lib/january-class-interest':{},
  });
  assert.equal((await route.GET()).status,403);
  assert.equal((await route.POST(new Request('https://example.com',{method:'POST'}))).status,403);
});
test('December theme labels stay attached to the exact date',()=>{
  const {classSessionTheme,classDateLabel}=loadModule('src/lib/public-classes.ts');
  assert.equal(classSessionTheme({schedule_note:'Christmas-themed ballet. Wednesday, December 16.'}),'Christmas theme');
  assert.equal(classSessionTheme({schedule_note:'December 9 & 16, 2026.'}),null);
  assert.equal(classSessionTheme({schedule_note:'Holiday-themed Spanish.'}),'Holiday theme');
  assert.match(classDateLabel('2026-12-14T14:30:00Z'),/Mon, Dec 14/);
});

test('the consolidated list preserves fourteen existing contacts when interest is saved again',async()=>{
  const contacts=Array.from({length:14},(_,index)=>contact(`family-${index}`));
  const h=harness({contacts});
  const originalContacts=structuredClone(h.tables.contacts);
  const originalTags=structuredClone(h.tables.contact_tags);
  for(const row of contacts) await h.saveJanuaryInterest(h.db,row.email,true);
  assert.deepEqual(h.tables.contacts,originalContacts);
  assert.deepEqual(h.tables.contact_tags,originalTags);
  await h.saveJanuaryInterest(h.db,'new-family@example.com',true);
  await h.saveJanuaryInterest(h.db,'NEW-FAMILY@example.com',true);
  assert.equal(h.tables.contact_tags.length,15);
  assert.equal(h.tables.contacts.length,15);
  assert.equal(h.sends.length,0);
});

test('general interest stays open after January dates are published without publishing or sending',async()=>{
  const saves=[];
  const route=loadModule('src/app/api/classes/january-interest/route.ts',{
    '@/lib/supabase/server':{createServerSupabaseClient:async()=>({auth:{getUser:async()=>({data:{user:{id:'user',email:'family@example.com',email_confirmed_at:'2026-12-01'}}})}})},
    '@/lib/supabase/admin':{createAdminSupabaseClient:()=>({})},
    '@/lib/january-class-interest':{
      readJanuaryRelease:async()=>({sessions:[session]}),
      saveJanuaryInterest:async(db,email,interested)=>{saves.push({email,interested});return {interested,email_updates_enabled:true};},
    },
  });
  const response=await route.POST(new Request('https://example.com/api/classes/january-interest',{method:'POST',body:JSON.stringify({interested:true})}));
  assert.equal(response.status,200);
  assert.deepEqual(saves,[{email:'family@example.com',interested:true}]);
});
