import {squareConfig,squareRequest} from '@/lib/square-client';
import {localMidnight,shiftDay,days,type Period} from '@/lib/ceo/dates';
/** No auth widening or provider mutation. Caller supplies existing approved production read credentials. */
export async function readSquarePayouts(period:Period){
  days(period);const config=squareConfig();if(config.environment!=='production')throw new Error('Production financial evidence requires production read credentials.');
  const payouts:{id:string;status:string;arrival_date:string|null;amount_cents:number|null}[]=[],entries:{payout_id:string;entry_id:string;type:string;gross_cents:number|null;fee_cents:number|null;net_cents:number|null;effective_at:string|null}[]=[];
  const money=(m?:{amount?:number;currency?:string})=>m?.currency==='USD'&&Number.isSafeInteger(m.amount)?m.amount!:null;
  const seen=new Set<string>();let cursor='';
  for(;;){
    const query=new URLSearchParams({location_id:config.locationId,begin_time:localMidnight(period.start),end_time:localMidnight(shiftDay(period.end,1)),...(cursor?{cursor}:{})});
    const result=await squareRequest<{payouts?:{id:string;location_id:string;status:string;arrival_date?:string;amount_money?:{amount?:number;currency?:string}}[];cursor?:string}>(`/v2/payouts?${query}`);
    for(const payout of result.payouts??[]){
      if(payout.location_id!==config.locationId||payouts.some(p=>p.id===payout.id))throw new Error('Payout identity or location mismatch.');
      payouts.push({id:payout.id,status:payout.status,arrival_date:payout.arrival_date??null,amount_cents:money(payout.amount_money)});
      let entryCursor='';const entryCursors=new Set<string>();
      for(;;){
        const page=await squareRequest<{payout_entries?:{id:string;type:string;effective_at?:string;gross_amount_money?:{amount?:number;currency?:string};fee_amount_money?:{amount?:number;currency?:string};net_amount_money?:{amount?:number;currency?:string}}[];cursor?:string}>(`/v2/payouts/${encodeURIComponent(payout.id)}/payout-entries${entryCursor?`?cursor=${encodeURIComponent(entryCursor)}`:''}`);
        for(const e of page.payout_entries??[]){if(entries.some(x=>x.payout_id===payout.id&&x.entry_id===e.id))throw new Error('Duplicate payout entry.');entries.push({payout_id:payout.id,entry_id:e.id,type:e.type,gross_cents:money(e.gross_amount_money),fee_cents:money(e.fee_amount_money),net_cents:money(e.net_amount_money),effective_at:e.effective_at??null});}
        if(!page.cursor)break;if(entryCursors.has(page.cursor)||entryCursors.size>=100)throw new Error('Incomplete payout entry pagination.');entryCursors.add(page.cursor);entryCursor=page.cursor;
      }
    }
    if(!result.cursor)break;if(seen.has(result.cursor)||seen.size>=100)throw new Error('Incomplete payout pagination.');seen.add(result.cursor);cursor=result.cursor;
  }
  return {period,window_basis:'payout_created_at' as const,payouts,entries,read_at:new Date().toISOString(),verified:false,note:'Payout creation-time window only, not a complete service-date or bank-arrival period. Match exact bank deposits and payout-entry types before posting.'};
}
