import {z} from 'zod';
import {validDate} from '@/lib/ceo/dates';
export const scenarioStreams=['admission','membership','party','class','cafe','other'] as const;
const cents=z.number().int().safe().nonnegative().nullable(),units=z.number().int().min(0).max(1000000).nullable();
const product=z.object({stream:z.enum(scenarioStreams),units,unit_earned_cents:cents,unit_cogs_cents:cents,unit_other_variable_cents:cents,capacity_units:units,seasonality_bps:z.number().int().min(0).max(30000).nullable()}).strict();
const month=z.string().refine(s=>validDate(s)&&s.endsWith('-01'));
const scenario=z.object({name:z.enum(['base','downside','upside']),month,products:z.array(product).length(6),admission_new_units:units,admission_repeat_units:units,membership_opening:units,membership_new:units,membership_exits:units,membership_closing:units,member_covered_visits:units,open_play_capacity:units,fixed_nonlabor_cents:cents,labor_hours:z.number().finite().min(0).max(20000).nullable(),fully_loaded_hourly_cents:cents,minimum_safe_staffing_hours:z.number().finite().min(0).nullable(),depreciation_cents:cents,interest_expense_cents:cents,entity_tax_cents:cents,customer_cash_in_cents:cents,operating_cash_out_cents:cents,business_tax_cash_cents:cents,debt_principal_cash_cents:cents,debt_interest_cash_cents:cents,capex_cash_cents:cents,opening_unrestricted_cash_cents:cents}).strict();
export const scenarioModelSchema=z.object({schema_version:z.literal('scenario-1.0.0'),currency:z.literal('USD'),timezone:z.literal('America/New_York'),approved:z.boolean(),source_refs:z.array(z.string().regex(/^[A-Za-z0-9:_./-]{1,180}$/)),variable_costs_exclude_general_labor:z.literal(true),cash_outflows_exclude_debt_and_tax:z.literal(true),target_month:month,scenarios:z.array(scenario).max(36),baseline:scenario.nullable()}).strict().superRefine((m,ctx)=>{
 if(new Set(m.scenarios.map(s=>s.name+':'+s.month)).size!==m.scenarios.length)ctx.addIssue({code:'custom',message:'Duplicate scenario/month.'});
 for(const s of [...m.scenarios,...(m.baseline?[m.baseline]:[])]){
  if(new Set(s.products.map(p=>p.stream)).size!==6)ctx.addIssue({code:'custom',message:'Each stream must appear once.'});
  if([s.membership_opening,s.membership_new,s.membership_exits,s.membership_closing].every(n=>n!==null)&&((s.membership_opening! + s.membership_new! - s.membership_exits!) !== s.membership_closing))ctx.addIssue({code:'custom',message:'Membership opening/additions/exits do not reconcile.'});
  const admission=s.products.find(p=>p.stream==='admission');if(s.admission_new_units!==null&&s.admission_repeat_units!==null&&admission?.units!==null&&s.admission_new_units+s.admission_repeat_units!>admission!.units!)ctx.addIssue({code:'custom',message:'Acquisition/repeat are admission attribution, not additive revenue streams.'});
 }
});
export type ScenarioModel=z.infer<typeof scenarioModelSchema>;
const safe=(n:number)=>{if(!Number.isSafeInteger(n))throw Error('Scenario aggregate exceeds safe cents.');return n;};
const sum=(n:(number|null)[])=>n.some(v=>v===null)?null:safe(n.reduce<number>((s,v)=>s+v!,0));
export function profitabilityScenarios(raw:unknown){
 const model=scenarioModelSchema.parse(raw);
 const calculate=(s:z.infer<typeof scenario>)=>{
  const issues:string[]=[],streams=s.products.map(p=>{
   const demanded=p.units!==null&&p.seasonality_bps!==null?Math.floor(p.units*p.seasonality_bps/10000):null;
   const volume=demanded!==null&&p.capacity_units!==null?Math.min(demanded,p.capacity_units):null;
   if(demanded!==null&&volume!==null&&demanded>volume)issues.push(`${p.stream.toUpperCase()}_DEMAND_EXCEEDS_CAPACITY`);
   const earned=volume!==null&&p.unit_earned_cents!==null?safe(volume*p.unit_earned_cents):null,cogs=volume!==null&&p.unit_cogs_cents!==null?safe(volume*p.unit_cogs_cents):null,variable=volume!==null&&p.unit_other_variable_cents!==null?safe(volume*p.unit_other_variable_cents):null;
   return{stream:p.stream,demand_units:demanded,served_units:volume,earned_cents:earned,cogs_cents:cogs,other_variable_cents:variable,contribution_cents:sum([earned,cogs===null?null:-cogs,variable===null?null:-variable])};
  });
  const admission=streams.find(p=>p.stream==='admission')!,membership=streams.find(p=>p.stream==='membership')!;
  const capacityKnown=s.open_play_capacity!==null&&s.member_covered_visits!==null&&admission.served_units!==null;
  const capacityOk=capacityKnown&&s.member_covered_visits!+admission.served_units!<=s.open_play_capacity!;
  if(!capacityKnown)issues.push('OPEN_PLAY_CAPACITY_UNKNOWN');else if(!capacityOk)issues.push('PAID_AND_MEMBER_VISITS_EXCEED_OPEN_PLAY_CAPACITY');
  if([s.membership_closing,s.membership_opening,s.membership_new,s.membership_exits,membership.served_units].some(n=>n===null))issues.push('MEMBERSHIP_TRANSITIONS_UNKNOWN');
  if(!model.source_refs.length)issues.push('ASSUMPTION_EVIDENCE_MISSING');
  // Membership units are explicitly full-month-equivalent paying memberships; visits never add admission revenue.
  if(s.minimum_safe_staffing_hours===null||s.labor_hours===null)issues.push('SAFE_STAFFING_UNKNOWN');else if(s.labor_hours<s.minimum_safe_staffing_hours)issues.push('LABOR_BELOW_SAFE_STAFFING');
  const labor=s.labor_hours!==null&&s.fully_loaded_hourly_cents!==null?safe(Math.round(s.labor_hours*s.fully_loaded_hourly_cents)):null;
  const earned=sum(streams.map(p=>p.earned_cents)),cogs=sum(streams.map(p=>p.cogs_cents)),contribution=sum(streams.map(p=>p.contribution_cents));
  const operating=capacityOk&&!issues.includes('SAFE_STAFFING_UNKNOWN')&&!issues.includes('LABOR_BELOW_SAFE_STAFFING')?sum([contribution,s.fixed_nonlabor_cents===null?null:-s.fixed_nonlabor_cents,labor===null?null:-labor,s.depreciation_cents===null?null:-s.depreciation_cents]):null;
  const net=sum([operating,s.interest_expense_cents===null?null:-s.interest_expense_cents,s.entity_tax_cents===null?null:-s.entity_tax_cents]);
  const cash=sum([s.customer_cash_in_cents,...[s.operating_cash_out_cents,s.business_tax_cash_cents,s.debt_principal_cash_cents,s.debt_interest_cash_cents].map(v=>v===null?null:-v)]);
  const ending=sum([s.opening_unrestricted_cash_cents,cash,s.capex_cash_cents===null?null:-s.capex_cash_cents]);
  if(earned===null||net===null)issues.push('ACCOUNTING_ASSUMPTIONS_INCOMPLETE');if(cash===null||ending===null)issues.push('CASH_ASSUMPTIONS_INCOMPLETE');
  return{name:s.name,month:s.month,status:'proposed_estimate' as const,streams,earned_cents:earned,cogs_cents:cogs,gross_profit_cents:sum([earned,cogs===null?null:-cogs]),contribution_cents:contribution,labor_cents:labor,operating_profit_cents:operating,management_net_profit_cents:net,cash_after_debt_cents:cash,ending_unrestricted_cash_cents:ending,issues};
 };
 const baseline=model.baseline?calculate(model.baseline):null,results=model.scenarios.map(calculate);
 const bridges=results.filter(r=>r.month===model.target_month).map(result=>({name:result.name,product_contribution_changes:result.streams.map(p=>{const prior=baseline?.streams.find(b=>b.stream===p.stream)?.contribution_cents??null;return{stream:p.stream,change_cents:p.contribution_cents!==null&&prior!==null?p.contribution_cents-prior:null};}),operating_profit_change_cents:result.operating_profit_cents!==null&&baseline?.operating_profit_cents!==null&&baseline?.operating_profit_cents!==undefined?result.operating_profit_cents-baseline.operating_profit_cents:null,interpretation:'Acquisition, repeat and retention explain product volumes; their revenue is not added again. Labor/fixed-cost effects are included once in operating profit.'}));
 const targets=results.filter(r=>r.name==='base'&&r.month===model.target_month).flatMap(r=>r.streams.map(p=>({metric:`${p.stream.toUpperCase()}_MONTHLY_UNITS`,value:r.issues.length?null:p.served_units,status:'proposed' as const,reason:r.issues.length?'Verify costs, cash, lifecycle and capacity assumptions before recommending a numerical target.':'Conditional model output; founder approval required. Not an achieved result.'})));
 return{schema_version:model.schema_version,currency:model.currency,timezone:model.timezone,assumptions_approved:model.approved,baseline,scenarios:results,bridges,proposed_targets:targets,limitations:['Monthly capacity checks do not establish safe concurrent physical occupancy.','Paid admissions exclude member-covered visits; café/class/party volumes count only separately paid, unbundled products.','Unit variable costs include COGS, processing and direct instructor/supply costs; general labor is modeled once.','Membership units are full-month-equivalent paying memberships; mid-month activation timing requires explicit forecast allocation.','Cash collections and actual cash payments are supplied separately from earned revenue and accrual expenses.','No extrapolation of a partial actual operating month is used as a full-month actual baseline.']};
}
