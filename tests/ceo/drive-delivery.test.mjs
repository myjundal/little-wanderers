import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {loadSquareModules} from '../helpers/admission-pos-harness.mjs';
import {validatedReportInput} from '../../scripts/ceo/compact-report-input.mjs';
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

test('an oversized production-shaped index recovers to a bounded catalog without losing any revision',async()=>{
 const f=fixture(),{commitPayloads}=f.load('src/lib/ceo/delivery.ts'),{verifiedCatalog,findHistoricalEntry}=f.load('src/lib/ceo/report-index.ts');
 const history=Array.from({length:300},(_,i)=>({report_type:payload.report_type,cadence:payload.cadence,period:{start:'2027-03-01',end:'2027-03-01'},generated_at:new Date(Date.UTC(2027,2,2,0,i)).toISOString(),source_hash:'historical-'+i,content_hash:'content-'+i,files:[],synthetic:false,classification:'actual',data_freshness:{sources:[{source:'bank',complete:false,note:'x'.repeat(17500)}]}}));
 const legacyEntries=history.slice(0,70),legacyText=JSON.stringify({schema_version:'lw-legacy-report-catalog-1',synthetic:false,entries:legacyEntries});
 const legacy=await f.client.uploadImmutable('legacy-catalog.json','application/json',legacyText);
 f.files.get(indexId).text=JSON.stringify({latest:{},history,synthetic:false,storage_policy:'persistent_latest_v1',legacy_history_archive:legacy});
 assert.ok(Buffer.byteLength(f.files.get(indexId).text)>5000000);
 await assert.rejects(f.client.readText(indexId),/TOO_LARGE/);
 await commitPayloads(f.client,[payload],async()=>{});
 const index=JSON.parse(f.files.get(indexId).text);
 assert.ok(Buffer.byteLength(f.files.get(indexId).text)<100000);assert.equal(index.history_storage,'lw-index-history-1');
 assert.equal(index.history_entry_count,301);assert.equal(index.history_catalogs[0].id,legacy.id);assert.equal(f.files.get(legacy.id).text,legacyText);
 const restored=index.history_catalogs.flatMap(ref=>verifiedCatalog(f.files.get(ref.id).text,ref,false));
 assert.equal(JSON.stringify(restored.slice(0,300)),JSON.stringify(history));
 for(const ref of index.history_catalogs.slice(1))assert.ok(Buffer.byteLength(f.files.get(ref.id).text)<=1400000);
 const noCache={...index,history:[]},prior=await findHistoricalEntry(f.client,noCache,'Operational_Performance/daily',{start:'2027-03-01',end:'2027-03-01'});
 assert.equal(prior.source_hash,history.at(-1).source_hash);
 const before=f.counts();await commitPayloads(f.client,[payload],async()=>{throw Error('Identical retry must not mutate');});assert.deepEqual(f.counts(),before);
 await assert.rejects(f.client.replaceIndex('x'.repeat(256001),null,f.files.get(indexId).text),/INDEX_CAPACITY/);
});

