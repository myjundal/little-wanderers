import type {SupabaseClient} from '@supabase/supabase-js';
import {validateDataset,digest} from '@/lib/ceo/finance/ledger';
import {FINANCE_VERSION,type FinanceDataset} from '@/lib/ceo/finance/model';
export function emptyDataset():FinanceDataset{return {schema_version:FINANCE_VERSION,documents:[],account_inventory:{verified:false,source_ref:null,accounts:[]},journals:[],coverage:[],balances:[],obligations:[],assumptions:{approved:false,outflows_exclude_listed_obligations:true,source_ref:null,fixed_monthly_cents:null,variable_cost_bps:null,forecast_start:null,forecast:[],profitability_deadline:null,monthly_profit_forecast:[]}};}
export async function loadFinanceRevision(admin:SupabaseClient,revision?:number){
 let query=admin.from('ceo_finance_revisions').select('revision,content_hash,dataset,created_at');
 if(revision!==undefined)query=query.eq('revision',revision);
 const {data,error}=await query.order('revision',{ascending:false}).limit(1).maybeSingle();
 if(error)throw new Error('Private financial ledger unavailable.');
 if(!data){if(revision!==undefined)throw new Error('Financial revision unavailable.');return {revision:0,content_hash:null,dataset:emptyDataset(),created_at:null};}
 return {...data,dataset:validateDataset(data.dataset)} as {revision:number;content_hash:string|null;dataset:FinanceDataset;created_at:string|null};
}
export async function saveFinanceRevision(admin:SupabaseClient,raw:unknown,parentHash:string|null){
 const dataset=validateDataset(raw),hash=digest(dataset);
 const {data,error}=await admin.rpc('ceo_save_finance_revision',{p_parent_hash:parentHash,p_hash:hash,p_dataset:dataset});
 if(error)throw new Error('Financial import conflicted or attempted to change verified evidence. Refresh and use a reversal for corrections.');
 return {revision:Number(data),content_hash:hash};
}
