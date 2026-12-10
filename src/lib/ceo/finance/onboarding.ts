import {z} from 'zod';
import {validDate} from '@/lib/ceo/dates';
import {digest} from '@/lib/ceo/finance/ledger';
export const classifications=['startup','capex','lease_deposit','prepaid','inventory','operating','owner_transfer','financing','split_required','uncertain'] as const;
const key=z.string().regex(/^[A-Za-z0-9:_./-]{1,180}$/);
export const stagedExpenseSchema=z.object({id:key,source_ref:key,row_ref:key,date:z.string().refine(validDate),amount_cents:z.number().int().safe().nonnegative(),description:z.string().max(500),merchant_key:key,account_ref:key,funding:z.enum(['business','owner','unknown']),external_id:key.nullable(),linked_payment_ref:key.nullable(),receipt_refs:z.array(key).max(20),receipt_verified:z.boolean(),service_start:z.string().refine(validDate).nullable(),service_end:z.string().refine(validDate).nullable(),legacy_category:z.string().max(100).nullable()}).strict();
export type StagedExpense=z.infer<typeof stagedExpenseSchema>;
export type Recommendation={category:typeof classifications[number];reason:string;accountant_review:boolean};
export function recommendExpense(description:string,date:string,openingDate:string):Recommendation{
 if(!validDate(date)||!validDate(openingDate))throw Error('Valid business dates required.');
 const text=description.toLowerCase(),pre=date<openingDate;
 if(/deposit.*first month|first month.*deposit|rent,.*coffee|loan payment|principal.*interest/.test(text))return{category:'split_required',reason:'One source row combines different accounting treatments; explicit component allocations required.',accountant_review:true};
 if(/lease deposit|security deposit|electricity deposit/.test(text))return{category:'lease_deposit',reason:'Refundable deposit is an asset, not recurring expense; verify contract.',accountant_review:false};
 if(/insurance|worker.?s comp/.test(text))return{category:'prepaid',reason:'Allocate documented coverage across service months; cash payment is separate.',accountant_review:true};
 if(/construction|architect|building permit|play structure|reception counter|signage|coffee machine|water fountain|fridge|sink|floor|fence/.test(text))return{category:'capex',reason:'Durable equipment or facility work; verify capitalization, in-service date and depreciation policy.',accountant_review:true};
 if(/reimburs|owner contribution|owner funding/.test(text))return{category:'owner_transfer',reason:'Funding/reimbursement is separate from the underlying expense or asset; link original purchase once.',accountant_review:true};
 if(/loan fee|origination|interest|loan advance/.test(text))return{category:'financing',reason:'Separate interest, deferred financing costs and principal using loan evidence.',accountant_review:true};
 if(/coffee order|beans|syrup|milk|powder|pastr|cookie|brownie|cups|straws|inventory/.test(text))return{category:'inventory',reason:'Purchase is inventory/supplies pending consumption and approved COGS treatment.',accountant_review:false};
 if(/trademark|incorporat|annual report|permit|training/.test(text)&&pre)return{category:'startup',reason:'Pre-opening organization/training/intangible activity; management and statutory treatment require policy review.',accountant_review:true};
 if(/rent|nnn|utilit|electricity|subscription|software|cleaning supplies|repairs|maintenance/.test(text))return{category:pre?'startup':'operating',reason:pre?'Pre-opening activity, separate from post-opening performance.':'Recurring operating cost candidate; service period and evidence still required.',accountant_review:pre};
 return{category:'uncertain',reason:'Description alone does not establish accounting treatment.',accountant_review:true};
}
export const bankEvidenceSchema=z.object({id:key,source_ref:key,account_ref:key,payment_ref:key.nullable(),date:z.string().refine(validDate),amount_cents:z.number().int().safe().nonnegative(),currency:z.literal('USD'),verified:z.boolean()}).strict();
export type BankEvidence=z.infer<typeof bankEvidenceSchema>;
export const reviewPolicySchema=z.object({opening_date:z.string().refine(validDate),approved:z.boolean(),materiality_cents:z.number().int().safe().positive().nullable(),approved_rules:z.array(z.object({merchant_key:key,description_exact:z.string().max(500),category:z.enum(classifications),account_ref:key,source_ref:key}).strict()).max(1000)}).strict();
export type ReviewPolicy=z.infer<typeof reviewPolicySchema>;
export type ReviewItem={id:string;source_id:string;source_refs:string[];row_ref:string;date:string;amount_cents:number;funding:StagedExpense['funding'];recommendation:Recommendation;matched_bank_id:string|null;reasons:string[];status:'exception'|'reconciled';options:('approve_classification'|'change_classification'|'request_evidence'|'confirm_duplicate'|'defer')[];fingerprint:string};
/** Exact payment identity + account + USD amount is required. Proximity is only a review hint. No posting occurs here. */
export function reconcileExpenses(raw:unknown[],rawBank:unknown[],rawPolicy:unknown):ReviewItem[]{
 const rows=raw.map(r=>stagedExpenseSchema.parse(r)),bank=rawBank.map(r=>bankEvidenceSchema.parse(r)),policy=reviewPolicySchema.parse(rawPolicy);
 if(new Set(rows.map(r=>r.id)).size!==rows.length||new Set(bank.map(r=>r.id)).size!==bank.length)throw Error('Duplicate source row identity.');
 const matches=new Map<string,string[]>();for(const row of rows){const ids=bank.filter(b=>b.verified&&row.linked_payment_ref!==null&&b.payment_ref===row.linked_payment_ref&&b.account_ref===row.account_ref&&b.amount_cents===row.amount_cents).map(b=>b.id);matches.set(row.id,ids);}
 return rows.map(row=>{
  const reasons:string[]=[],rule=policy.approved?policy.approved_rules.find(r=>r.merchant_key===row.merchant_key&&r.description_exact===row.description&&r.account_ref===row.account_ref):undefined;
  const recommendation=rule?{category:rule.category,reason:'Exact founder-approved classification rule with evidence reference.',accountant_review:false}:recommendExpense(row.description,row.date,policy.opening_date);
  const ids=matches.get(row.id)!;let match=ids.length===1?ids[0]:null;
  if(ids.length>1)reasons.push('AMBIGUOUS_BANK_MATCH');else if(!ids.length)reasons.push('UNMATCHED_TRANSACTION');
  if(match&&rows.some(other=>other.id!==row.id&&matches.get(other.id)?.includes(match!))){reasons.push('BANK_MATCH_REUSED');match=null;}
  const duplicate=rows.filter(other=>other.id!==row.id&&((row.external_id!==null&&row.external_id===other.external_id&&row.account_ref===other.account_ref)||(row.date===other.date&&row.amount_cents===other.amount_cents&&row.merchant_key===other.merchant_key&&(!row.external_id||!other.external_id))));
  if(duplicate.length)reasons.push('POTENTIAL_DUPLICATE');
  if(!row.receipt_verified||!row.receipt_refs.length)reasons.push('MISSING_VERIFIED_RECEIPT');
  if(!rule||['split_required','uncertain','startup','capex','financing'].includes(recommendation.category))reasons.push('CLASSIFICATION_REVIEW');
  if(!row.service_start||!row.service_end||row.service_end<row.service_start)reasons.push('SERVICE_PERIOD_UNKNOWN');
  if(row.funding!=='business')reasons.push('FUNDING_CLASSIFICATION_REVIEW');
  if(policy.materiality_cents===null||!policy.approved)reasons.push('MATERIALITY_POLICY_UNAPPROVED');else if(row.amount_cents>=policy.materiality_cents)reasons.push('MATERIAL_ADJUSTMENT_REVIEW');
  if(recommendation.category==='prepaid'&&(row.service_start?.slice(0,7)!==row.service_end?.slice(0,7)))reasons.push('PERIOD_ALLOCATION_REQUIRED');
  const evidence=bank.find(b=>b.id===match);
  const source_refs=[...new Set([row.source_ref,...row.receipt_refs,...(evidence?[evidence.source_ref]:[]),...(rule?[rule.source_ref]:[])])];
  return{id:`review:${row.id}`,source_id:row.id,source_refs,row_ref:row.row_ref,date:row.date,amount_cents:row.amount_cents,funding:row.funding,recommendation,matched_bank_id:match,reasons:[...new Set(reasons)],status:reasons.length?'exception':'reconciled',options:reasons.length?['approve_classification','change_classification','request_evidence','confirm_duplicate','defer']:[],fingerprint:digest({row,evidence:evidence??null,policy})};
 });
}
export function reviewSummary(items:ReviewItem[]){return{source_rows:items.length,reconciled:items.filter(i=>i.status==='reconciled').length,exceptions:items.filter(i=>i.status==='exception').length,accepted_journals:0,posting_policy:'Reconciliation/classification approval does not create a ledger posting or establish source completeness.'};}
export const reviewDecisionSchema=z.object({item_id:key,fingerprint:z.string().regex(/^[a-f0-9]{64}$/),action:z.enum(['approve_classification','change_classification','request_evidence','confirm_duplicate','defer']),category:z.enum(classifications).nullable(),evidence_refs:z.array(key).max(20),reason:z.string().min(3).max(500)}).strict().superRefine((d,ctx)=>{if(['approve_classification','change_classification','confirm_duplicate'].includes(d.action)&&!d.evidence_refs.length)ctx.addIssue({code:'custom',message:'Approval requires supporting evidence.'});if(['approve_classification','change_classification'].includes(d.action)&&!d.category)ctx.addIssue({code:'custom',message:'Select an accounting classification.'});});
