// Offline projection only: no provider calls, source writes or report publication.
// node scripts/ceo/compact-report-input.mjs index.json key start end report.json
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';

export function compactIndex(index){
 if(!index||index.report_type!=='Report_Index'||index.synthetic!==false||index.report_classification!=='actual'||!index.latest||!Array.isArray(index.history))throw Error('INVALID_ACTUAL_INDEX');
 const {history,...current}=index;
 return {...current,history_entries:index.history_entry_count??history.length,history_location:index.history_storage==='lw-index-history-1'?'Verified history_catalogs; history is a bounded recent cache':'Canonical Report_Index.json; history unchanged'};
}

export function historicalEntry(index,key,period,catalogFiles={}){
 const matches=e=>e.report_type+'/'+e.cadence===key&&e.period?.start===period.start&&e.period?.end===period.end;
 let entries=index.history.filter(matches);
 for(const ref of index.history_catalogs??[]){
  if(!ref.keys.includes(key)||period.start<ref.period_start||period.end>ref.period_end)continue;
  const bytes=catalogFiles[ref.id];if(!bytes)continue;
  const catalog=JSON.parse(bytes.toString('utf8'));
  if(catalog.synthetic!==false||catalog.schema_version!==ref.format||!Array.isArray(catalog.entries)||!Number.isSafeInteger(ref.entry_count)||ref.entry_count<1||catalog.entries.length<ref.entry_count)throw Error('HISTORY_CATALOG_INVALID');
  const prefix=catalog.entries.slice(0,ref.entry_count);
  if(createHash('sha256').update(JSON.stringify(prefix)).digest('hex')!==ref.sha256)throw Error('HISTORY_CATALOG_CHECKSUM_MISMATCH');
  entries=entries.concat(prefix.filter(matches));
 }
 return entries.reduce((best,e)=>!best||e.generated_at>=best.generated_at?e:best,undefined);
}

export function validatedReportInput(index,key,period,bytes,archiveBytes,catalogFiles={}){
 compactIndex(index);
 const current=index.latest[key];
 const entry=current?.period?.start===period.start&&current?.period?.end===period.end?current:historicalEntry(index,key,period,catalogFiles);
 if(!entry||entry.period?.start!==period.start||entry.period?.end!==period.end)throw Error('EXACT_PERIOD_UNAVAILABLE');
 let file=entry.files?.find(f=>f.format==='json');
 if((!file||createHash('sha256').update(bytes).digest('hex')!==file.sha256)&&entry.archive){
  const archive=JSON.parse((archiveBytes??bytes).toString('utf8')),ref=entry.archive;
  if(archive.schema_version!=='lw-report-archive-1'||archive.report_key!==key||archive.synthetic!==false||!Array.isArray(archive.snapshots))throw Error('ARCHIVE_IDENTITY_MISMATCH');
  const matches=archive.snapshots.filter(s=>s.snapshot_id===ref.snapshot_id);
  if(matches.length!==1||typeof matches[0].json!=='string'||matches[0].sha256!==ref.sha256||ref.snapshot_id!==ref.sha256)throw Error('ARCHIVE_SNAPSHOT_MISMATCH');
  bytes=Buffer.from(matches[0].json,'utf8');file={format:'json',id:ref.id,url:ref.url,sha256:ref.sha256,snapshot_id:ref.snapshot_id};
 }
 if(!file||!/^[a-f0-9]{64}$/.test(file.sha256)||createHash('sha256').update(bytes).digest('hex')!==file.sha256)throw Error('REPORT_CHECKSUM_MISMATCH');
 const report=JSON.parse(bytes.toString('utf8'));
 if(entry.classification!=='actual'||entry.synthetic!==false||report.report_classification!=='actual'||report.synthetic!==false||key!==report.report_type+'/'+report.cadence||report.reporting_period?.start!==period.start||report.reporting_period?.end!==period.end)throw Error('REPORT_IDENTITY_MISMATCH');
 for(const field of ['generation_timestamp','data_freshness','reconciliation_status','missing_data','known_limitations','metric_definition_version','approved_target_version'])if(!(field in report))throw Error('REPORT_METADATA_MISSING:'+field);
 if(!Number.isFinite(Date.parse(report.generation_timestamp))||!Array.isArray(report.missing_data)||!Array.isArray(report.known_limitations)||!Array.isArray(report.data_freshness?.sources)||!report.data_freshness?.date_coverage)throw Error('REPORT_METADATA_INVALID');
 // Keep every metric and limitation. Compact JSON removes formatting overhead,
 // not financial evidence. A checksum proves identity, not completeness/close.
 return {schema_version:'lw-reporting-input-1',validation:{sha256_verified:true,exact_period_verified:true,financial_close_verified:false,freshness_requires_review:true},index_updated_at:index.index_updated_at,source:{key,period,file,source_hash:entry.source_hash,content_hash:entry.content_hash??null,last_checked_at:entry.last_checked_at??null,latest_validation:entry.latest_validation??null},report};
}

if(typeof process!=='undefined'&&process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const [indexPath,key,start,end,reportPath]=process.argv.slice(2);
 if(!indexPath)throw Error('Expected index.json [key start end report.json]');
 const index=JSON.parse(fs.readFileSync(indexPath,'utf8'));
 if(key&&(!start||!end||!reportPath))throw Error('Exact key, start, end and report.json are required');
 console.log(JSON.stringify(key?validatedReportInput(index,key,{start,end},fs.readFileSync(reportPath)):compactIndex(index)));
}
