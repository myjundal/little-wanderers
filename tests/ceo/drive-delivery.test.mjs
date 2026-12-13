import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {loadSquareModules} from '../helpers/admission-pos-harness.mjs';
const folder='synthetic-folder-0001',indexId='synthetic-index-0001';
const md5=text=>createHash('md5').update(text).digest('hex');
function fixture({synthetic=false,publicAccess=false,scope='https://www.googleapis.com/auth/drive.file'}={}){
 const files=new Map([[indexId,{name:'Report_Index.json',mimeType:'application/json',text:JSON.stringify({latest:{},history:[],synthetic})}]]);let creates=0,patches=0,corrupt=false;
 const metadata=id=>({id,name:files.get(id)?.name??'Synthetic folder',mimeType:id===folder?'application/vnd.google-apps.folder':files.get(id)?.mimeType,parents:id===folder?[]:[folder],webViewLink:'https://drive.google.com/file/d/'+id+'/view',md5Checksum:corrupt?'invalid':md5(files.get(id)?.text??''),shared:publicAccess,capabilities:{canShare:true},permissions:publicAccess?[{type:'anyone',role:'reader'}]:[{type:'user',role:'owner'}]});
 const request=async(url,options={})=>{
  if(url==='https://oauth2.googleapis.com/token')return Response.json({access_token:'synthetic-access-token',scope});
  const u=new URL(url);assert.equal(options.headers.Authorization,'Bearer synthetic-access-token');
  if(u.pathname==='/drive/v3/files'){
   const name=/name = '([^']+)'/.exec(u.searchParams.get('q'))?.[1];return Response.json({files:[...files].filter(([,r])=>r.name===name).map(([id])=>({id}))});
  }
  if(u.pathname==='/upload/drive/v3/files'&&options.method==='POST'){
   const boundary=options.headers['Content-Type'].split('boundary=')[1],parts=options.body.split('--'+boundary),parse=part=>part.slice(part.indexOf('\r\n\r\n')+4).replace(/\r\n$/,'');
   const meta=JSON.parse(parse(parts[1])),text=parse(parts[2]),id='synthetic-upload-'+(++creates);files.set(id,{...meta,text});return Response.json({id});
  }
  const id=u.pathname.split('/').at(-1);
  if(options.method==='PATCH'){patches++;files.get(id).text=options.body;return Response.json({id});}
  if(u.searchParams.get('alt')==='media')return new Response(files.get(id).text,{headers:{etag:'"synthetic-etag"'}});
  return Response.json(metadata(id));
 };
 const {load}=loadSquareModules({fetch:request}),{PrivateDriveClient}=load('src/lib/ceo/drive-client.ts');
 const client=new PrivateDriveClient({clientId:'synthetic-client',clientSecret:'synthetic-secret',refreshToken:'synthetic-refresh',folderId:folder,indexId},request);
 return {client,load,files,counts:()=>({creates,patches}),corrupt:value=>{corrupt=value;}};
}
const payload={schema_version:'lw-delivery-1.0.0',report_type:'Operational_Performance',cadence:'daily',reporting_period:{start:'2027-04-01',end:'2027-04-01'},generation_timestamp:'2027-04-02T10:00:00Z',synthetic:false,report_classification:'actual',report_status:'provisional',missing_data:['Financial close unavailable'],metrics:[{id:'VISITS_HH',value:2}]};

