import {metric} from '@/lib/ceo/metrics';
import type {FinancialReport} from '@/lib/ceo/finance/model';
import type {Metric,Report} from '@/lib/ceo/contracts';
const map=[['FIN_NET_REV','Earned net revenue','EARNED_REVENUE'],['FIN_GROSS_PROFIT','Gross profit','GROSS_PROFIT'],['FIN_OP_PROFIT','Operating profit','OPERATING_PROFIT'],['FIN_NET_PROFIT','Management net profit','NET_PROFIT'],['FIN_CASH','Cash after debt service','CASH_AFTER_DEBT'],['FIN_RUNWAY','Unrestricted available cash','UNRESTRICTED_CASH'],['FIN_PAYROLL','Gross payroll expense','PAYROLL_GROSS'],['FIN_EMPLOYER_COST','Employer payroll expenses','PAYROLL_EMPLOYER'],['FIN_BREAK_EVEN','Monthly break-even revenue','BREAK_EVEN_REVENUE'],['FIN_CREDIT','Available credit, separate from cash','AVAILABLE_CREDIT'],['FIN_DEBT','Outstanding loan principal','OUTSTANDING_DEBT'],['FIN_OBLIGATIONS','Upcoming financial obligations','UPCOMING_OBLIGATIONS']] as const;
export const financialPositionMetrics=new Set(['FIN_RUNWAY','FIN_CREDIT','FIN_DEBT','FIN_OBLIGATIONS','FIN_BREAK_EVEN']);
export function ledgerExecutiveMetrics(report:FinancialReport){
 const metrics:Metric[]=map.map(([id,label,code])=>{const line=report.lines.find(l=>l.id===code)!;return metric(id,label,line.value,'cents',`Financial ledger ${report.schema_version}. ${line.reason}${line.quality==='estimated'?' Estimate based on approved assumptions.':''}`,line.quality==='verified'?'confirmed':line.value===null?'unavailable':'provisional');});
 metrics.push(metric('FIN_RESERVE','Essential expense reserve months',null,'count','Verified forward essential-expense basis is not connected; fixed monthly costs are not a substitute.'));
 const forecast:Report['cash_forecast']=report.forecast.map(w=>({week:w.week,opening_cents:w.opening_cents,base_cents:w.base_closing_cents,downside_cents:w.downside_closing_cents}));
 return{metrics,forecast,exceptions:report.issues.map(i=>`Financial validation: ${i.code} (${i.count}).`)};
}
