import { z } from 'zod';
import { validDate } from '@/lib/ceo/dates';
export const FINANCE_VERSION = 'finance-1.0.0';
export const accountCodes = [
  'cash','square_clearing','receivables','inventory','prepaid','capex',
  'card_payable','loan_principal','gift_liability','party_deferred','membership_deferred','tax_payable','tips_payable','payroll_payable',
  'owner_equity','opening_equity','revenue_admission','revenue_membership','revenue_party','revenue_class','revenue_cafe','revenue_other',
  'cogs','wages','employer_tax','employer_benefits','instructor','rent','nnn','insurance','utilities','processing_fees','software','repairs','maintenance','marketing','depreciation','other_opex','interest','income_tax','other_income',
] as const;
export type Account = typeof accountCodes[number];
export const operatingAccounts: Account[] = ['wages','employer_tax','employer_benefits','instructor','rent','nnn','insurance','utilities','processing_fees','software','repairs','maintenance','marketing','depreciation','other_opex'];
export const sourceKinds = ['square','accounting','bank','credit_card','payroll','loan','manual'] as const;
export const coverageFacets = ['revenue','expenses','payroll','bank','liabilities','inventory','debt'] as const;
const date = z.string().refine(validDate, 'Valid local business date required.');
const key = z.string().regex(/^[A-Za-z0-9:_./-]{1,180}$/);
const cents = z.number().int().safe();
export const evidenceSchema = z.object({ id:key, source:z.enum(sourceKinds), sha256:z.string().regex(/^[a-f0-9]{64}$/), period_start:date, period_end:date, verified:z.boolean(), received_at:z.string().datetime() }).strict().refine(x=>x.period_end>=x.period_start);
export const journalSchema = z.object({
  id:key, economic_key:key, date, kind:z.enum(['opening','capture','recognition','refund','settlement','expense','fee','payroll_accrual','payroll_payment','card_payment','debt_service','owner_transfer','internal_transfer','adjustment']),
  cash_class:z.enum(['operating','debt_principal','debt_interest','capex','owner','financing','tax','internal','none']),
  source_refs:z.array(key).min(1).max(20), recognition_refs:z.array(key).max(100), status:z.enum(['proposed','verified']), reversal_of:key.nullable(),
  postings:z.array(z.object({ account:z.enum(accountCodes), account_ref:key, cents, stream:z.enum(['admission','membership','party','class','cafe','other']).nullable() }).strict()).min(2).max(100),
}).strict().superRefine((j,ctx)=>{
  const sum=j.postings.reduce((s,p)=>s+BigInt(p.cents),BigInt(0));
  if(sum!==BigInt(0))ctx.addIssue({code:'custom',message:'Journal debits and credits must balance.'});
  if(j.postings.every(p=>p.cents===0))ctx.addIssue({code:'custom',message:'Empty journals are not evidence of zero activity.'});
  if(!j.reversal_of && j.postings.some(p=>p.account.startsWith('revenue_')||['cogs','wages','employer_tax','employer_benefits','instructor','rent','nnn','insurance','utilities','processing_fees','software','repairs','maintenance','marketing','depreciation','other_opex','interest','income_tax','other_income'].includes(p.account)) && !j.recognition_refs.length)ctx.addIssue({code:'custom',message:'Recognition requires a stable source allocation identity.'});
  const cash=j.postings.filter(p=>p.account==='cash').reduce((s,p)=>s+BigInt(p.cents),BigInt(0));
  if(cash!==BigInt(0)&&j.cash_class==='none')ctx.addIssue({code:'custom',message:'Cash movement requires an explicit cash-flow class.'});
  if(j.kind==='internal_transfer'&&cash!==BigInt(0))ctx.addIssue({code:'custom',message:'Internal transfers must conserve total cash.'});
  if(j.kind==='card_payment'&&j.postings.some(p=>!['cash','card_payable'].includes(p.account)))ctx.addIssue({code:'custom',message:'Card payments settle liabilities; expenses need separate purchase evidence.'});
  if(j.kind==='capture'&&j.postings.some(p=>p.account.startsWith('revenue_')))ctx.addIssue({code:'custom',message:'Collections and earning require separate events.'});
  if(j.kind==='recognition'&&j.postings.some(p=>['cash','square_clearing'].includes(p.account)))ctx.addIssue({code:'custom',message:'Earning must not create a second payment capture.'});
  if(j.kind==='payroll_payment'&&j.postings.some(p=>!['cash','payroll_payable'].includes(p.account)))ctx.addIssue({code:'custom',message:'Payroll cash settlement cannot recognize wage expense twice.'});
  if(j.kind==='debt_service'&&!['debt_principal','debt_interest'].includes(j.cash_class))ctx.addIssue({code:'custom',message:'Debt service requires principal or interest cash classification.'});
  if(j.kind==='debt_service'&&j.postings.some(p=>!['cash',j.cash_class==='debt_principal'?'loan_principal':'interest'].includes(p.account)))ctx.addIssue({code:'custom',message:'Principal and interest cash flows require separate allocations.'});
  if(j.kind==='internal_transfer'&&j.postings.some(p=>p.account!=='cash'))ctx.addIssue({code:'custom',message:'Internal cash transfers cannot create income or expense.'});
  if(j.kind==='settlement'&&j.postings.some(p=>!['cash','square_clearing','processing_fees'].includes(p.account)))ctx.addIssue({code:'custom',message:'Square settlements cannot create revenue.'});
});
export const coverageSchema=z.object({facet:z.enum(coverageFacets),start:date,end:date,complete:z.boolean(),source_refs:z.array(key).min(1)}).strict().refine(x=>x.end>=x.start);
export const balanceSchema=z.object({kind:z.enum(['cash','restricted_cash','credit_limit','credit_used','debt','gift_liability','party_deferred','membership_deferred','tax_payable','tips_payable']),account_ref:key,as_of:date,amount_cents:cents.nullable(),verified:z.boolean(),source_ref:key}).strict();
export const obligationSchema=z.object({id:key,due:date,amount_cents:cents.nonnegative().nullable(),kind:z.enum(['operating','payroll','debt','tax','capex','card_payment']),status:z.enum(['outstanding','paid','cancelled']),source_ref:key,verified:z.boolean()}).strict();
export const forecastWeekSchema=z.object({inflows_cents:cents.nonnegative().nullable(),baseline_outflows_cents:cents.nonnegative().nullable(),downside_inflows_cents:cents.nonnegative().nullable(),downside_baseline_outflows_cents:cents.nonnegative().nullable()}).strict();
export const financeDatasetSchema=z.object({schema_version:z.literal(FINANCE_VERSION),documents:z.array(evidenceSchema).max(5000),account_inventory:z.object({verified:z.boolean(),source_ref:key.nullable(),accounts:z.array(z.object({id:key,kind:z.enum(['cash','credit','loan','gift_liability','party_deferred','membership_deferred','tax_payable','tips_payable'])}).strict()).max(200)}).strict(),journals:z.array(journalSchema).max(20000),coverage:z.array(coverageSchema).max(5000),balances:z.array(balanceSchema).max(500),obligations:z.array(obligationSchema).max(1000),assumptions:z.object({approved:z.boolean(),outflows_exclude_listed_obligations:z.literal(true),source_ref:key.nullable(),fixed_monthly_cents:cents.nonnegative().nullable(),variable_cost_bps:z.number().int().min(0).max(9999).nullable(),forecast_start:date.nullable(),forecast:z.array(forecastWeekSchema).max(13),profitability_deadline:date.nullable(),monthly_profit_forecast:z.array(z.object({month:date,operating_profit_cents:cents.nullable()}).strict()).max(24)}).strict()}).strict();
export type Journal=z.infer<typeof journalSchema>;
export type FinanceDataset=z.infer<typeof financeDatasetSchema>;
export type FinancialLine={id:string;value:number|null;observed:number|null;unit:'cents'|'percent'|'weeks';quality:'verified'|'provisional'|'estimated'|'unavailable';reason:string};
export type FinancialReport={schema_version:string;period:{start:string;end:string};as_of:string;timezone:'America/New_York';source_systems:string[];latest_evidence_received_at:string|null;reconciliation:'verified'|'provisional';lines:FinancialLine[];revenue_by_stream:{stream:string;value:number|null;observed:number|null}[];cash_bridge:{class:string;amount_cents:number|null}[];forecast:{week:number;start:string;end:string;opening_cents:number|null;inflows_cents:number|null;outflows_cents:number|null;base_closing_cents:number|null;downside_closing_cents:number|null;obligation_count:number|null}[];issues:{code:string;count:number}[];coverage:{facet:string;complete:boolean}[];profitability:{deadline:string|null;actual_month_profit_cents:number|null;approved_target_month_forecast_cents:number|null;status:'achieved'|'forecast_positive'|'forecast_negative'|'unavailable'};lineage:{verified_documents:number;accepted_journals:number;proposed_journals:number};limitations:string[]};
