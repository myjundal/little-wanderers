import {createHash} from 'node:crypto';
import {PrivateDriveClient,DriveFailure} from '@/lib/ceo/drive-client';

type Period={start:string;end:string};
export type HistoryEntry={report_type:string;cadence:string;period:Period;generated_at:string;source_hash:string;[key:string]:unknown};
type CatalogRef={id:string;url:string;format:string;entry_count:number;sha256:string;keys:string[];period_start:string;period_end:string};
export type HistoryIndex={history:HistoryEntry[];synthetic:boolean;history_catalogs?:CatalogRef[];history_storage?:string;history_entry_count?:number;legacy_history_archive?:unknown;[key:string]:unknown};
const VERSION='lw-index-history-1',MAX_CATALOG_BYTES=1400000,MAX_RECENT=64;
export const MAX_INDEX_BYTES=256000,INDEX_RECOVERY_BYTES=8000000;
const json=(value:unknown)=>JSON.stringify(value);
const sha=(value:unknown)=>createHash('sha256').update(json(value)).digest('hex');
const key=(e:HistoryEntry)=>e.report_type+'/'+e.cadence;
const identity=(e:HistoryEntry)=>key(e)+'/'+e.period.start+'/'+e.period.end;
function reference(id:string,url:string,format:string,entries:HistoryEntry[]):CatalogRef{
 return {id,url,format,entry_count:entries.length,sha256:sha(entries),keys:[...new Set(entries.map(key))].sort(),period_start:entries.reduce((d,e)=>d<e.period.start?d:e.period.start,entries[0].period.start),period_end:entries.reduce((d,e)=>d>e.period.end?d:e.period.end,entries[0].period.end)};
}
/** The committed prefix, rather than the mutable file checksum, is authoritative.
 * A staged append may survive an interrupted multi-file publish. */
export function verifiedCatalog(text:string,ref:CatalogRef,synthetic:boolean):HistoryEntry[]{
 let data;try{data=JSON.parse(text);}catch{throw new DriveFailure('DRIVE_HISTORY_CATALOG_INVALID');}
 if(data.synthetic!==synthetic||data.schema_version!==ref.format||!Array.isArray(data.entries)||!Number.isSafeInteger(ref.entry_count)||ref.entry_count<1||data.entries.length<ref.entry_count)throw new DriveFailure('DRIVE_HISTORY_CATALOG_INVALID');
 const entries=data.entries.slice(0,ref.entry_count) as HistoryEntry[];
 if(sha(entries)!==ref.sha256)throw new DriveFailure('DRIVE_HISTORY_CATALOG_CHECKSUM_MISMATCH');
 return entries;
}
export async function findHistoricalEntry(client:PrivateDriveClient,index:HistoryIndex,reportKey:string,period:Period){
 const match=(e:HistoryEntry)=>key(e)===reportKey&&e.period.start===period.start&&e.period.end===period.end;
 const newest=(entries:HistoryEntry[])=>entries.filter(match).reduce<HistoryEntry|undefined>((a,e)=>!a||e.generated_at>=a.generated_at?e:a,undefined);
 const recent=newest(index.history);if(recent)return recent;
 let found:HistoryEntry|undefined;
 for(const ref of index.history_catalogs??[]){
  if(!ref.keys.includes(reportKey)||period.start<ref.period_start||period.end>ref.period_end)continue;
  const entry=newest(verifiedCatalog((await client.readText(ref.id)).text,ref,index.synthetic));
  if(entry&&(!found||entry.generated_at>=found.generated_at))found=entry;
 }
 return found;
}
function compactHistory(entries:HistoryEntry[]){
 const periods=new Map<string,HistoryEntry>();
 for(const e of entries){const old=periods.get(identity(e));if(!old||e.generated_at>=old.generated_at)periods.set(identity(e),e);}
 return [...periods.values()].sort((a,b)=>b.generated_at.localeCompare(a.generated_at)).slice(0,MAX_RECENT).map(e=>{
  const fields=['report_type','cadence','period','generated_at','source_hash','content_hash','content_hash_version','classification','status','synthetic','archive','files'];
  return Object.fromEntries(fields.filter(k=>e[k]!==undefined).map(k=>[k,e[k]])) as HistoryEntry;
 });
}
/** Archive full historical metadata once; keep a bounded recent routing cache.
 * Existing legacy catalogs are reused byte-for-byte where they match. */
