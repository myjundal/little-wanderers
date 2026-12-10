import test from 'node:test';
import assert from 'node:assert/strict';
import {loadSquareModules} from '../../helpers/admission-pos-harness.mjs';
import {sampleDataset,period,asOf} from './fixtures.mjs';
const {load}=loadSquareModules(),{validateDataset,mergeJournals}=load('src/lib/ceo/finance/ledger.ts'),{financialReport}=load('src/lib/ceo/finance/report.ts'),{emptyDataset}=load('src/lib/ceo/finance/store.ts');
const val=(r,id)=>r.lines.find(l=>l.id===id).value;
test('earned sales, refunds, gifts, party advances, settlements and owner funding stay separate',()=>{
 const r=financialReport(sampleDataset(),period,asOf);
 assert.equal(val(r,'EARNED_REVENUE'),11000);assert.equal(val(r,'GIFT_LIABILITY'),3000);assert.equal(val(r,'PARTY_DEFERRED'),15000);
 assert.equal(val(r,'CASH_COLLECTIONS'),30700);assert.equal(val(r,'REFUNDS_ISSUED'),1070);assert.equal(val(r,'NET_CUSTOMER_COLLECTIONS'),29630);
 assert.equal(val(r,'OPERATING_PROFIT'),-2200);assert.equal(val(r,'NET_PROFIT'),-2700);assert.equal(val(r,'CASH_AFTER_DEBT'),13200);
 assert.equal(val(r,'PAYROLL_GROSS'),6000);assert.equal(val(r,'PAYROLL_EMPLOYER'),1000);assert.equal(val(r,'PROCESSING_FEES'),1000);
 assert.equal(val(r,'UNRESTRICTED_CASH'),110200);assert.equal(val(r,'AVAILABLE_CREDIT'),48000);assert.equal(r.profitability.status,'unavailable');
});
test('missing sources are unavailable, never a fabricated zero profit or cash balance',()=>{
 const r=financialReport(emptyDataset(),period,asOf);assert.ok(r.lines.every(l=>l.value===null));assert.equal(val(r,'EARNED_REVENUE'),null);assert.equal(r.reconciliation,'provisional');
 const d=sampleDataset();d.coverage.find(c=>c.facet==='payroll').complete=false;assert.equal(val(financialReport(d,period,asOf),'NET_PROFIT'),null);
});
test('zero activity can be verified only through explicit complete evidence and account inventory',()=>{
 const d=sampleDataset();d.journals=[];d.balances.filter(b=>b.as_of===period.end).forEach(b=>{if(b.kind==='cash')b.amount_cents=100000;else if(['gift_liability','party_deferred','tax_payable','tips_payable'].includes(b.kind))b.amount_cents=0;});
 assert.equal(val(financialReport(d,period,asOf),'EARNED_REVENUE'),0);
});
test('duplicate provider evidence cannot create a second economic event or recognized allocation',()=>{
 const d=sampleDataset();d.journals.push({...d.journals[1],id:'another-id',economic_key:'another-key'});assert.throws(()=>validateDataset(d),/recognized more than once/);
 const original=sampleDataset().journals;assert.equal(mergeJournals(original,[original[0]]).length,original.length);
 assert.throws(()=>mergeJournals(original,[{...original[0],date:'2099-04-16'}]),/reversal/);
});
test('unbalanced, unsafe and unreconciled payroll journals are rejected',()=>{
 const d=sampleDataset();d.journals[0].postings[0].cents++;assert.throws(()=>validateDataset(d));
 const {payrollAccrual}=load('src/lib/ceo/finance/adapters.ts');
 const input={id:'synthetic',work_start:'2099-04-01',work_end:'2099-04-15',source_ref:'synthetic-doc',gross_cents:10000,employee_withholding_cents:2000,net_pay_cents:8000,employer_tax_cents:900,employer_benefit_cents:100};
 assert.equal(payrollAccrual(input).postings[0].cents,10000);assert.throws(()=>payrollAccrual({...input,net_pay_cents:9000}));assert.throws(()=>payrollAccrual({...input,work_start:'2099-03-25'}),/allocation/);
});
test('reversals exactly negate the original and cannot silently erase history',()=>{
 const d=sampleDataset(),original=d.journals[1];d.journals.push({...original,id:'reverse',economic_key:'reverse',reversal_of:original.id,recognition_refs:[],postings:original.postings.map(p=>({...p,cents:-p.cents}))});assert.doesNotThrow(()=>validateDataset(d));
 d.journals.at(-1).postings[0].cents--;assert.throws(()=>validateDataset(d));
});
test('bank balance disagreement invalidates cash flow without disguising observed movement',()=>{
 const d=sampleDataset();d.balances.find(b=>b.kind==='cash'&&b.as_of===period.end).amount_cents++;
 const r=financialReport(d,period,asOf);assert.equal(val(r,'CASH_AFTER_DEBT'),null);assert.ok(r.issues.some(i=>i.code==='BANK_CASH_BRIDGE_UNRECONCILED'));
});
test('stale, missing, duplicate or incomplete account balances cannot be available cash or credit',()=>{
 const d=sampleDataset();d.account_inventory.accounts.push({id:'second-bank',kind:'cash'});assert.equal(val(financialReport(d,period,asOf),'UNRESTRICTED_CASH'),null);
 const s=sampleDataset();assert.equal(val(financialReport(s,period,'2099-05-15T13:00:00Z'),'AVAILABLE_CREDIT'),null);
 s.balances.push(s.balances[0]);assert.throws(()=>validateDataset(s),/Duplicate balance/);
});
test('13-week forecast adds obligations once, propagates unknowns, and marks model estimates',()=>{
 const d=sampleDataset(),r=financialReport(d,period,asOf);assert.equal(r.forecast.length,13);assert.equal(r.forecast[0].outflows_cents,17000);assert.equal(r.forecast[0].base_closing_cents,113200);assert.equal(val(r,'BREAK_EVEN_REVENUE'),66667);
 d.obligations[0].amount_cents=null;const missing=financialReport(d,period,asOf);assert.equal(missing.forecast[0].base_closing_cents,null);assert.equal(missing.forecast[12].base_closing_cents,null);assert.equal(val(missing,'PROJECTED_RUNWAY'),null);
});
test('payout matching requires exact bank evidence and complete entry counts, not amount similarity alone',()=>{
 const {reconcilePayout}=load('src/lib/ceo/finance/adapters.ts'),p={gross_cents:10000,fee_cents:300,net_cents:9700,bank_deposit_cents:null,entry_ids:['a'],expected_entry_count:1};assert.equal(reconcilePayout(p).verified,false);assert.equal(reconcilePayout({...p,bank_deposit_cents:9700}).verified,true);assert.equal(reconcilePayout({...p,bank_deposit_cents:9700,entry_ids:['a','a']}).verified,false);
});
test('a partial target month cannot establish monthly profitability and forecast dates do not shift silently',()=>{
 const d=sampleDataset();d.assumptions.profitability_deadline='2099-04-30';const r=financialReport(d,{start:'2099-04-01',end:'2099-04-20'},asOf);assert.equal(r.profitability.actual_month_profit_cents,null);
 const stale=financialReport(sampleDataset(),period,'2099-05-02T13:00:00Z');assert.equal(stale.forecast[0].inflows_cents,null);assert.equal(val(stale,'PROJECTED_RUNWAY'),null);
 const bad=sampleDataset();bad.journals.find(j=>j.kind==='debt_service').cash_class='operating';assert.throws(()=>validateDataset(bad),/Debt service/);
});
test('business tax remittances reduce sustainable cash after debt service',()=>{
 const d=sampleDataset(),base=d.journals.find(j=>j.kind==='expense');d.journals.push({...base,id:'tax-remit',economic_key:'tax-remit',kind:'adjustment',cash_class:'tax',recognition_refs:[],postings:[{account:'tax_payable',account_ref:'tax',cents:600,stream:null},{account:'cash',account_ref:'bank',cents:-600,stream:null}]});
 d.balances.filter(b=>b.kind==='cash'&&b.as_of>='2099-04-30').forEach(b=>b.amount_cents-=600);d.balances.find(b=>b.kind==='tax_payable'&&b.as_of===period.end).amount_cents-=600;
 assert.equal(val(financialReport(d,period,asOf),'CASH_AFTER_DEBT'),12600);
});
