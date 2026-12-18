import {createHash} from 'node:crypto';
import {PrivateDriveClient,DriveFailure} from '@/lib/ceo/drive-client';

type SnapshotPayload={report_type:string;cadence:string;reporting_period:{start:string;end:string};synthetic:boolean;[key:string]:unknown};
type Snapshot={snapshot_id:string;sha256:string;json:string};
type Archive={schema_version:string;report_key:string;month:string;synthetic:boolean;snapshots:Snapshot[]};
const sha=(text:string)=>createHash('sha256').update(text).digest('hex');
const serialize=(p:SnapshotPayload)=>JSON.stringify(p,null,2)+'\n';
function identity(p:SnapshotPayload){
 if(!/^[A-Za-z0-9_]+$/.test(p.report_type)||!/^[a-z_]+$/.test(p.cadence)||!/^\d{4}-\d{2}-\d{2}$/.test(p.reporting_period.end))throw new DriveFailure('DRIVE_EXPORT_INVALID');
 return p.report_type+'_'+p.cadence;
}
/** Append-only records in bounded consolidated shards. Never edits an old snapshot. */
export async function archiveSnapshot(client:PrivateDriveClient,p:SnapshotPayload){
 const key=p.report_type+'/'+p.cadence,stem=identity(p),month=p.reporting_period.end.slice(0,7),json=serialize(p),snapshot_id=sha(json);
 for(let part=1;part<=1000;part++){
  const name=`LW_History_${stem}_${month}_${part}.json`,found=await client.findNamed(name);
  let archive:Archive={schema_version:'lw-report-archive-1',report_key:key,month,synthetic:p.synthetic,snapshots:[]},old='';
  if(found){
   const meta=await client.metadata(found);
   // replaceText also enforces private ownership before mutation.
   if(meta.mimeType!=='application/json')throw new DriveFailure('DRIVE_ARCHIVE_INVALID');
   old=(await client.readText(found)).text;
   try{archive=JSON.parse(old);}catch{throw new DriveFailure('DRIVE_ARCHIVE_INVALID');}
   if(archive.schema_version!=='lw-report-archive-1'||archive.report_key!==key||archive.month!==month||archive.synthetic!==p.synthetic||!Array.isArray(archive.snapshots))throw new DriveFailure('DRIVE_ARCHIVE_INVALID');
   const seen=new Set<string>();
   for(const s of archive.snapshots){if(sha(s.json)!==s.sha256||s.snapshot_id!==s.sha256||seen.has(s.snapshot_id))throw new DriveFailure('DRIVE_ARCHIVE_CHECKSUM_MISMATCH');seen.add(s.snapshot_id);}
   if(seen.has(snapshot_id)){
    const verified=await client.replaceText(found,old,old);
    return {id:verified.id,url:verified.url,snapshot_id,sha256:snapshot_id,format:'lw-report-archive-1'};
   }
  }
  archive.snapshots.push({snapshot_id,sha256:snapshot_id,json});
  const text=JSON.stringify(archive)+'\n';
  if(Buffer.byteLength(text)>1800000){if(!found)throw new DriveFailure('DRIVE_REPORT_TOO_LARGE');continue;}
  const saved=found?await client.replaceText(found,text,old):await client.uploadImmutable(name,'application/json',text);
  return {id:saved.id,url:saved.url,snapshot_id,sha256:snapshot_id,format:'lw-report-archive-1'};
 }
 throw new DriveFailure('DRIVE_ARCHIVE_CAPACITY');
}
/** Dedicated new file; legacy historical file IDs must never be repurposed. */
export async function publishLatest(client:PrivateDriveClient,p:SnapshotPayload){
 return client.persistentJson(`LW_${identity(p)}_Latest_Report.json`,serialize(p));
}

/** One consolidated catalog preserves every legacy revision and its original links. */
export async function archiveLegacyCatalog(client:PrivateDriveClient,entries:unknown[],synthetic:boolean){
 const name='LW_Legacy_Report_History.json',found=await client.findNamed(name);
 let catalog:{schema_version:string;synthetic:boolean;entries:unknown[]}={schema_version:'lw-legacy-report-catalog-1',synthetic,entries:[]},old='';
 if(found){
  old=(await client.readText(found)).text;
  try{catalog=JSON.parse(old);}catch{throw new DriveFailure('DRIVE_ARCHIVE_INVALID');}
  if(catalog.schema_version!=='lw-legacy-report-catalog-1'||catalog.synthetic!==synthetic||!Array.isArray(catalog.entries))throw new DriveFailure('DRIVE_ARCHIVE_INVALID');
 }
 const seen=new Set(catalog.entries.map(e=>sha(JSON.stringify(e))));
 for(const entry of entries){const h=sha(JSON.stringify(entry));if(!seen.has(h)){catalog.entries.push(entry);seen.add(h);}}
 const text=JSON.stringify(catalog)+'\n';
 const saved=found?await client.replaceText(found,text,old):await client.uploadImmutable(name,'application/json',text);
 return {...saved,entry_count:catalog.entries.length,format:'lw-legacy-report-catalog-1',retention:'Original files, checksums and index history retained unchanged'};
}
