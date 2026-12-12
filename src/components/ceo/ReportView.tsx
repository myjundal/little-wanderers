import type { Report, Metric } from '@/lib/ceo/contracts';
import styles from './ceo.module.css';
export function formatValue(value: number | null, unit: Metric['unit']) {
  if (value === null) return 'Unavailable';
  if (unit.startsWith('cents')) return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format(value / 100);
  return `${new Intl.NumberFormat('en-US', { maximumFractionDigits: unit === 'count' ? 1 : 2 }).format(value)}${unit === 'percent' ? '%' : unit === 'hours' ? ' hr' : ''}`;
}
const topIds = ['FIN_NET_REV', 'FIN_OP_PROFIT', 'FIN_CASH', 'FIN_RUNWAY', 'VISITS_PAID', 'ACQ_NEW_HH', 'RET_PAID_30', 'MEM_ACTIVE', 'MEM_MRR', 'PARTY_PIPELINE_30', 'CAFE_PER_HH', 'CLASS_FILL', 'OPS_LABOR', 'OPS_OWNER'];
const dailyCards = [
  ['VISITS_HH', '일반 놀이 방문 가구 수'],
  ['VISITS_PAID', '결제 확인된 비회원 방문 가구 수'],
  ['ACQ_NEW_HH', '처음 방문한 일반 놀이 가구 수'],
  ['RECEIPTS_ADMISSION', '입장 결제 수납액'],
  ['RECEIPTS_CAFE', '카페 결제 수납액'],
  ['VISITS_UNKNOWN', '결제 구분 확인이 필요한 방문 가구 수'],
] as const;
export default function ReportView({ report }: { report: Report }) {
  const isDaily = report.cadence === 'daily';
  const hero = isDaily
    ? dailyCards.map(([id, label]) => ({ id, label, metric: report.metrics.find(m => m.id === id) }))
    : report.metrics.filter(m => topIds.includes(m.id)).map(m => ({ id: m.id, label: m.label, metric: m }));
  const missingDays = report.coverage.expected_days - report.coverage.available_days;
  return <>
    <div className={styles.row}><span className={styles.badge}>{report.completeness === 'finalized' ? '검증 완료' : '잠정 · 검증 미완료'}</span><span>보고 기간: {report.period.start} – {report.period.end}</span><span className={styles.subtle}>{report.location} · America/New_York</span></div>
    {missingDays > 0 && <section className={styles.warning} role="status" aria-label="집계 준비 상태"><strong>{report.coverage.available_days === 0 ? '집계 준비 중 — 이 기간의 일별 집계가 아직 없습니다.' : '일부 날짜의 집계가 누락되어 있습니다.'}</strong><p>완료 {report.coverage.available_days}일 / 필요 {report.coverage.expected_days}일. 방문·결제 수납 실적을 완성된 보고서로 판단할 수 없습니다. 미집계는 방문 0건이나 매출 $0을 뜻하지 않습니다.</p></section>}
    {report.metrics.some(m => m.value !== null && (m.id === 'ACQ_VERIFIED' || m.id.startsWith('PARTY_PIPELINE_'))) && <p className={styles.subtle}>가입 계정 수는 방문 가구 수와 다릅니다. 향후 파티 예약 건수는 이 보고 기간의 방문·매출 실적이 아닙니다.</p>}
    <p className={styles.subtle}>As of {report.as_of} · {report.coverage.available_days}/{report.coverage.expected_days} daily snapshots · Definition {report.version}</p>
    <div className={styles.warning}>{report.exceptions.length} open data or operational exceptions. Receipt figures and accounting revenue use separate definitions. Missing data is shown as unavailable.</div>
    <section className={styles.grid} aria-label="Executive scorecard">{hero.map(({ id, label, metric: m }) => <article key={id} className={styles.kpi}><h3>{label}</h3><div className={styles.value}>{m ? formatValue(m.value, m.unit) : '집계 대기'}</div><span className={styles.badge}>{m?.quality ?? '자료 미집계'}</span>{m && <details><summary>Definition and evidence</summary><p className={styles.subtle}>{m.note}</p>{m.denominator !== undefined && <p>{m.numerator}/{m.denominator}</p>}</details>}</article>)}</section>
    <section className={styles.panel}><h2>Review and decisions</h2>{report.changes.length ? <ul>{report.changes.map(c => <li key={c}>{c}</li>)}</ul> : <p className={styles.subtle}>Comparable complete evidence is not available for a change analysis.</p>}<ul>{report.decisions.map(d => <li key={d}>{d}</li>)}</ul><h3>Next actions</h3><ul>{report.actions.map(a => <li key={a}>{a}</li>)}</ul></section>
    <section className={styles.panel}><h2>Metric detail</h2><p className={styles.subtle}>Prior: {report.cadence === 'weekly' ? 'average of four complete preceding weeks' : 'previous comparable closed period'}. Targets appear only after private approval. Cash forecast is the end of week 13.</p><div className={styles.scroll}><table className={styles.table}><thead><tr><th>Metric</th><th>Actual</th><th>Target</th><th>Prior</th><th>Forecast</th></tr></thead><tbody>{report.metrics.map(m => <tr key={m.id}><td>{m.label}<details><summary>{m.id} · {m.quality}</summary><p>{m.note}</p>{m.denominator !== undefined && <p>Numerator {m.numerator} / denominator {m.denominator}</p>}</details></td>{[m.value, m.target, m.prior, m.forecast].map((v, i) => <td key={i}>{formatValue(v, m.unit)}</td>)}</tr>)}</tbody></table></div></section>
    {report.cash_forecast.length > 0 && <section className={styles.panel}><h2>13-week cash forecast</h2><div className={styles.scroll}><table className={styles.table}><thead><tr><th>Week</th><th>Opening</th><th>Base closing</th><th>Downside closing</th></tr></thead><tbody>{report.cash_forecast.map(w => <tr key={w.week}><td>{w.week}</td><td>{formatValue(w.opening_cents, 'cents')}</td><td>{formatValue(w.base_cents, 'cents')}</td><td>{formatValue(w.downside_cents, 'cents')}</td></tr>)}</tbody></table></div></section>}
    <section className={styles.panel}><h2>Aggregate daily evidence</h2><div className={styles.scroll}><table className={styles.table}><thead><tr><th>Business date</th><th>Household visits</th><th>Paid visits</th><th>Unknown payment</th><th>Unallocated admission</th></tr></thead><tbody>{report.daily.map(d => <tr key={d.date}><td>{d.date}</td><td>{formatValue(d.detail.household_visits, 'count')}</td><td>{formatValue(d.detail.paid_visits, 'count')}</td><td>{formatValue(d.detail.unknown_payment_visits, 'count')}</td><td>{formatValue(d.detail.unallocated_admission_cents, 'cents')}</td></tr>)}</tbody></table></div></section>
    <section className={styles.panel}><h2>Source freshness and exceptions</h2><ul>{report.sources.map(s => <li key={s.source}><strong>{s.source}</strong>: {s.complete ? 'loaded' : 'incomplete'}{s.stale ? ' · stale' : ''} · retrieved {s.fetched_at ?? 'unavailable'}<p className={styles.subtle}>{s.note}</p></li>)}</ul><details open={report.exceptions.length > 0}><summary>{report.exceptions.length} exceptions</summary><ul>{report.exceptions.map((e, i) => <li key={i}>{e}</li>)}</ul></details></section>
  </>;
}
