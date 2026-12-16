import {digest} from '@/lib/ceo/finance/ledger';

/** Only observation clocks are excluded. Evidence dates, coverage, stale/complete
 * flags, nulls, definitions, approval and reconciliation remain content. */
export function reportContentHash(payload:Record<string,unknown>) {
 const content={...payload};
 delete content.generation_timestamp;
 // Delivery deadlines belong to the originating package (daily/monthly/etc.),
 // not the financial period. They remain in latest_validation and original files.
 delete content.delivery_deadline_at;
 if(content.data_freshness&&typeof content.data_freshness==='object'){
  const freshness={...content.data_freshness as Record<string,unknown>};
  // Preserve absent/invalid timestamps: a newly available source is a change.
  const observed=(value:unknown)=>typeof value==='string'&&Number.isFinite(Date.parse(value))?'observed_timestamp':value;
  freshness.closed_business_date=observed(freshness.closed_business_date);
  if(Array.isArray(freshness.sources))freshness.sources=freshness.sources.map(source=>{
   if(!source||typeof source!=='object')return source;
   const row={...source};
   if('fetched_at' in row)row.fetched_at=observed(row.fetched_at);
   return row;
  });
  content.data_freshness=freshness;
 }
 return digest({version:'lw-report-content-1',content});
}