test('private upload/readback precedes index commit and a retry does not duplicate publication',async()=>{
 const f=fixture(),{commitPayloads}=f.load('src/lib/ceo/delivery.ts');let guards=0;
 await commitPayloads(f.client,[payload],async()=>{guards++;assert.equal(f.counts().creates,2);assert.equal(f.counts().patches,0);});
 assert.equal(guards,1);assert.deepEqual(f.counts(),{creates:2,patches:1});
 const index=JSON.parse(f.files.get(indexId).text);assert.equal(index.history.length,1);assert.equal(index.latest['Operational_Performance/daily'].files.length,2);
 await commitPayloads(f.client,[payload],async()=>{throw Error('No second commit');});assert.deepEqual(f.counts(),{creates:2,patches:1});
});
test('shared destination and broad OAuth scope fail before any file or index write',async()=>{
 for(const settings of [{publicAccess:true},{scope:'https://www.googleapis.com/auth/drive'},{scope:''},{scope:null}]){
  const f=fixture(settings);await assert.rejects(f.load('src/lib/ceo/delivery.ts').commitPayloads(f.client,[payload],async()=>{}));assert.deepEqual(f.counts(),{creates:0,patches:0});
 }
});
test('hosted publication replaces stale catalog metadata without rewriting historical report entries',async()=>{
 const f=fixture(),old={report_type:'Historical_Report',period:{start:'2026-01-01',end:'2026-01-01'},generated_at:'2026-01-02T00:00:00Z',source_hash:'historical-source',files:[]};
 f.files.get(indexId).text=JSON.stringify({latest:{},history:[old],synthetic:false,reporting_period:old.period,generated_at:old.generated_at,run_id:'old-local-run',source_systems:['local preparation'],missing_data:['Hosted generation unverified'],known_limitations:['Original preparation snapshot only']});
 await f.load('src/lib/ceo/delivery.ts').commitPayloads(f.client,[payload],async()=>{});
 const index=JSON.parse(f.files.get(indexId).text),closed=index.data_freshness.expected_closed_business_date;
 assert.deepEqual(index.reporting_period,{start:closed,end:closed});assert.equal(index.generated_at,index.index_updated_at);assert.equal(index.generation_timestamp,index.index_updated_at);assert.notEqual(index.run_id,'old-local-run');
 assert.deepEqual(index.history[0],old);assert.equal(index.latest['Operational_Performance/daily'].generated_at,payload.generation_timestamp);
 assert.ok(!index.missing_data.includes('Hosted generation unverified'));assert.ok(!index.known_limitations.includes('Original preparation snapshot only'));assert.ok(index.known_limitations.some(s=>s.includes('does not confirm scheduled Business task execution')));
});
test('checksum failure, lost lease and synthetic mixing retain the old current index',async()=>{
 const f=fixture(),{commitPayloads}=f.load('src/lib/ceo/delivery.ts'),original=f.files.get(indexId).text;
 f.corrupt(true);await assert.rejects(commitPayloads(f.client,[payload],async()=>{}),/CHECKSUM/);assert.equal(f.files.get(indexId).text,original);
 f.corrupt(false);await assert.rejects(commitPayloads(f.client,[payload],async()=>{throw Error('Lease expired');}));assert.equal(f.files.get(indexId).text,original);
 await assert.rejects(commitPayloads(f.client,[{...payload,synthetic:true}],async()=>{}),/MIXING/);assert.equal(f.files.get(indexId).text,original);
});
test('external index edit is detected before replacement',async()=>{
 const f=fixture();await assert.rejects(f.load('src/lib/ceo/delivery.ts').commitPayloads(f.client,[payload],async()=>{f.files.get(indexId).text='External edit';}),/CONFLICT/);
 assert.equal(f.files.get(indexId).text,'External edit');assert.equal(f.counts().patches,0);
});
test('staging configuration cannot reuse either production destination',()=>{
 const f=fixture(),{driveSettings}=f.load('src/lib/ceo/delivery.ts');
 assert.throws(()=>driveSettings({CEO_DRIVE_STAGING_FOLDER_ID:folder,CEO_DRIVE_STAGING_INDEX_ID:indexId,CEO_DRIVE_FOLDER_ID:folder},true),/NOT_SEPARATE/);
 assert.throws(()=>driveSettings({CEO_DRIVE_STAGING_FOLDER_ID:folder,CEO_DRIVE_STAGING_INDEX_ID:indexId,CEO_DRIVE_STAGING_MARKDOWN_INDEX_ID:'synthetic-markdown-01',CEO_DRIVE_MARKDOWN_INDEX_ID:'synthetic-markdown-01'},true),/NOT_SEPARATE/);
});
