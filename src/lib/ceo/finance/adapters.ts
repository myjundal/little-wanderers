import { type Journal } from '@/lib/ceo/finance/model';
/** Explicit source identifiers required. Provider names, family names and amount/time proximity never establish a match. */
const post=(account:Journal['postings'][number]['account'],account_ref:string,cents:number)=>({account,account_ref,cents,stream:null});
export function payrollAccrual(input:{id:string;work_start:string;work_end:string;source_ref:string;gross_cents:number;employee_withholding_cents:number;net_pay_cents:number;employer_tax_cents:number;employer_benefit_cents:number}):Journal {
  const amounts=[input.gross_cents,input.employee_withholding_cents,input.net_pay_cents,input.employer_tax_cents,input.employer_benefit_cents];
  if(amounts.some(n=>!Number.isSafeInteger(n)||n<0)||input.gross_cents!==input.net_pay_cents+input.employee_withholding_cents)throw new Error('Payroll gross/net/withholding do not reconcile.');
  if(input.work_start.slice(0,7)!==input.work_end.slice(0,7)||input.work_start>input.work_end)throw new Error('Cross-month payroll needs an explicit approved work-period allocation.');
  return {id:`payroll:${input.id}`,economic_key:`payroll-accrual:${input.id}`,date:input.work_end,kind:'payroll_accrual',cash_class:'none',status:'proposed',reversal_of:null,source_refs:[input.source_ref],recognition_refs:[`payroll-cost:${input.id}`],postings:[post('wages','payroll',input.gross_cents),post('employer_tax','payroll',input.employer_tax_cents),post('employer_benefits','payroll',input.employer_benefit_cents),post('payroll_payable','payroll',-(input.gross_cents+input.employer_tax_cents+input.employer_benefit_cents))]};
}
export function squareSettlement(input:{id:string;date:string;source_ref:string;cash_account:string;gross_cents:number;fee_cents:number;net_cents:number}):Journal {
  if([input.gross_cents,input.fee_cents,input.net_cents].some(n=>!Number.isSafeInteger(n)||n<0)||input.gross_cents-input.fee_cents!==input.net_cents)throw new Error('Payout gross, fees and bank deposit do not reconcile.');
  return {id:`payout:${input.id}`,economic_key:`square-payout:${input.id}`,date:input.date,kind:'settlement',cash_class:'operating',status:'proposed',source_refs:[input.source_ref],recognition_refs:[`square-fee:${input.id}`],reversal_of:null,postings:[post('cash',input.cash_account,input.net_cents),post('processing_fees','square',input.fee_cents),post('square_clearing','square',-input.gross_cents)]};
}
export function reconcilePayout(input:{net_cents:number;gross_cents:number;fee_cents:number;bank_deposit_cents:number|null;entry_ids:string[];expected_entry_count:number|null}){
  const issues:string[]=[];
  if([input.net_cents,input.gross_cents,input.fee_cents].some(n=>!Number.isSafeInteger(n)))throw new Error('Invalid payout amount.');
  if(new Set(input.entry_ids).size!==input.entry_ids.length)issues.push('DUPLICATE_PAYOUT_ENTRY');
  if(input.expected_entry_count===null||input.entry_ids.length!==input.expected_entry_count)issues.push('PAYOUT_ENTRY_COVERAGE_UNKNOWN');
  if(input.gross_cents-input.fee_cents!==input.net_cents)issues.push('PAYOUT_ALLOCATION_MISMATCH');
  if(input.bank_deposit_cents===null)issues.push('BANK_DEPOSIT_UNAVAILABLE');
  else if(input.bank_deposit_cents!==input.net_cents)issues.push('BANK_DEPOSIT_MISMATCH');
  return {verified:!issues.length,issues};
}
