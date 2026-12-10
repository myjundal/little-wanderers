export const period={start:'2099-04-01',end:'2099-04-30'},asOf='2099-05-01T13:00:00Z';
const posting=(account,account_ref,cents)=>({account,account_ref,cents,stream:null});
export function sampleDataset(){
 const doc={id:'synthetic-doc',source:'manual',sha256:'a'.repeat(64),period_start:'2099-01-01',period_end:'2099-12-31',verified:true,received_at:asOf};
 const journal=(id,kind,cash_class,postings,recognition_refs=[])=>({id,economic_key:id,date:'2099-04-15',kind,cash_class,source_refs:[doc.id],recognition_refs,status:'verified',reversal_of:null,postings});
 const p=posting;
 const journals=[
  journal('capture-admission','capture','none',[p('square_clearing','square',10700),p('receivables','sales',-10700)]),
  journal('earn-admission','recognition','none',[p('receivables','sales',10700),p('revenue_admission','sales',-10000),p('tax_payable','tax',-700)],['admission:synthetic-sale']),
  journal('gift-issue','capture','none',[p('square_clearing','square',5000),p('gift_liability','gifts',-5000)]),
  journal('gift-redeem','recognition','none',[p('gift_liability','gifts',2000),p('revenue_cafe','sales',-2000)],['gift:synthetic-redemption']),
  journal('party-deposit','capture','none',[p('square_clearing','square',15000),p('party_deferred','parties',-15000)]),
  journal('payout','settlement','operating',[p('cash','bank',29700),p('processing_fees','square',1000),p('square_clearing','square',-30700)],['fee:synthetic-payout']),
  journal('stock','expense','none',[p('inventory','stock',3000),p('card_payable','card',-3000)]),
  journal('used-stock','expense','none',[p('cogs','stock',1200),p('inventory','stock',-1200)],['cogs:synthetic-stock']),
  journal('rent','expense','operating',[p('rent','premises',4000),p('cash','bank',-4000)],['rent:synthetic-month']),
  journal('payroll-accrual','payroll_accrual','none',[p('wages','payroll',6000),p('employer_tax','payroll',600),p('employer_benefits','payroll',400),p('payroll_payable','payroll',-7000)],['payroll:synthetic-run']),
  journal('payroll-paid','payroll_payment','operating',[p('payroll_payable','payroll',7000),p('cash','bank',-7000)]),
  journal('card-paid','card_payment','operating',[p('card_payable','card',3000),p('cash','bank',-3000)]),
  journal('principal','debt_service','debt_principal',[p('loan_principal','loan',2000),p('cash','bank',-2000)]),
  journal('interest','debt_service','debt_interest',[p('interest','loan',500),p('cash','bank',-500)],['interest:synthetic-loan']),
  journal('owner-funding','owner_transfer','owner',[p('cash','bank',10000),p('owner_equity','owner',-10000)]),
  journal('equipment','expense','capex',[p('capex','equipment',8000),p('cash','bank',-8000)]),
  journal('refund','refund','none',[p('revenue_admission','sales',1000),p('tax_payable','tax',70),p('square_clearing','square',-1070)],['refund:synthetic-refund']),
 ];
 const balance=(kind,account_ref,as_of,amount_cents)=>({kind,account_ref,as_of,amount_cents,verified:true,source_ref:doc.id});
 return {schema_version:'finance-1.0.0',documents:[doc],account_inventory:{verified:true,source_ref:doc.id,accounts:[{id:'bank',kind:'cash'},{id:'card',kind:'credit'},{id:'loan',kind:'loan'},{id:'gifts',kind:'gift_liability'},{id:'parties',kind:'party_deferred'},{id:'tax',kind:'tax_payable'},{id:'tips',kind:'tips_payable'}]},journals,coverage:['revenue','expenses','payroll','bank','liabilities','inventory','debt'].map(facet=>({facet,start:period.start,end:period.end,complete:true,source_refs:[doc.id]})),balances:[balance('cash','bank','2099-03-31',100000),balance('cash','bank','2099-04-30',115200),balance('cash','bank','2099-05-01',115200),balance('restricted_cash','bank','2099-05-01',5000),balance('credit_limit','card','2099-04-30',50000),balance('credit_used','card','2099-04-30',2000),balance('debt','loan','2099-04-30',80000),...['gift_liability','party_deferred','tax_payable','tips_payable'].flatMap((kind,i)=>[balance(kind,['gifts','parties','tax','tips'][i],'2099-03-31',0),balance(kind,['gifts','parties','tax','tips'][i],'2099-04-30',[3000,15000,630,0][i])])],obligations:[{id:'synthetic-obligation',due:'2099-05-03',amount_cents:2000,kind:'debt',status:'outstanding',source_ref:doc.id,verified:true}],assumptions:{approved:true,outflows_exclude_listed_obligations:true,source_ref:doc.id,fixed_monthly_cents:50000,variable_cost_bps:2500,forecast_start:'2099-05-02',forecast:Array.from({length:13},()=>({inflows_cents:20000,baseline_outflows_cents:15000,downside_inflows_cents:10000,downside_baseline_outflows_cents:15000})),profitability_deadline:'2099-05-31',monthly_profit_forecast:[]}};
}