export async function storeIndexHistory(client:PrivateDriveClient,index:HistoryIndex,added:HistoryEntry[],guard:()=>Promise<void>){
 if(index.history_storage!==VERSION&&Buffer.byteLength(json(index))<MAX_INDEX_BYTES)return;
 let pending=added;
 if(index.history_storage!==VERSION){
  pending=[...index.history];index.history_catalogs=[];
  const legacy=index.legacy_history_archive as {id?:string;url?:string}|undefined;
  if(legacy?.id&&legacy.url){
   const raw=JSON.parse((await client.readText(legacy.id)).text);
   if(raw.schema_version!=='lw-legacy-report-catalog-1'||raw.synthetic!==index.synthetic||!Array.isArray(raw.entries))throw new DriveFailure('DRIVE_HISTORY_CATALOG_INVALID');
   const old=raw.entries as HistoryEntry[];
   if(old.length&&old.length<=pending.length&&json(pending.slice(0,old.length))===json(old)){
    index.history_catalogs.push(reference(legacy.id,legacy.url,raw.schema_version,old));pending=pending.slice(old.length);
   }
  }
 }
 const refs=index.history_catalogs??=[];
 while(pending.length){
  const tail=refs.at(-1),append=tail?.format===VERSION;
  let entries:HistoryEntry[]=[],old='',fileId:string|undefined;
  if(append){fileId=tail.id;old=(await client.readText(fileId)).text;entries=verifiedCatalog(old,tail,index.synthetic);}
  const body=(values:HistoryEntry[])=>json({schema_version:VERSION,synthetic:index.synthetic,entries:values})+'\n';
  let consumed=0,bytes=Buffer.byteLength(body(entries));
  while(consumed<pending.length){
   const extra=Buffer.byteLength(json(pending[consumed]))+(entries.length?1:0);
   if(bytes+extra>MAX_CATALOG_BYTES)break;
   entries.push(pending[consumed++]);bytes+=extra;
  }
  if(!consumed){
   if(!append)throw new DriveFailure('DRIVE_HISTORY_ENTRY_TOO_LARGE');
   // Start a new shard without reopening a full tail on the next iteration.
   const name=`LW_Index_History_${refs.length+1}.json`,found=await client.findNamed(name);
   const first=pending.shift()!,text=body([first]);if(Buffer.byteLength(text)>MAX_CATALOG_BYTES)throw new DriveFailure('DRIVE_HISTORY_ENTRY_TOO_LARGE');
   await guard();
   const saved=found?await client.replaceText(found,text,(await client.readText(found)).text):await client.uploadImmutable(name,'application/json',text);
   refs.push(reference(saved.id,saved.url,VERSION,[first]));continue;
  }
  if(!fileId){fileId=await client.findNamed(`LW_Index_History_${refs.length+1}.json`);if(fileId)old=(await client.readText(fileId)).text;}
  await guard();
  const text=body(entries),saved=fileId?await client.replaceText(fileId,text,old):await client.uploadImmutable(`LW_Index_History_${refs.length+1}.json`,'application/json',text);
  const ref=reference(saved.id,saved.url,VERSION,entries);if(append)refs[refs.length-1]=ref;else refs.push(ref);
  pending=pending.slice(consumed);
 }
 index.history_entry_count=refs.reduce((n,r)=>n+r.entry_count,0);
 index.history_storage=VERSION;
 index.history=compactHistory(index.history);
 if(Buffer.byteLength(json(index))>MAX_INDEX_BYTES)throw new DriveFailure('DRIVE_INDEX_CAPACITY');
}
