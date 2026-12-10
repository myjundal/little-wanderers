import { createHash } from 'node:crypto';
import { financeDatasetSchema, type FinanceDataset, type Journal } from '@/lib/ceo/finance/model';
export function stableJson(value:unknown):string {
  if(Array.isArray(value))return `[${value.map(stableJson).join(',')}]`;
  if(value&&typeof value==='object')return `{${Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>`${JSON.stringify(k)}:${stableJson(v)}`).join(',')}}`;
  return JSON.stringify(value);
}
export const digest=(value:unknown)=>createHash('sha256').update(stableJson(value)).digest('hex');
export function validateDataset(raw:unknown):FinanceDataset {
  const data=financeDatasetSchema.parse(raw),docs=new Map(data.documents.map(d=>[d.id,d]));
  if(docs.size!==data.documents.length)throw new Error('Duplicate evidence document ID.');
  const ids=new Map<string,Journal>(),economic=new Set<string>(),allocations=new Set<string>();
  const reference=(ref:string)=>{if(!docs.has(ref))throw new Error('Missing evidence document.');};
  for(const j of data.journals){
    if(ids.has(j.id)||economic.has(j.economic_key))throw new Error('Duplicate economic event; link source evidence instead of posting twice.');
    j.source_refs.forEach(reference);
    if(j.status==='verified'&&j.source_refs.some(ref=>!docs.get(ref)?.verified))throw new Error('Unverified evidence cannot support a verified journal.');
    if(!j.reversal_of)for(const ref of j.recognition_refs){if(allocations.has(ref))throw new Error('Source allocation recognized more than once.');allocations.add(ref);}
    ids.set(j.id,j);economic.add(j.economic_key);
  }
  const reversed=new Set<string>();
  for(const j of data.journals)if(j.reversal_of){
    const original=ids.get(j.reversal_of);
    if(!original||reversed.has(original.id)||original.reversal_of||j.date<original.date||j.cash_class!==original.cash_class||j.kind!==original.kind)throw new Error('Invalid or repeated reversal.');
    const amounts=(rows:Journal['postings'])=>{const map=new Map<string,bigint>();for(const p of rows){const k=`${p.account}:${p.account_ref}:${p.stream}`;map.set(k,(map.get(k)??BigInt(0))+BigInt(p.cents));}return map;};
    const before=amounts(original.postings),after=amounts(j.postings);
    if(before.size!==after.size||[...before].some(([key,n])=>after.get(key)!==-n))throw new Error('Reversal must exactly negate original postings.');
    reversed.add(original.id);
  }
  const inventory=data.account_inventory;
  if(new Set(inventory.accounts.map(a=>a.id)).size!==inventory.accounts.length)throw new Error('Duplicate financial account alias.');
  if(inventory.verified){if(!inventory.source_ref)throw new Error('Verified account inventory requires evidence.');reference(inventory.source_ref);if(!docs.get(inventory.source_ref)?.verified)throw new Error('Account inventory evidence must be verified.');}
  for(const c of data.coverage){c.source_refs.forEach(reference);if(c.complete&&c.source_refs.some(r=>!docs.get(r)?.verified))throw new Error('Complete coverage requires verified evidence.');}
  const balanceKeys=new Set<string>();
  for(const b of data.balances){const balanceKey=`${b.kind}:${b.account_ref}:${b.as_of}`;if(balanceKeys.has(balanceKey))throw new Error('Duplicate balance for financial account and date.');balanceKeys.add(balanceKey);reference(b.source_ref);if(b.verified&&!docs.get(b.source_ref)?.verified)throw new Error('Verified balance requires verified evidence.');}
  const obligationIds=new Set<string>();
  for(const o of data.obligations){reference(o.source_ref);if(obligationIds.has(o.id))throw new Error('Duplicate obligation.');obligationIds.add(o.id);if(o.verified&&!docs.get(o.source_ref)?.verified)throw new Error('Verified obligation requires verified evidence.');}
  if(inventory.verified)for(const j of data.journals)for(const p of j.postings){if(['cash','gift_liability','party_deferred','membership_deferred','tax_payable','tips_payable'].includes(p.account)&&!inventory.accounts.some(a=>a.id===p.account_ref&&a.kind===p.account))throw new Error('Posted account missing from verified inventory.');}
  if(data.assumptions.approved){if(!data.assumptions.source_ref)throw new Error('Approved assumptions require source evidence.');reference(data.assumptions.source_ref);if(!docs.get(data.assumptions.source_ref)?.verified)throw new Error('Approved assumptions require verified evidence.');}
  return data;
}
/** One economic event across operational, provider and bank evidence. No fuzzy date/amount deduplication. */
export function mergeJournals(existing:Journal[],incoming:Journal[]) {
  const byKey=new Map(existing.map(j=>[j.economic_key,j])),byId=new Map(existing.map(j=>[j.id,j]));
  for(const j of incoming){const prior=byKey.get(j.economic_key);if(prior){if(digest(prior)!==digest(j))throw new Error('Changed event requires explicit reversal and replacement.');continue;}if(byId.has(j.id))throw new Error('Journal ID reused for another economic event.');byKey.set(j.economic_key,j);byId.set(j.id,j);}
  return [...byKey.values()];
}
