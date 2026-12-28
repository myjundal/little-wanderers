import {randomUUID,createHash} from 'node:crypto';
import type {SupabaseClient} from '@supabase/supabase-js';
import type {Report,Initiative} from '@/lib/ceo/contracts';
import {REPORT_VERSION,duePackages} from '@/lib/ceo/calendar';
import {dateKey,shiftDay,periodFor,lastClosedPeriod,type Period} from '@/lib/ceo/dates';
import {aggregateExport} from '@/lib/ceo/finance/export';
import {financialReport} from '@/lib/ceo/finance/report';
import {loadFinanceRevision} from '@/lib/ceo/finance/store';
import {digest} from '@/lib/ceo/finance/ledger';
import {initiativeSchema} from '@/lib/ceo/validation';
import {PrivateDriveClient,DriveFailure,type DriveSettings} from '@/lib/ceo/drive-client';
import {archiveSnapshot,publishLatest,archiveLegacyCatalog} from '@/lib/ceo/report-archive';
import {reportContentHash} from '@/lib/ceo/report-content';
import {findHistoricalEntry,storeIndexHistory,INDEX_RECOVERY_BYTES,type HistoryIndex} from '@/lib/ceo/report-index';

type Payload={schema_version:string;report_type:string;cadence:string;reporting_period:Period;generation_timestamp:string;synthetic:boolean;report_classification:string;report_status:string;[key:string]:unknown};
type FileLink={format:string;id:string;url:string;sha256:string;drive_file_id?:string;drive_url?:string};
type Entry={report_type:string;cadence:string;period:Period;generated_at:string;source_hash:string;files:FileLink[];[key:string]:unknown};
type Index=HistoryIndex&{latest:Record<string,Entry>;history:Entry[]};
type Snapshot={run_key:string;revision:number;report:Report};
const setting=(env:NodeJS.ProcessEnv,name:string)=>{const v=env[name];if(!v)throw new DriveFailure('DRIVE_AUTH_NOT_CONFIGURED');return v;};
export function driveSettings(env:NodeJS.ProcessEnv=process.env,staging=false):DriveSettings{
 const prefix=staging?'CEO_DRIVE_STAGING_':'CEO_DRIVE_';
 const folderId=setting(env,prefix+'FOLDER_ID'),indexId=setting(env,prefix+'INDEX_ID');
 if(staging&&(folderId===env.CEO_DRIVE_FOLDER_ID||indexId===env.CEO_DRIVE_INDEX_ID||(env.CEO_DRIVE_STAGING_MARKDOWN_INDEX_ID&&env.CEO_DRIVE_STAGING_MARKDOWN_INDEX_ID===env.CEO_DRIVE_MARKDOWN_INDEX_ID)))throw new DriveFailure('STAGING_DESTINATION_NOT_SEPARATE');
 return {clientId:setting(env,'CEO_DRIVE_CLIENT_ID'),clientSecret:setting(env,'CEO_DRIVE_CLIENT_SECRET'),refreshToken:setting(env,'CEO_DRIVE_REFRESH_TOKEN'),folderId,indexId,markdownIndexId:staging?env.CEO_DRIVE_STAGING_MARKDOWN_INDEX_ID:setting(env,'CEO_DRIVE_MARKDOWN_INDEX_ID')};
}
function base(report:Report,type:string,cadence:string=report.cadence,period=report.period):Payload{
 const deadline=duePackages(new Date(report.as_of)).find(p=>p.kind===report.report_type&&p.period.start===period.start&&p.period.end===period.end)?.due_at??null;
 return {delivery_deadline_at:deadline,schema_version:'lw-delivery-1.0.0',report_type:type,cadence,reporting_period:period,generation_timestamp:report.as_of,timezone:'America/New_York',currency:'USD',data_freshness:{closed_business_date:shiftDay(dateKey(report.as_of),-1),sources:report.sources.map(s=>({source:s.source,fetched_at:s.fetched_at,complete:s.complete,stale:s.stale??false})),date_coverage:report.coverage},source_systems:report.sources.map(s=>s.source),metric_definition_version:{operations:report.version,finance:'finance-1.0.0',report:report.report_version??REPORT_VERSION,delivery:'lw-delivery-1.0.0'},reconciliation_status:'partial_unreconciled',approved_target_version:null,missing_data:['Financial close and effective-dated target approval are incomplete.'],known_limitations:['Receipts, earned revenue, profit and bank cash are distinct. Missing data is not zero.','Source timestamps and completed date coverage must be checked before treating a report as current.','Only aggregate data is exported; employee/customer identifiers and raw financial evidence are excluded.'],report_classification:'actual',report_status:'provisional',synthetic:false,publication_status:'issued_snapshot; consult current Report Index for delivery status'};
}
const safeMetric=(m:Report['metrics'][number])=>({id:m.id,label:m.label,value:m.value,unit:m.unit,quality:m.quality,numerator:m.numerator,denominator:m.denominator,prior:m.prior,target:null,note:m.note});
function operational(report:Report){const value=base(report,'Operational_Performance');value.metrics=report.metrics.filter(m=>!m.id.startsWith('FIN_')).map(safeMetric);value.missing_data=['Paid payroll and scheduled-hour reconciliation','Verified membership lifecycle/MRR and paid class fill','Complete safety/service and founder routine-time records'];return value;}
function finance(report:Report,cadence:string=report.cadence,financial=report.financial_ledger?.report,sourceVersion=report.financial_ledger?.content_hash??null){
 if(!financial)throw new DriveFailure('CANONICAL_FINANCE_REPORT_MISSING');
 const value=base(report,'Financial_Performance',cadence,financial.period),data=aggregateExport(financial);
 return {...value,source_versions:{financial_ledger:sourceVersion},source_systems:[...new Set([...value.source_systems as string[],...data.source_systems])],reconciliation_status:data.reconciliation,metrics:data.metrics,revenue_by_stream:data.revenue_by_stream,cash_bridge:data.cash_bridge,cash_forecast:data.forecast,missing_data:data.missing_data,exceptions:data.exceptions};
}
function initiativeAggregate(raw:unknown){
 const r=initiativeSchema.parse(raw);let title=r.hypothesis;
 if(r.owner)title=title.split(r.owner).join('[responsible person omitted]');
 title=title.replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g,'[contact omitted]').replace(/\+?\d[\d ().-]{8,}\d/g,'[number omitted]');
 return {initiative_id:r.id,title,pillar:r.pillar,status:r.status,approval_status:r.approval_status??'unknown',implementation_start:r.start,implementation_end:r.end,baseline:r.baseline,measurement_period:r.comparison,primary_metric:r.primary_metric,recorded_cost_cents:r.cost_cents,actual_verified_cost_cents:null,actual_verified_result:null,evidence_quality:r.evidence_quality,missing_fields:['owner_role','verified_cost','verified_result',...(!r.start?['implementation_date']:[]),...(!r.comparison?['measurement_period']:[])],note:'Recorded costs/statuses are not independently verified costs, causal results or authorization to execute.'};
}
export async function deliveryPayloads(admin:SupabaseClient,report:Report):Promise<Payload[]>{
 const kind=report.report_type;
 if(kind==='daily_financial'){
  const values=[finance(report)],closed=shiftDay(dateKey(report.as_of),-1),snapshot=await loadFinanceRevision(admin),mtd={start:periodFor('monthly',closed).start,end:closed};
  values.push(finance(report,'mtd',financialReport(snapshot.dataset,mtd,report.as_of),snapshot.content_hash));
  values.push(finance(report,'monthly',financialReport(snapshot.dataset,lastClosedPeriod('monthly',new Date(report.as_of)),report.as_of),snapshot.content_hash));
  return values;
 }
 if(kind==='daily_operational')return [operational(report)];
 if(kind==='weekly_initiatives'){
  const result=await admin.from('ceo_initiatives').select('initiative').order('updated_at').limit(501);
  if(result.error||!result.data||result.data.length>500)throw new DriveFailure('INITIATIVE_SOURCE_INCOMPLETE');
  return [{...base(report,'Initiative_Tracker','weekly_observation'),initiative_records:result.data.map(r=>initiativeAggregate(r.initiative as Initiative)),registered_record_count:result.data.length,missing_data:result.data.length?['Unconfirmed fields remain null; no causal success or verified costs inferred.']:['Actual initiative register has no records; this does not prove the business has no initiatives.']}];
 }
 const name=kind==='weekly_business'?'Weekly_Business_Review':kind==='monthly_business'?'Monthly_Business_Review':kind==='quarterly_business'?'Quarterly_Business_Review':kind==='monthly_expansion'?'Expansion_Readiness':kind==='annual_planning'?'Annual_Strategic_Planning':'Annual_Business_Review';
 return [operational(report),finance(report),{...base(report,name),metrics:report.metrics.map(safeMetric),unresolved_exception_count:report.exceptions.length,financial_close_status:report.financial_ledger?.report.reconciliation??'unavailable',expansion_conclusion:kind==='monthly_expansion'?'provisional; financial evidence insufficient':undefined}];
}
export async function commitPayloads(client:PrivateDriveClient,payloads:Payload[],beforeIndexCommit:()=>Promise<void>){
 await client.verifyDestination();const current=await client.readText(client.settings.indexId,INDEX_RECOVERY_BYTES);
 let index:Index;try{index=JSON.parse(current.text);}catch{throw new DriveFailure('DRIVE_INDEX_INVALID');}
 if(!index.latest||!Array.isArray(index.history)||typeof index.synthetic!=='boolean')throw new DriveFailure('DRIVE_INDEX_INVALID');
 if(payloads.some(p=>p.synthetic!==index.synthetic))throw new DriveFailure('SYNTHETIC_ACTUAL_MIXING_DENIED');
 let changed=Buffer.byteLength(current.text)>256000;
 const added:Entry[]=[];
 const guard=async()=>{await beforeIndexCommit();if((await client.readText(client.settings.indexId,INDEX_RECOVERY_BYTES)).text!==current.text)throw new DriveFailure('DRIVE_INDEX_CONFLICT',true);};
 if(!index.storage_policy&&index.history.length){
  await beforeIndexCommit();
  if((await client.readText(client.settings.indexId,INDEX_RECOVERY_BYTES)).text!==current.text)throw new DriveFailure('DRIVE_INDEX_CONFLICT',true);
  index.legacy_history_archive=await archiveLegacyCatalog(client,index.history,index.synthetic);changed=true;
 }
 for(const p of payloads){
  const key=p.report_type+'/'+p.cadence,issued=index.latest[key];
  const issuedBytesMatch=issued?.files.some(f=>f.format==='json'&&f.sha256===createHash('sha256').update(JSON.stringify(p,null,2)+'\n').digest('hex'));
  // Legacy in-memory hashes can include undefined fields omitted on the wire.
  // Identical issued bytes retain their original revision/hash on migration.
  const sourceHash=issuedBytesMatch?issued.source_hash:digest(p);
  const previous=await findHistoricalEntry(client,index,key,p.reporting_period);
  if(previous?.source_hash===sourceHash&&index.latest[key]?.storage_mode==='persistent_latest_v1')continue;
  const contentHash=issuedBytesMatch&&typeof issued.content_hash==='string'?issued.content_hash:reportContentHash(p);
  // Compare only the newest revision of this exact period. Comparing any older
  // revision would incorrectly suppress a real A -> B -> A correction.
  if(previous?.content_hash===contentHash&&index.latest[key]?.storage_mode==='persistent_latest_v1'){
   const latest=index.latest[key];
   if(latest?.source_hash===previous.source_hash&&p.generation_timestamp>String(latest.last_checked_at??latest.generated_at)){
    // Immutable files/history retain original timestamps and checksums. Current
    // validation is separate; it never claims a newer source fetch than supplied.
    index.latest[key]={...latest,last_checked_at:p.generation_timestamp,latest_validation:{generation_timestamp:p.generation_timestamp,data_freshness:p.data_freshness,delivery_deadline_at:p.delivery_deadline_at}};
    changed=true;
   }
   continue;
  }
  await beforeIndexCommit();
  if((await client.readText(client.settings.indexId,INDEX_RECOVERY_BYTES)).text!==current.text)throw new DriveFailure('DRIVE_INDEX_CONFLICT',true);
  const archive=await archiveSnapshot(client,p);
  // Archive every revision before updating a mutable Latest file. Historical
  // entries point only to the append-only snapshot, never the mutable file.
  const files:FileLink[]=[];
  const entry:Entry={report_type:p.report_type,cadence:p.cadence,period:p.reporting_period,generated_at:p.generation_timestamp,source_hash:sourceHash,content_hash:contentHash,content_hash_version:'lw-report-content-1',last_checked_at:p.generation_timestamp,latest_validation:{generation_timestamp:p.generation_timestamp,data_freshness:p.data_freshness,delivery_deadline_at:p.delivery_deadline_at},classification:p.report_classification,status:p.report_status,synthetic:p.synthetic,publication_status:'published_private_drive',archive,reconciliation_status:p.reconciliation_status,data_freshness:p.data_freshness,delivery_verified_at:new Date().toISOString(),delivery_late:typeof p.delivery_deadline_at==='string'?Date.now()>Date.parse(p.delivery_deadline_at):null,files};
  if(!index.history.some(e=>e.source_hash===sourceHash)){index.history.push(entry);added.push(entry);}const old=index.latest[key];
  if(!old||old.period.end<entry.period.end||(old.period.end===entry.period.end&&old.generated_at<=entry.generated_at)){
   await beforeIndexCommit();
   if((await client.readText(client.settings.indexId,INDEX_RECOVERY_BYTES)).text!==current.text)throw new DriveFailure('DRIVE_INDEX_CONFLICT',true);
   const latest=await publishLatest(client,p);
   index.latest[key]={...entry,storage_mode:'persistent_latest_v1',files:[{format:'json',...latest,drive_file_id:latest.id,drive_url:latest.url}],drive_file_url:latest.url};
   // Migration copies the issued bytes, not a new source observation. Retain
   // any newer validation already attached to the same report content.
   if(old&&(issuedBytesMatch||old.source_hash===sourceHash||old.content_hash===contentHash)&&String(old.last_checked_at??old.generated_at)>p.generation_timestamp){
    index.latest[key].last_checked_at=old.last_checked_at;
    index.latest[key].latest_validation=old.latest_validation;
   }
  }
  changed=true;
 }
 if(changed){
  await beforeIndexCommit();
  index.storage_policy='persistent_latest_v1; append-only structured archives; legacy history and files retained';
  index.publication_status='published_private_drive';index.index_updated_at=new Date().toISOString();index.generation_timestamp=index.index_updated_at;index.data_freshness={index_refreshed_at:index.index_updated_at,expected_closed_business_date:shiftDay(dateKey(new Date()),-1),source_details_in_reports:true};
  // The index is a current catalog; immutable report entries retain their own periods and generation times.
  const closed=shiftDay(dateKey(index.index_updated_at as string),-1);
  index.reporting_period={start:closed,end:closed};index.generated_at=index.index_updated_at;index.run_id='hosted-index-'+index.index_updated_at;
  index.source_systems=['Approved hosted reporting publisher; individual source systems are recorded in each report.'];
  index.missing_data=['Financial and operational source limitations remain as documented in each report.'];
  index.known_limitations=['Financial results remain partial/unreconciled; missing values are not zero.','Latest entries may cover different periods; verify each report period, source freshness and limitations.','Unchanged report files retain original generation timestamps. latest_validation records a separate observation, including source freshness, not a new report or financial close.','Private publication does not confirm scheduled Business task execution.'];
  index.retrieval_rule='Resolve exact report_type/cadence and reporting period; verify actual classification, synthetic false and JSON SHA-256. When latest_validation exists, inspect its source fetched_at, complete/stale flags and date coverage alongside the immutable report; last_checked_at alone does not prove freshness. Retain original generation times, historical revisions and null/missing values. Latest JSON files update in place. If a file hash differs, reread this stable index once; otherwise resolve entry.archive by file ID and snapshot_id, verify the SHA-256 of snapshot.json (exact UTF-8 bytes), and use that exact period/revision. With history_storage=lw-index-history-1, history is only a bounded recent routing cache. Full original history metadata and all revisions are in history_catalogs: select keys and period bounds, fetch id/url, take entries.slice(0,entry_count), and verify SHA-256 of JSON.stringify(that prefix) against ref.sha256. The entire mutable catalog file checksum is not the committed prefix checksum. Resolve exact historical entries from these verified catalogs before using archive/legacy links. Never substitute another period. Legacy history files remain valid.';
  index.publication={state:'published_private_drive',current_writer:'approved_server_publisher',verified_upload_and_readback:true};
  await storeIndexHistory(client,index,added,guard);
  const markdown=['# '+(index.synthetic?'SYNTHETIC — ':'')+'Report Index','',String(index.index_updated_at)+' · '+(index.synthetic?'synthetic test only':'actual / provisional; missing data is not zero'),'', '| Report | Period | Private files | Validation | Reconciliation | Archive |','|---|---|---|---|---|---|',...Object.entries(index.latest).map(([key,e])=>`| ${key} | ${e.period.start} ~ ${e.period.end} | ${e.files.map(f=>`[${f.format}](${f.url??f.drive_url})`).join(' · ')} | ${e.last_checked_at??e.generated_at} | ${e.reconciliation_status??'See report'} | ${e.archive?`[snapshots](${(e.archive as {url:string}).url})`:'Legacy history'} |`),'','Full historical metadata and revisions are preserved in the verified history_catalogs referenced by the JSON index; history may be a bounded recent cache. Latest files update in place; legacy historical files are preserved.'].join('\n');
  await client.replaceMarkdownIndex(markdown+'\n');
  await guard();
  await client.replaceIndex(JSON.stringify(index)+'\n',current.etag,current.text);
 }
 return {changed,history_entries:index.history_entry_count??index.history.length};
}
export async function publishPendingReports(admin:SupabaseClient,client?:PrivateDriveClient){
 if(!client&&process.env.CEO_REPORT_DRIVE_ENABLED!=='true')return {enabled:false,published:0};
 client??=new PrivateDriveClient(driveSettings());
 const result=await admin.rpc('ceo_pending_publications',{p_limit:10,p_report_version:REPORT_VERSION});
 if(result.error||!Array.isArray(result.data))throw new DriveFailure('DELIVERY_SNAPSHOT_INVENTORY_INCOMPLETE');
 const rows=(result.data as Snapshot[]).filter(r=>r.report.report_version===REPORT_VERSION).sort((a,b)=>Number(!a.report.report_type?.startsWith('daily_'))-Number(!b.report.report_type?.startsWith('daily_')));
 let published=0;
 for(const row of rows){
  if(published>=2)break;
  const key='delivery:'+digest({key:row.run_key,revision:row.revision,report:row.report}),token=randomUUID();
  const claim=await admin.rpc('ceo_claim_run',{p_key:key,p_token:token,p_force:false});
  if(claim.error)throw new DriveFailure('DELIVERY_LEASE_UNAVAILABLE');if(!claim.data)continue;
  try{
   await commitPayloads(client,await deliveryPayloads(admin,row.report),async()=>{
    const lease=await admin.from('ceo_report_runs').select('token,status,lease_until').eq('run_key',key).single();
    if(lease.error||lease.data?.token!==token||lease.data.status!=='running'||Date.parse(lease.data.lease_until)<=Date.now())throw new DriveFailure('DELIVERY_LEASE_EXPIRED');
    const latest=await admin.from('ceo_report_snapshots').select('revision').eq('run_key',row.run_key).single();
    if(latest.error||latest.data?.revision!==row.revision)throw new DriveFailure('SOURCE_REPORT_CHANGED',true);
   });
   const completed=await admin.rpc('ceo_finish_delivery',{p_key:key,p_token:token,p_source_key:row.run_key,p_source_revision:row.revision});if(completed.error||!completed.data)throw new DriveFailure('DELIVERY_LEASE_EXPIRED');published++;
 }catch(error){console.warn({event:'executive_private_delivery_failed',code:error instanceof DriveFailure?error.code:'UNEXPECTED_DELIVERY_FAILURE'});await admin.rpc('ceo_fail_run',{p_key:key,p_token:token});throw new DriveFailure('PRIVATE_REPORT_DELIVERY_FAILED',true);}
 }
 return {enabled:true,published};
}