test('catalog prefix verification survives interrupted appends, detects tampering, and retries reuse the shard',async()=>{
 const f=fixture(),{commitPayloads}=f.load('src/lib/ceo/delivery.ts'),{verifiedCatalog}=f.load('src/lib/ceo/report-index.ts');
 const old={report_type:payload.report_type,cadence:payload.cadence,period:{start:'2027-03-01',end:'2027-03-01'},generated_at:'2027-03-02T10:00:00Z',source_hash:'old',files:[],evidence:'x'.repeat(270000)};
 f.files.get(indexId).text=JSON.stringify({latest:{},history:[old],synthetic:false,storage_policy:'persistent_latest_v1'});
 await commitPayloads(f.client,[payload],async()=>{});
 const committed=f.files.get(indexId).text,index=JSON.parse(committed),ref=index.history_catalogs.at(-1),catalog=f.files.get(ref.id),newPayload={...payload,generation_timestamp:'2027-04-03T10:00:00Z',metrics:[{id:'VISITS_HH',value:3}]};
 const replace=f.client.replaceIndex.bind(f.client);f.client.replaceIndex=async()=>{throw Error('Interrupted index commit');};
 await assert.rejects(commitPayloads(f.client,[newPayload],async()=>{}),/Interrupted/);
 assert.equal(f.files.get(indexId).text,committed);assert.equal(verifiedCatalog(catalog.text,ref,false).length,ref.entry_count);
 const creates=f.counts().creates;f.client.replaceIndex=replace;
 await commitPayloads(f.client,[newPayload],async()=>{});assert.equal(f.counts().creates,creates);
 const updated=JSON.parse(f.files.get(indexId).text),nextRef=updated.history_catalogs.at(-1);
 assert.equal(nextRef.id,ref.id);assert.equal(nextRef.entry_count,ref.entry_count+1);
 const corrupt=JSON.parse(catalog.text);corrupt.entries[0].source_hash='tampered';catalog.text=JSON.stringify(corrupt);
 await assert.rejects(commitPayloads(f.client,[{...newPayload,generation_timestamp:'2027-04-04T10:00:00Z',metrics:[]}],async()=>{}),/HISTORY_CATALOG_CHECKSUM/);
});

