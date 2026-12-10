import type {FinancialReport} from '@/lib/ceo/finance/model';
import {digest} from '@/lib/ceo/finance/ledger';
/** Export only the typed aggregate report. Ignore extra runtime properties such as raw source records. */
export function aggregateExport(report:FinancialReport){
 return {schema_version:report.schema_version,report_type:'financial_performance',period:{start:report.period.start,end:report.period.end},generated_at:report.as_of,timezone:report.timezone,reconciliation:report.reconciliation,metric_definition_version:report.schema_version,source_systems:report.source_systems.filter(s=>['square','accounting','bank','credit_card','payroll','loan','manual'].includes(s)),data_freshness:{latest_evidence_received_at:report.latest_evidence_received_at,as_of:report.as_of},approved_targets:[],variances:[],target_limitations:'Versioned financial target management is pending; the separately identified profitability deadline is not a complete budget.',
  metrics:report.lines.map(l=>({metric_id:l.id,value:l.value,unit:l.unit,quality:l.quality})),
  revenue_by_stream:report.revenue_by_stream.map(s=>({stream:s.stream,value:s.value})),
  cash_bridge:report.cash_bridge.map(c=>({class:c.class,amount_cents:c.amount_cents})),
  forecast:report.forecast.map(w=>({week:w.week,start:w.start,end:w.end,opening_cents:w.opening_cents,inflows_cents:w.inflows_cents,outflows_cents:w.outflows_cents,base_closing_cents:w.base_closing_cents,downside_closing_cents:w.downside_closing_cents,obligation_count:w.obligation_count})),
  missing_data:report.coverage.filter(c=>!c.complete).map(c=>c.facet),exceptions:report.issues.map(i=>({code:i.code,count:i.count})),
  profitability:{deadline:report.profitability.deadline,actual_month_profit_cents:report.profitability.actual_month_profit_cents,approved_target_month_forecast_cents:report.profitability.approved_target_month_forecast_cents,status:report.profitability.status},limitations:['Missing financial sources remain unavailable.','Forecasts are estimates based on approved assumptions; weekly cash totals do not guarantee daily liquidity.','Read-only management reporting; no payment, payroll or bank transactions are executed.'],
 };
}
const cell=(value:unknown)=>{const str=String(value??'');return `"${(typeof value==='string'&&/^[\s]*[=+@-]/.test(str)?"'":'')+str.replaceAll('"','""')}"`;};
export function formatFinancial(report:FinancialReport,format:'json'|'md'|'csv'){
 const value=aggregateExport(report);
 if(format==='json')return JSON.stringify(value,null,2);
 if(format==='csv')return [['metric_id','value','unit','quality'],...value.metrics.map(m=>[m.metric_id,m.value,m.unit,m.quality])].map(row=>row.map(cell).join(',')).join('\r\n');
 return [
  '# 재무 성과 보고서',
  `${value.period.start} ~ ${value.period.end} · ${value.timezone}`,
  `유형 ${value.report_type} · 생성 ${value.generated_at} · 정의 ${value.schema_version} · 대사 ${value.reconciliation}`,
  `원천 시스템: ${value.source_systems.join(', ')||'자료 없음'} · 최신 증빙 수신: ${value.data_freshness.latest_evidence_received_at??'자료 없음'}`,
  '', '| 지표 | 값 | 단위 | 상태 |','|---|---:|---|---|',
  ...value.metrics.map(m=>`| ${m.metric_id} | ${m.value===null?'자료 없음':m.value} | ${m.unit} | ${m.quality} |`),
  '', '금액 단위가 cents이면 USD 센트입니다. 예상치는 확정 실적과 분리합니다.',
  '', '## 매출원별 발생주의 순매출', '| 구분 | USD 센트 |', '|---|---:|',
  ...value.revenue_by_stream.map(s=>`| ${s.stream} | ${s.value??'자료 없음'} |`),
  '', '## 은행 현금 변동', '| 분류 | USD 센트 |', '|---|---:|',
  ...value.cash_bridge.map(c=>`| ${c.class} | ${c.amount_cents??'자료 없음'} |`),
  '', '## 13주 현금 예상', '| 주 | 시작 | 종료 | 유입 | 유출 | 기본 기말 | 하방 기말 |', '|---|---|---|---:|---:|---:|---:|',
  ...value.forecast.map(w=>`| ${w.week} | ${w.start} | ${w.end} | ${w.inflows_cents??'자료 없음'} | ${w.outflows_cents??'자료 없음'} | ${w.base_closing_cents??'자료 없음'} | ${w.downside_closing_cents??'자료 없음'} |`),
  '', '## 수익성 목표', `기한 ${value.profitability.deadline??'미설정'} · 상태 ${value.profitability.status}`,
  `목표 월 검증 영업이익: ${value.profitability.actual_month_profit_cents??'자료 없음'} · 승인된 목표 월 예상 영업이익: ${value.profitability.approved_target_month_forecast_cents??'자료 없음'}`,
  '승인된 예산·지표 목표와 차이: 버전 관리 구현 대기. 빈 목표 목록은 0의 목표를 의미하지 않습니다.',
  '', `누락 자료: ${value.missing_data.join(', ')||'명시된 범위에서 없음'}`,
  `예외: ${value.exceptions.map(e=>`${e.code} (${e.count})`).join(', ')||'없음'}`,
  '', ...value.limitations.map(l=>`- ${l}`),
 ].join('\n');
}
export function reportFilename(report:FinancialReport,format:'json'|'md'|'csv'){return `LW_Financial_${report.period.start}_${report.period.end}_${report.schema_version}.${format}`;}
export function reportIndex(report:FinancialReport,files:{id:string;name:string;format:'json'|'md'|'csv'}[]){return {schema_version:report.schema_version,generated_at:report.as_of,period:report.period,content_sha256:digest(aggregateExport(report)),files:files.map(f=>({id:f.id,name:f.name,format:f.format})),access:'authenticated_private_only'};}
