import { dateKey,days,shiftDay,type Period } from '@/lib/ceo/dates';
import { FINANCE_VERSION,coverageFacets,operatingAccounts,type Account,type FinancialLine,type FinancialReport } from '@/lib/ceo/finance/model';
import { validateDataset } from '@/lib/ceo/finance/ledger';
function exactSum(values:number[]){const total=values.reduce((s,n)=>s+BigInt(n),BigInt(0));if(total>BigInt(Number.MAX_SAFE_INTEGER)||total<BigInt(Number.MIN_SAFE_INTEGER))throw new Error('Financial aggregate exceeds safe integer range.');return Number(total);}
export function financialReport(raw:unknown,period:Period,asOf:string):FinancialReport {
  days(period);const data=validateDataset(raw),date=dateKey(asOf);if(!/^\d{4}-\d{2}-\d{2}T/.test(asOf)||!Number.isFinite(Date.parse(asOf)))throw new Error('Invalid as-of timestamp.');
  if(period.end>=date)throw new Error('Financial report requires a closed business period.');
  const issues:FinancialReport['issues']=[];
  const journals=data.journals.filter(j=>j.date>=period.start&&j.date<=period.end&&j.status==='verified');
  const pending=data.journals.filter(j=>j.date>=period.start&&j.date<=period.end&&j.status!=='verified');
  if(pending.length)issues.push({code:'PROPOSED_JOURNALS_EXCLUDED',count:pending.length});
  const coverage=coverageFacets.map(facet=>({facet,complete:days(period).every(d=>data.coverage.some(c=>c.facet===facet&&c.complete&&c.start<=d&&c.end>=d))}));
  const complete=(...facets:string[])=>!pending.length&&facets.every(f=>coverage.some(c=>c.facet===f&&c.complete));
  for(const c of coverage)if(!c.complete)issues.push({code:`MISSING_${c.facet.toUpperCase()}_COVERAGE`,count:1});
  const sum=(accounts:Account[])=>exactSum(journals.flatMap(j=>j.postings.filter(p=>accounts.includes(p.account)).map(p=>p.cents)));
  const revenueAccounts:Account[]=['revenue_admission','revenue_membership','revenue_party','revenue_class','revenue_cafe','revenue_other'];
  const revenue=-sum(revenueAccounts),cogs=sum(['cogs']),opex=sum(operatingAccounts),interest=sum(['interest']),incomeTax=sum(['income_tax']),otherIncome=-sum(['other_income']);
  const op=exactSum([revenue,-cogs,-opex]),net=exactSum([op,-interest,-incomeTax,otherIncome]);
  const lines:FinancialLine[]=[];
  function add(id:string,observed:number|null,valid:boolean,reason:string,unit:FinancialLine['unit']='cents',quality:FinancialLine['quality']='verified') {if(observed===0)observed=valid?0:null;lines.push({id,value:valid?observed:null,observed,unit,quality:valid&&observed!==null?quality:'unavailable',reason});}
  add('EARNED_REVENUE',revenue,complete('revenue'),'Accrual revenue postings only. Tax/tip/gift/deposit liabilities and settlements are excluded.');
  add('COGS',cogs,complete('inventory','expenses'),'Consumed inventory cost; purchases are not assumed to be COGS.');
  add('GROSS_PROFIT',exactSum([revenue,-cogs]),complete('revenue','inventory','expenses'),'Earned revenue less recognized COGS.');
  add('OPERATING_EXPENSES',opex,complete('expenses','payroll'),'Includes payroll, employer expenses, fees and depreciation; excludes financing, capex and principal.');
  add('OPERATING_PROFIT',op,complete('revenue','inventory','expenses','payroll'),'Gross profit less complete operating expenses.');
  add('NET_PROFIT',net,complete('revenue','inventory','expenses','payroll','debt'),'Operating profit less financing and entity income tax plus other income. Owner personal tax is excluded.');
  add('OPERATING_MARGIN',revenue?100*op/revenue:null,complete('revenue','inventory','expenses','payroll')&&revenue>0,'Operating profit / earned revenue.','percent');
  add('PAYROLL_GROSS',sum(['wages']),complete('payroll'),'Work-period gross wages; not employee net pay or bank debit.');
  add('PAYROLL_EMPLOYER',sum(['employer_tax','employer_benefits']),complete('payroll'),'Employer taxes and benefits only; employee withholding is a liability.');
  add('PROCESSING_FEES',sum(['processing_fees']),complete('expenses'),'Explicit fee evidence, recognized once across payout and expense sources.');
  const cashClass=(kind:string)=>exactSum(journals.filter(j=>j.kind!=='opening'&&j.cash_class===kind).flatMap(j=>j.postings.filter(p=>p.account==='cash').map(p=>p.cents)));
  const cashBridge=['operating','debt_principal','debt_interest','capex','owner','financing','tax','internal'].map(kind=>({class:kind,amount_cents:complete('bank','debt')?cashClass(kind):null}));
  const operatingCash=cashClass('operating'),principal=cashClass('debt_principal'),debtInterest=cashClass('debt_interest');
  const cashAccounts=data.account_inventory.accounts.filter(a=>a.kind==='cash').map(a=>a.id);
  const at=(account:string,on:string)=>data.balances.find(b=>b.kind==='cash'&&b.account_ref===account&&b.as_of===on&&b.verified&&b.amount_cents!==null)?.amount_cents;
  const bridgeVerified=data.account_inventory.verified&&cashAccounts.length>0&&cashAccounts.every(account=>{const opening=at(account,shiftDay(period.start,-1)),closing=at(account,period.end);const movement=exactSum(journals.filter(j=>j.kind!=='opening').flatMap(j=>j.postings.filter(p=>p.account==='cash'&&p.account_ref===account).map(p=>p.cents)));return typeof opening==='number'&&typeof closing==='number'&&exactSum([opening,movement])===closing;});
  if(!bridgeVerified)issues.push({code:'BANK_CASH_BRIDGE_UNRECONCILED',count:1});
  if(!bridgeVerified)cashBridge.forEach(c=>c.amount_cents=null);
  add('CASH_AFTER_DEBT',exactSum([operatingCash,cashClass('tax'),principal,debtInterest]),complete('bank','debt')&&bridgeVerified,'Bank operating and business-tax flows plus principal and debt-interest outflows, each classified once.');
  const collected=exactSum(journals.filter(j=>j.kind==='capture').flatMap(j=>j.postings.filter(p=>['cash','square_clearing'].includes(p.account)).map(p=>p.cents)));
  const refunds=exactSum(journals.filter(j=>j.kind==='refund').flatMap(j=>j.postings.filter(p=>['cash','square_clearing'].includes(p.account)).map(p=>-p.cents)));
  add('REFUNDS_ISSUED',refunds,complete('revenue','bank'),'Actual tender refunds; gift/deposit recognition corrections are not new cash refunds.');
  add('NET_CUSTOMER_COLLECTIONS',collected-refunds,complete('revenue','bank'),'Customer captures less tender refunds; internal settlements excluded.');
  add('CASH_COLLECTIONS',collected,complete('revenue','bank'),'External payment captures, including tax/tips/deposits/gift issuance; settlements are transfers, not new collections.');
  const balances=(kind:string)=>{
    const rows=data.balances.filter(b=>b.kind===kind),byAccount=new Map<string,typeof rows[number]>();
    for(const b of rows)if(b.as_of<=date&&(!byAccount.has(b.account_ref)||b.as_of>byAccount.get(b.account_ref)!.as_of))byAccount.set(b.account_ref,b);
    const required=data.account_inventory.accounts.filter(a=>a.kind===(['cash','restricted_cash'].includes(kind)?'cash':kind==='debt'?'loan':kind.startsWith('credit_')?'credit':kind)).map(a=>a.id).sort();
    const values=[...byAccount.values()];const valid=data.account_inventory.verified&&JSON.stringify([...byAccount.keys()].sort())===JSON.stringify(required)&&values.every(b=>b.verified&&b.amount_cents!==null&&Math.round((Date.parse(date)-Date.parse(b.as_of))/86400000)<=7);
    if(!valid)issues.push({code:`MISSING_OR_STALE_${kind.toUpperCase()}_BALANCE`,count:1});
    return {value:valid?exactSum(values.map(b=>b.amount_cents!)):null,accounts:[...byAccount.keys()].sort(),current:valid&&values.every(b=>b.as_of===date)};
  };
  const cash=balances('cash'),restricted=balances('restricted_cash'),limit=balances('credit_limit'),used=balances('credit_used'),debt=balances('debt');
  for(const kind of ['gift_liability','party_deferred','membership_deferred','tax_payable','tips_payable'] as const){
    const accounts=data.account_inventory.accounts.filter(a=>a.kind===kind).map(a=>a.id);
    const rollforward=data.account_inventory.verified&&accounts.every(account=>{
      const opening=data.balances.find(b=>b.kind===kind&&b.account_ref===account&&b.as_of===shiftDay(period.start,-1)&&b.verified)?.amount_cents;
      const closing=data.balances.find(b=>b.kind===kind&&b.account_ref===account&&b.as_of===period.end&&b.verified)?.amount_cents;
      return typeof opening==='number'&&typeof closing==='number'&&opening-sumAccount(kind,account)===closing;
    });
    function sumAccount(account:Account,ref:string){return exactSum(journals.flatMap(j=>j.postings.filter(p=>p.account===account&&p.account_ref===ref).map(p=>p.cents)));}
    const amount=balances(kind);
    add(kind.toUpperCase(),amount.value,rollforward&&complete('liabilities'),'Verified opening liability minus debit movements equals closing; cash issuance and later earning are separate.');
    if(!rollforward)issues.push({code:`${kind.toUpperCase()}_ROLLFORWARD_UNRECONCILED`,count:1});
  }
  const available=cash.value!==null&&restricted.value!==null&&restricted.value<=cash.value?cash.value-restricted.value:null;
  add('UNRESTRICTED_CASH',available,available!==null,'Latest verified cash less explicit restrictions, at most seven days old. No undrawn credit included.');
  add('AVAILABLE_CREDIT',limit.value!==null&&used.value!==null&&JSON.stringify(limit.accounts)===JSON.stringify(used.accounts)?limit.value-used.value:null,true,'Verified credit limits minus used credit for the same facilities, shown separately from cash.');
  add('OUTSTANDING_DEBT',debt.value,debt.value!==null,'Verified outstanding principal; no inferred balance from historical loan approvals.');
  const fixed=data.assumptions.fixed_monthly_cents,rate=data.assumptions.variable_cost_bps;
  const breakEven=data.assumptions.approved&&fixed!==null&&rate!==null?Number((BigInt(fixed)*BigInt(10000)+BigInt(9999-rate))/BigInt(10000-rate)):null;
  add('BREAK_EVEN_REVENUE',breakEven,breakEven!==null,'Approved monthly fixed costs / contribution margin ratio. Assumption-based; excludes principal.','cents','estimated');
  if(!cash.current||!restricted.current)issues.push({code:'FORECAST_OPENING_BALANCE_NOT_CURRENT',count:1});
  let base=cash.current&&restricted.current?available:null,down=base;const forecast:FinancialReport['forecast']=[];
  if(data.assumptions.forecast.length!==13||!data.assumptions.approved||data.assumptions.forecast_start!==shiftDay(date,1))issues.push({code:'FORECAST_NOT_APPROVED_OR_INCOMPLETE',count:1});
  for(let i=0;i<13;i++){
    const start=shiftDay(date,i*7+1),end=shiftDay(start,6),week=data.assumptions.forecast_start===shiftDay(date,1)?data.assumptions.forecast[i]:undefined;
    const obligations=data.obligations.filter(o=>o.status==='outstanding'&&o.due>=start&&o.due<=end);
    const known=obligations.every(o=>o.verified&&o.amount_cents!==null);
    const planned=known?exactSum(obligations.map(o=>o.amount_cents!)):null;
    const inflows=data.assumptions.approved?week?.inflows_cents??null:null;
    const outflows=data.assumptions.approved&&week?.baseline_outflows_cents!==null&&week?.baseline_outflows_cents!==undefined&&planned!==null?exactSum([week.baseline_outflows_cents,planned]):null;
    const opening=base;
    base=base!==null&&inflows!==null&&outflows!==null?exactSum([base,inflows,-outflows]):null;
    down=down!==null&&data.assumptions.approved&&week?.downside_inflows_cents!==null&&week?.downside_inflows_cents!==undefined&&week?.downside_baseline_outflows_cents!==null&&week?.downside_baseline_outflows_cents!==undefined&&planned!==null?exactSum([down,week.downside_inflows_cents,-week.downside_baseline_outflows_cents,-planned]):null;
    forecast.push({week:i+1,start,end,opening_cents:opening,inflows_cents:inflows,outflows_cents:outflows,base_closing_cents:base,downside_closing_cents:down,obligation_count:complete('liabilities')?obligations.length:null});
  }
  const upcoming=data.obligations.filter(o=>o.status==='outstanding'&&o.due<=shiftDay(date,91));
  const overdue=upcoming.filter(o=>o.due<=date);if(overdue.length)issues.push({code:'OVERDUE_OBLIGATIONS_REQUIRE_REVIEW',count:overdue.length});
  add('UPCOMING_OBLIGATIONS',upcoming.every(o=>o.verified&&o.amount_cents!==null)&&complete('liabilities')?exactSum(upcoming.map(o=>o.amount_cents!)):null,complete('liabilities'),'Verified outstanding obligations due by the next 91 days, including overdue obligations.');
  const knownForecast=forecast.every(w=>w.base_closing_cents!==null)&&!overdue.length&&complete('liabilities');
  const exhausted=forecast.find(w=>w.base_closing_cents!==null&&w.base_closing_cents<0);
  add('PROJECTED_RUNWAY',knownForecast?(exhausted?exhausted.week-1:13):null,knownForecast,'First negative week-end cash; 13 means at least 13 weeks. Not a daily solvency guarantee.','weeks','estimated');
  const deadline=data.assumptions.approved?data.assumptions.profitability_deadline:null;
  const actualMonth=deadline&&period.start===deadline.slice(0,7)+'-01'&&shiftDay(period.end,1).slice(0,7)!==deadline.slice(0,7)&&period.end.slice(0,7)===deadline.slice(0,7)&&complete('revenue','expenses','inventory','payroll')?op:null;
  const targetForecast=data.assumptions.approved&&deadline?data.assumptions.monthly_profit_forecast.find(m=>m.month.slice(0,7)===deadline.slice(0,7))?.operating_profit_cents??null:null;
  return {schema_version:FINANCE_VERSION,period,as_of:asOf,timezone:'America/New_York',source_systems:[...new Set(data.documents.filter(d=>d.verified).map(d=>d.source))],latest_evidence_received_at:data.documents.filter(d=>d.verified).map(d=>d.received_at).sort().at(-1)??null,reconciliation:!issues.length&&!pending.length?'verified':'provisional',lines,revenue_by_stream:revenueAccounts.map(account=>({stream:account.replace('revenue_',''),value:complete('revenue')?-sum([account]):null,observed:complete('revenue')||sum([account])!==0?-sum([account]):null})),cash_bridge:cashBridge,forecast,issues,coverage,profitability:{deadline,actual_month_profit_cents:actualMonth,approved_target_month_forecast_cents:targetForecast,status:actualMonth!==null&&actualMonth>0?'achieved':targetForecast!==null?(targetForecast>0?'forecast_positive':'forecast_negative'):'unavailable'},lineage:{verified_documents:data.documents.filter(d=>d.verified).length,accepted_journals:journals.length,proposed_journals:pending.length},limitations:['Coverage is explicit owner-verified source completeness; observed subtotals cannot establish full-period profit.','Balances require a complete verified account inventory; unlisted accounts cannot be discovered from journal totals.','Forecast baseline outflows exclude listed obligations; obligation IDs are unique. Intrawweek cash timing remains uncertain.','This management subledger does not replace statutory accounting or alter operational payment records.']};
}