test('private upload/readback precedes index commit and a retry does not duplicate publication',async()=>{
 const f=fixture(),{commitPayloads}=f.load('src/lib/ceo/delivery.ts');let guards=0;
 await commitPayloads(f.client,[payload],async()=>{guards++;});
 assert.equal(guards,4);assert.deepEqual(f.counts(),{creates:2,patches:1});
 const index=JSON.parse(f.files.get(indexId).text);assert.equal(index.history.length,1);assert.equal(index.latest['Operational_Performance/daily'].files.length,1);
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

test('clock-only regeneration reuses immutable files while retaining current source validation',async()=>{
 const f=fixture(),{commitPayloads}=f.load('src/lib/ceo/delivery.ts');
 const first={...payload,data_freshness:{closed_business_date:'2027-04-01',sources:[{source:'bank',fetched_at:'2027-04-02T08:00:00Z',complete:false,stale:false}],date_coverage:{missing_dates:[]}}};
 await commitPayloads(f.client,[first],async()=>{});
 const old=JSON.parse(f.files.get(indexId).text),second=structuredClone(first);
 second.generation_timestamp='2027-04-03T10:00:00Z';second.data_freshness.closed_business_date='2027-04-02';second.data_freshness.sources[0].fetched_at='2027-04-03T08:00:00Z';
 second.delivery_deadline_at='2027-04-03T11:00:00Z';
 await commitPayloads(f.client,[second],async()=>{});
 const next=JSON.parse(f.files.get(indexId).text),entry=next.latest['Operational_Performance/daily'];
 assert.equal(f.counts().creates,2);assert.deepEqual(next.history,old.history);
 assert.deepEqual(entry.files,old.latest['Operational_Performance/daily'].files);
 assert.equal(entry.generated_at,first.generation_timestamp);assert.equal(entry.last_checked_at,second.generation_timestamp);
 assert.deepEqual(entry.latest_validation.data_freshness,second.data_freshness);
 assert.equal(entry.latest_validation.delivery_deadline_at,second.delivery_deadline_at);
 assert.equal(entry.latest_validation.data_freshness.sources[0].complete,false);
 await assert.rejects(commitPayloads(f.client,[{...second,generation_timestamp:'2027-04-04T10:00:00Z'}],async()=>{throw Error('Lease expired');}),/Lease/);
 assert.deepEqual(JSON.parse(f.files.get(indexId).text),next);
});

test('financial, coverage, missing-data, definitions and safety changes are always new content',()=>{
 const f=fixture(),{reportContentHash}=f.load('src/lib/ceo/report-content.ts');
 const original={...payload,data_freshness:{sources:[{source:'bank',fetched_at:null,complete:false,stale:false}],date_coverage:{missing_dates:['2027-04-01']}}};
 for(const mutate of [
  p=>{p.metrics[0].value=null;},p=>{p.metrics[0].value=0;},p=>{p.missing_data=[];},
  p=>{p.reconciliation_status='verified';},p=>{p.metric_definition_version='v2';},p=>{p.approved_target_version='approved-2';},
  p=>{p.data_freshness.sources[0].complete=true;},p=>{p.data_freshness.sources[0].stale=true;},
  p=>{p.data_freshness.sources[0].fetched_at='2027-04-02T08:00:00Z';},
  p=>{p.data_freshness.date_coverage.missing_dates=[];},p=>{p.synthetic=true;},
  p=>{p.reporting_period.start='2027-03-31';},p=>{p.source_version='revision-2';},
 ]){const changed=structuredClone(original);mutate(changed);assert.notEqual(reportContentHash(changed),reportContentHash(original));}
});

test('A to B to A corrections and separate periods remain publishable',async()=>{
 const f=fixture(),{commitPayloads}=f.load('src/lib/ceo/delivery.ts');
 for(const [i,value]of [2,3,2].entries())await commitPayloads(f.client,[{...payload,generation_timestamp:`2027-04-0${i+2}T10:00:00Z`,metrics:[{id:'VISITS_HH',value}]}],async()=>{});
 await commitPayloads(f.client,[{...payload,reporting_period:{start:'2027-04-02',end:'2027-04-02'}}],async()=>{});
 assert.equal(f.counts().creates,2);assert.equal(JSON.parse(f.files.get(indexId).text).history.length,4);
});

test('financial delivery identifies the exact canonical ledger version without filling missing amounts',async()=>{
 const f=fixture(),{deliveryPayloads}=f.load('src/lib/ceo/delivery.ts');
 const {emptyDataset}=f.load('src/lib/ceo/finance/store.ts'),{financialReport}=f.load('src/lib/ceo/finance/report.ts');
 const report={as_of:payload.generation_timestamp,period:payload.reporting_period,cadence:'weekly',report_type:'weekly_business',version:'1',sources:[],coverage:{},metrics:[],exceptions:[],financial_ledger:{content_hash:'canonical-ledger-revision',report:financialReport(emptyDataset(),payload.reporting_period,payload.generation_timestamp)}};
 const values=await deliveryPayloads({},report),financial=values.find(v=>v.report_type==='Financial_Performance');
 assert.equal(financial.source_versions.financial_ledger,'canonical-ledger-revision');assert.ok(financial.metrics.some(m=>m.value===null));
});

test('report consumer verifies reused bytes and sees fresh validation without relabelling immutable generation time',async()=>{
 const f=fixture(),{commitPayloads}=f.load('src/lib/ceo/delivery.ts');
 f.files.get(indexId).text=JSON.stringify({latest:{},history:[],synthetic:false,report_type:'Report_Index',report_classification:'actual'});
 const first={...payload,reconciliation_status:'partial_unreconciled',known_limitations:['Not financial close'],metric_definition_version:'v1',approved_target_version:null,data_freshness:{closed_business_date:'2027-04-01',sources:[{source:'bank',fetched_at:'2027-04-02T08:00:00Z',complete:false,stale:false}],date_coverage:{missing_dates:[]}}};
 await commitPayloads(f.client,[first],async()=>{});
 const second=structuredClone(first);second.generation_timestamp='2027-04-03T10:00:00Z';second.data_freshness.sources[0].fetched_at='2027-04-03T08:00:00Z';
 await commitPayloads(f.client,[second],async()=>{});
 const index=JSON.parse(f.files.get(indexId).text),key=payload.report_type+'/'+payload.cadence,file=index.latest[key].files.find(f=>f.format==='json');
 const input=validatedReportInput(index,key,payload.reporting_period,Buffer.from(f.files.get(file.id).text));
 assert.equal(f.counts().creates,2);assert.equal(input.report.generation_timestamp,first.generation_timestamp);
 assert.equal(input.source.latest_validation.generation_timestamp,second.generation_timestamp);
 assert.equal(input.source.latest_validation.data_freshness.sources[0].complete,false);
 assert.equal(input.validation.financial_close_verified,false);assert.equal(input.validation.freshness_requires_review,true);
 assert.match(index.retrieval_rule,/last_checked_at alone does not prove freshness/);
});

test('Latest ID stays stable; historical snapshots remain exact and old-period corrections do not replace Latest',async()=>{
 const f=fixture(),{commitPayloads}=f.load('src/lib/ceo/delivery.ts');
 await commitPayloads(f.client,[payload],async()=>{});
 const first=JSON.parse(f.files.get(indexId).text),file=first.latest['Operational_Performance/daily'].files[0],legacyHistory=JSON.stringify(first.history);
 const newer={...payload,reporting_period:{start:'2027-04-02',end:'2027-04-02'},generation_timestamp:'2027-04-03T10:00:00Z'};
 await commitPayloads(f.client,[newer],async()=>{});
 let index=JSON.parse(f.files.get(indexId).text);assert.equal(index.latest['Operational_Performance/daily'].files[0].id,file.id);
 assert.equal(JSON.stringify(index.history.slice(0,1)),legacyHistory);assert.equal(index.history[0].files.length,0);
 const latestText=f.files.get(file.id).text;
 await commitPayloads(f.client,[{...payload,generation_timestamp:'2027-04-04T10:00:00Z',reconciliation_status:'reviewed'}],async()=>{});
 index=JSON.parse(f.files.get(indexId).text);assert.equal(f.files.get(file.id).text,latestText);assert.equal(f.counts().creates,2);
 const archive=JSON.parse(f.files.get(index.history[0].archive.id).text);
 assert.equal(archive.snapshots.length,3);assert.deepEqual(JSON.parse(archive.snapshots[0].json),payload);
});

test('legacy history bytes and original files survive migration to a dedicated Latest file',async()=>{
 const f=fixture(),{commitPayloads}=f.load('src/lib/ceo/delivery.ts');
 const text=JSON.stringify(payload,null,2)+'\n',oldFile=await f.client.uploadImmutable('legacy.json','application/json',text);
 const legacy={report_type:payload.report_type,cadence:payload.cadence,period:payload.reporting_period,generated_at:payload.generation_timestamp,source_hash:'legacy-hash',files:[{format:'json',...oldFile}]};
 f.files.get(indexId).text=JSON.stringify({latest:{'Operational_Performance/daily':legacy},history:[legacy],synthetic:false});
 await commitPayloads(f.client,[payload],async()=>{});
 const index=JSON.parse(f.files.get(indexId).text);assert.deepEqual(index.history[0],legacy);assert.equal(f.files.get(oldFile.id).text,text);assert.notEqual(index.latest['Operational_Performance/daily'].files[0].id,oldFile.id);
});

test('partial publication recovers through the committed archive and retries without new files',async()=>{
 const f=fixture(),{commitPayloads}=f.load('src/lib/ceo/delivery.ts');
 const first={...payload,reconciliation_status:'partial_unreconciled',known_limitations:[],metric_definition_version:'v1',approved_target_version:null,data_freshness:{sources:[],date_coverage:{}}};
 f.files.get(indexId).text=JSON.stringify({latest:{},history:[],synthetic:false,report_type:'Report_Index',report_classification:'actual'});
 await commitPayloads(f.client,[first],async()=>{});
 const previous=JSON.parse(f.files.get(indexId).text),entry=previous.latest['Operational_Performance/daily'];let guards=0;
 const next={...first,generation_timestamp:'2027-04-03T10:00:00Z',metrics:[{id:'VISITS_HH',value:3}]};
 await assert.rejects(commitPayloads(f.client,[next],async()=>{if(++guards===3)throw Error('Lease expired');}),/Lease/);
 const latestBytes=Buffer.from(f.files.get(entry.files[0].id).text),archiveBytes=Buffer.from(f.files.get(entry.archive.id).text);
 const input=validatedReportInput(previous,'Operational_Performance/daily',payload.reporting_period,latestBytes,archiveBytes);
 assert.equal(input.report.metrics[0].value,2);assert.equal(JSON.parse(f.files.get(indexId).text).history.length,1);
 await commitPayloads(f.client,[next],async()=>{});assert.equal(f.counts().creates,2);
 const index=JSON.parse(f.files.get(indexId).text);assert.equal(index.history.length,2);assert.equal(JSON.parse(f.files.get(entry.archive.id).text).snapshots.length,2);
});

test('archive tampering fails closed and cannot rewrite existing historical snapshots',async()=>{
 const f=fixture(),{commitPayloads}=f.load('src/lib/ceo/delivery.ts');await commitPayloads(f.client,[payload],async()=>{});
 const indexText=f.files.get(indexId).text,index=JSON.parse(indexText),archive=f.files.get(index.history[0].archive.id),old=JSON.parse(archive.text);
 old.snapshots[0].json='{}';archive.text=JSON.stringify(old);
 await assert.rejects(commitPayloads(f.client,[{...payload,generation_timestamp:'2027-04-03T10:00:00Z',metrics:[]}],async()=>{}),/ARCHIVE_CHECKSUM/);
 assert.equal(f.files.get(indexId).text,indexText);
});

test('archive size rollover retains every earlier snapshot and uses one stable Latest file',async()=>{
 const f=fixture(),{commitPayloads}=f.load('src/lib/ceo/delivery.ts');
 for(let i=0;i<3;i++)await commitPayloads(f.client,[{...payload,generation_timestamp:`2027-04-0${i+2}T10:00:00Z`,test_evidence:'x'.repeat(850000),metrics:[{id:'VISITS_HH',value:i}]}],async()=>{});
 const index=JSON.parse(f.files.get(indexId).text),ids=new Set(index.history.map(e=>e.archive.id));
 assert.equal(ids.size,2);assert.equal(f.counts().creates,3);
 let snapshots=0;for(const id of ids){const a=JSON.parse(f.files.get(id).text);snapshots+=a.snapshots.length;for(const s of a.snapshots)assert.equal(createHash('sha256').update(s.json).digest('hex'),s.sha256);}
 assert.equal(snapshots,3);
});

test('migration retains newer source validation attached to the same issued report',async()=>{
 const f=fixture(),{commitPayloads}=f.load('src/lib/ceo/delivery.ts'),{digest}=f.load('src/lib/ceo/finance/ledger.ts');
 const legacy={report_type:payload.report_type,cadence:payload.cadence,period:payload.reporting_period,generated_at:payload.generation_timestamp,source_hash:digest(payload),files:[],last_checked_at:'2027-04-04T10:00:00Z',latest_validation:{generation_timestamp:'2027-04-04T10:00:00Z',data_freshness:{sources:[{source:'synthetic',complete:false}]}}};
 f.files.get(indexId).text=JSON.stringify({latest:{'Operational_Performance/daily':legacy},history:[legacy],synthetic:false});
 await commitPayloads(f.client,[payload],async()=>{});
 const entry=JSON.parse(f.files.get(indexId).text).latest['Operational_Performance/daily'];
 assert.equal(entry.last_checked_at,legacy.last_checked_at);assert.deepEqual(entry.latest_validation,legacy.latest_validation);
});

test('wire-identical migration retains legacy hashes with omitted undefined properties',async()=>{
 const f=fixture(),{commitPayloads}=f.load('src/lib/ceo/delivery.ts');
 const json=JSON.stringify(payload,null,2)+'\n',sha256=createHash('sha256').update(json).digest('hex');
 const legacy={report_type:payload.report_type,cadence:payload.cadence,period:payload.reporting_period,generated_at:payload.generation_timestamp,source_hash:'original-in-memory-hash',content_hash:'original-content-hash',files:[{format:'json',id:'legacy-issued-file',sha256}],last_checked_at:'2027-04-04T10:00:00Z',latest_validation:{generation_timestamp:'2027-04-04T10:00:00Z'}};
 f.files.get(indexId).text=JSON.stringify({latest:{'Operational_Performance/daily':legacy},history:[legacy],synthetic:false});
 await commitPayloads(f.client,[payload],async()=>{});
 const index=JSON.parse(f.files.get(indexId).text),entry=index.latest['Operational_Performance/daily'];
 assert.deepEqual(index.history,[legacy]);assert.equal(entry.source_hash,legacy.source_hash);assert.equal(entry.content_hash,legacy.content_hash);assert.deepEqual(entry.latest_validation,legacy.latest_validation);
});
