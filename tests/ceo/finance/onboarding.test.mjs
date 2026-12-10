import test from 'node:test';
import assert from 'node:assert/strict';
import {loadSquareModules} from '../../helpers/admission-pos-harness.mjs';
const {load}=loadSquareModules(),{recommendExpense,reconcileExpenses,reviewSummary,reviewDecisionSchema}=load('src/lib/ceo/finance/onboarding.ts');
const row=()=>({id:'row-1',source_ref:'sheet',row_ref:'Payments/2',date:'2099-04-01',amount_cents:2500,description:'Software subscription',merchant_key:'vendor',account_ref:'bank',funding:'business',external_id:'tx-1',linked_payment_ref:'payment-1',receipt_refs:['receipt'],receipt_verified:true,service_start:'2099-04-01',service_end:'2099-04-30',legacy_category:'Equipment'});
const bank=()=>({id:'bank-1',source_ref:'statement',account_ref:'bank',payment_ref:'payment-1',date:'2099-04-02',amount_cents:2500,currency:'USD',verified:true});
const policy=()=>({opening_date:'2099-03-01',approved:true,materiality_cents:100000,approved_rules:[{merchant_key:'vendor',description_exact:'Software subscription',category:'operating',account_ref:'bank',source_ref:'approved-policy'}]});
test('evidence-backed, exact approved matches reconcile without founder review or posting',()=>{
 const items=reconcileExpenses([row()],[bank()],policy());assert.equal(items[0].status,'reconciled');assert.equal(items[0].options.length,0);assert.ok(items[0].source_refs.includes('statement'));assert.equal(reviewSummary(items).accepted_journals,0);
});
test('amount/date proximity and a receipt filename cannot establish payment identity',()=>{
 const r=row();r.linked_payment_ref=null;r.receipt_verified=false;const result=reconcileExpenses([r],[bank()],policy())[0];assert.equal(result.matched_bank_id,null);assert.ok(result.reasons.includes('UNMATCHED_TRANSACTION'));assert.ok(result.reasons.includes('MISSING_VERIFIED_RECEIPT'));
});
test('a bank match cannot settle two expense rows and duplicate identities are review exceptions',()=>{
 const a=row(),b={...row(),id:'row-2'};const items=reconcileExpenses([a,b],[bank()],policy());assert.ok(items.every(i=>i.reasons.includes('POTENTIAL_DUPLICATE')&&i.reasons.includes('BANK_MATCH_REUSED')&&i.matched_bank_id===null));
 assert.throws(()=>reconcileExpenses([a,a],[bank()],policy()),/Duplicate/);
});
test('ambiguous bank references, wrong account and wrong amount fail closed',()=>{
 assert.ok(reconcileExpenses([row()],[bank(),{...bank(),id:'bank-2'}],policy())[0].reasons.includes('AMBIGUOUS_BANK_MATCH'));
 for(const change of [{account_ref:'other'},{amount_cents:2499},{verified:false}])assert.equal(reconcileExpenses([row()],[{...bank(),...change}],policy())[0].status,'exception');
});
test('pre-opening, assets, mixed costs and financing are recommendations, preserving original source',()=>{
 for(const [text,expected] of [['Lease deposit','lease_deposit'],['Insurance','prepaid'],['Construction','capex'],['Electricity deposit + first month','split_required'],['Loan payment','split_required'],['Coffee beans','inventory'],['Owner reimbursement','owner_transfer'],['Loan fee','financing'],['Training','startup']])assert.equal(recommendExpense(text,'2099-01-01','2099-03-01').category,expected);
 const r=row();r.description='Insurance';r.service_end='2100-03-31';const item=reconcileExpenses([r],[bank()],policy())[0];assert.ok(item.reasons.includes('PERIOD_ALLOCATION_REQUIRED'));assert.equal(r.legacy_category,'Equipment');
});
test('unapproved policy, material amounts, owner funding and missing service periods require exceptions',()=>{
 for(const [r,p,code] of [[row(),{...policy(),approved:false},'MATERIALITY_POLICY_UNAPPROVED'],[row(),{...policy(),materiality_cents:2500},'MATERIAL_ADJUSTMENT_REVIEW'],[{...row(),funding:'owner'},policy(),'FUNDING_CLASSIFICATION_REVIEW'],[{...row(),service_start:null},policy(),'SERVICE_PERIOD_UNKNOWN']])assert.ok(reconcileExpenses([r],[bank()],p)[0].reasons.includes(code));
});
test('review fingerprints bind evidence and policy and approval requires explicit evidence',()=>{
 const a=reconcileExpenses([row()],[bank()],policy())[0],b=reconcileExpenses([row()],[bank()],{...policy(),materiality_cents:90000})[0];assert.notEqual(a.fingerprint,b.fingerprint);
 const d={item_id:a.id,fingerprint:a.fingerprint,action:'approve_classification',category:'operating',evidence_refs:[],reason:'Reviewed source'};assert.equal(reviewDecisionSchema.safeParse(d).success,false);assert.equal(reviewDecisionSchema.safeParse({...d,evidence_refs:['receipt']}).success,true);
});
