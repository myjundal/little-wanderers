import {ledgerExecutiveMetrics,financialPositionMetrics} from '@/lib/ceo/finance/bridge';
import type {FinancialReport} from '@/lib/ceo/finance/model';
import {REPORT_VERSION} from '@/lib/ceo/calendar';
import { dateKey, days, priorPeriod, shiftDay, type Cadence, type Period } from '@/lib/ceo/dates';
import { METRIC_VERSION, type DailyFact, type FinanceInput, type Metric, type PrivateConfig, type Report } from '@/lib/ceo/contracts';
import { metric } from '@/lib/ceo/metrics';
const unavailable = [
  ['MEM_ACTIVE', 'Active paying membership households', 'count', 'Current founding/standard rows cannot reconstruct historical paying/frozen/past-due status.'],
  ['MEM_NET_ADDS', 'Paid membership net additions', 'count', 'Requires dated paid activations, exits, reactivations and opening-to-closing reconciliation.'],
  ['MEM_MRR', 'Contracted membership MRR', 'cents', 'Requires validated recurring prices, intervals, complimentary classification and dated status. Collections are separate.'],
  ['MEM_RETENTION', 'Opening paid membership cohort retention', 'percent', 'Requires complete historical membership lifecycle; new joiners excluded.'],
  ['CLASS_FILL', 'Paid registration / offered seats', 'percent', 'Payment-to-registration mapping and effective saleable class capacity are not yet reconciled. Interest registrations are not paid seats.'],
  ['CLASS_CONTRIB', 'Direct class contribution', 'cents', 'Requires earned revenue, verified instructor payout, fees and direct supplies. Existing owner-share receipts are not contribution.'],
  ['CAFE_DAILY', 'Café earned sales per actual open day', 'cents', 'Requires validated earned café sales and actual opening/closure history.'],
  ['CAFE_ATTACH', 'Linked café buying household share', 'percent', 'POS-to-household linkage coverage is insufficient; café per household is a proxy.'],
  ['HOUSEHOLD_VALUE', 'Attributable earned revenue / active household', 'cents/household', 'Requires reconciled multi-stream earned revenue attribution. Unallocated sales excluded and disclosed.'],
  ['MULTI_PRODUCT', 'Households using two paid categories', 'percent', 'Requires complete household purchase links and documented product categories.'],
  ['OPS_OCCUPANCY', 'Concurrent actual occupancy', 'count', 'Missing exits and party inclusion must be reconciled. Existing occupancy screen remains available.'],
  ['OPS_LABOR', 'Earned net sales per paid labor hour', 'cents/hour', 'Timeclock duration is not paid payroll; payroll costs, breaks and overlapping shifts need verification.'],
  ['OPS_OWNER', 'Owner routine operating hours', 'hours', 'No verified owner-time source connected.'],
  ['HR_SERVICE', 'Complaints per 100 actual visits', 'percent', 'Issue intake begins with this release; historical service records and staff quality baseline unavailable.'],
  ['CX_QUALITY', 'Review rating trend', 'count', 'No approved review source connected. Safety and cleanliness issues are separate operational records.'],
  ['MKT_ATTR', 'Paid customer acquisition cost', 'cents/household', 'Use the existing weekly marketing review supplement; consent-safe attribution and spend are not yet joined.'],
] as const;
const financeMissing = () => [
  metric('FIN_NET_REV', 'Earned net revenue', null, 'cents', 'Accounting recognition requires approved definitions and a verified financial close/import. Receipt subtotals are shown separately.'),
  metric('FIN_OP_PROFIT', 'Operating profit', null, 'cents', 'Verified COGS and full operating expenses are not connected.'),
  metric('FIN_NET_PROFIT', 'Profit after financing costs', null, 'cents', 'Verified financing costs and operating profit are required.'),
  metric('FIN_CASH', 'Operating cash after debt service', null, 'cents', 'Bank receipts, payments and debt principal/interest are not yet reconciled.'),
  metric('FIN_RUNWAY', 'Unrestricted available cash', null, 'cents', 'Verified bank cash and restrictions required; no assumed zero balance.'),
  metric('FIN_RESERVE', 'Essential expense reserve months', null, 'count', 'Unrestricted cash / verified forward essential monthly expenses.'),
];
export function financialMetrics(input?: FinanceInput, definitionsApproved = false) {
  if (!input?.verified || !definitionsApproved) return { metrics: financeMissing(), forecast: [] as Report['cash_forecast'], exceptions: ['Financial close/import and recognition definitions need owner verification.'] };
  const quality = input.finalized ? 'confirmed' : 'provisional';
  const op = input.earned_net_cents - input.cogs_cents - input.operating_expenses_cents;
  const cash = input.operating_receipts_cents - input.operating_payments_cents - input.debt_service_cents;
  const bridge = input.opening_cash_cents + cash - input.capex_cents + input.owner_transfers_cents + input.financing_inflows_cents - input.tax_payments_cents;
  const exceptions: string[] = [];
  if (bridge !== input.ending_cash_cents) exceptions.push(`Cash bridge differs from verified ending cash by ${bridge - input.ending_cash_cents} cents.`);
  if (input.restricted_cash_cents > input.ending_cash_cents) exceptions.push('Restricted cash exceeds total ending cash.');
  const available = input.ending_cash_cents - input.restricted_cash_cents;
  let base = available, downside = available;
  const forecast = input.forecast.map((week, i) => { const opening = base; base += week.inflows_cents - week.outflows_cents; downside += week.downside_inflows_cents - week.downside_outflows_cents; return { week: i + 1, opening_cents: opening, base_cents: base, downside_cents: downside }; });
  if (forecast.length !== 13) exceptions.push('Thirteen-week cash forecast is incomplete.');
  return { metrics: [
    metric('FIN_NET_REV', 'Earned net revenue', input.earned_net_cents, 'cents', `Verified owner financial input. Source: ${input.source}.`, quality),
    metric('FIN_OP_PROFIT', 'Operating profit', op, 'cents', 'Earned net revenue less COGS and operating expenses; financing separate.', quality),
    metric('FIN_NET_PROFIT', 'Profit after financing costs', op - input.financing_cost_cents, 'cents', 'Operating profit less supplied financing costs; additional nonoperating adjustments require accounting review.', quality),
    metric('FIN_CASH', 'Operating cash after debt service', cash, 'cents', 'Operating receipts less operating payments less debt service. Capex/transfers/financing/tax separate.', quality),
    metric('FIN_RUNWAY', 'Unrestricted available cash', exceptions.some(e => e.startsWith('Cash bridge') || e.startsWith('Restricted')) ? null : available, 'cents', 'Ending verified bank cash less restricted cash; bridge must reconcile.', quality),
    metric('FIN_RESERVE', 'Essential expense reserve months', !exceptions.length && input.essential_monthly_cents > 0 ? available / input.essential_monthly_cents : null, 'count', 'Available cash / forward essential monthly expense run rate.', quality),
  ], forecast, exceptions };
}
export function rollup(facts: DailyFact[], period: Period): Metric[] {
  const dates = days(period), rows = dates.map(date => facts.find(f => f.date === date && f.version === METRIC_VERSION));
  const ids = [...new Set(rows.flatMap(f => f?.metrics.map(m => m.id) ?? []))];
  return ids.map(id => {
    const template = rows.flatMap(f => f?.metrics.filter(m => m.id === id) ?? [])[0];
    const values = rows.map(f => f?.metrics.find(m => m.id === id));
    const complete = values.every(m => m && m.value !== null);
    let value = complete ? values.reduce((sum, m) => sum + m!.value!, 0) : null;
    const numerator = values.reduce((sum, m) => sum + (m?.numerator ?? 0), 0), denominator = values.reduce((sum, m) => sum + (m?.denominator ?? 0), 0);
    if (template.unit === 'percent' || template.unit === 'cents/household') value = complete && denominator > 0 ? numerator / denominator * (template.unit === 'percent' ? 100 : 1) : null;
    return { ...template, value, ...(template.denominator !== undefined ? { numerator, denominator } : {}), quality: value === null ? 'unavailable' : values.every(m => m?.quality === 'confirmed') ? 'confirmed' : 'provisional', note: template.note + (!complete ? ' Period has missing/unknown daily facts; no extrapolation.' : '') } as Metric;
  });
}
export function generateReport(args: { cadence: Cadence; period: Period; facts: DailyFact[]; config: PrivateConfig; now: string; extra?: Metric[]; finance?: FinanceInput; priorFinance?: FinanceInput;financialLedger?:FinancialReport;priorFinancialLedger?:FinancialReport;ledgerRevision?:{revision:number;content_hash:string|null} }): Report {
  const { cadence, period, facts, config, now } = args;
  for(const [report,expectedPeriod] of [[args.financialLedger,period],[args.priorFinancialLedger,priorPeriod(cadence,period)]] as const) {
    if(report && (report.period.start!==expectedPeriod.start || report.period.end!==expectedPeriod.end))throw Error('Financial ledger period must match the executive report.');
  }
  if (period.end >= dateKey(now)) throw new Error('Report period must be closed.');
  const expected = days(period), relevant = facts.filter(f => f.version === METRIC_VERSION && expected.includes(f.date));
  const missing = expected.filter(date => !relevant.some(f => f.date === date));
  const finances = args.financialLedger?ledgerExecutiveMetrics(args.financialLedger):financialMetrics(args.finance, config.definitions_approved), priorFinances = args.priorFinancialLedger?ledgerExecutiveMetrics(args.priorFinancialLedger):financialMetrics(args.priorFinance, config.definitions_approved);
  const actual = [...rollup(facts, period), ...finances.metrics, ...unavailable.map(([id, label, unit, note]) => metric(id, label, null, unit, note))];
  for (const extra of args.extra ?? []) { if(args.financialLedger&&extra.id.startsWith('FIN_'))throw Error('Financial ledger metrics cannot be overridden.'); const i = actual.findIndex(m => m.id === extra.id); if (i >= 0) actual[i] = extra; else actual.push(extra); }
  let comparisons = [priorPeriod(cadence, period)];
  if (cadence === 'weekly') comparisons = [1, 2, 3, 4].map(n => ({ start: shiftDay(period.start, -7 * n), end: shiftDay(period.end, -7 * n) }));
  const priorSets = comparisons.map(p => rollup(facts, p));
  const metrics = actual.map(m => {
    const priorValues = priorSets.map(set => set.find(p => p.id === m.id)?.value);
    const prior = args.financialLedger&&financialPositionMetrics.has(m.id)?null:m.id.startsWith('FIN_') ? priorFinances.metrics.find(p => p.id === m.id)?.value ?? null : priorValues.every(v => typeof v === 'number') ? priorValues.reduce<number>((s, v) => s + v!, 0) / priorValues.length : null;
    return { ...m, target: config.approved ? config.targets[`${cadence}:${m.id}`] ?? null : null, prior, forecast: m.id === 'FIN_RUNWAY' && finances.forecast.length === 13 ? finances.forecast[12].base_cents : null };
  });
  const exceptions = [...new Set([...missing.map(d => `Missing daily snapshot: ${d}.`), ...relevant.flatMap(f => f.exceptions), ...finances.exceptions])];
  const changes = metrics.filter(m => m.value !== null && m.prior !== null && m.value !== m.prior).sort((a, b) => Math.abs((b.value! - b.prior!) / (Math.abs(b.prior!) || 1)) - Math.abs((a.value! - a.prior!) / (Math.abs(a.prior!) || 1))).slice(0, 3)
    .map(m => `${m.label}: ${m.value} ${m.unit}; comparable ${cadence === 'weekly' ? 'prior four-week average' : 'prior period'} ${m.prior}. Source: metric ${m.id}, definition ${METRIC_VERSION}.`);
  const states = relevant.flatMap(f => f.sources);
  const sources = [...new Set(states.map(s => s.source))].map(source => { const entries = states.filter(s => s.source === source); return { source, stale: entries.some(s => !s.fetched_at || Date.parse(now) - Date.parse(s.fetched_at) > 36 * 3600000), complete: !missing.length && entries.every(s => s.complete), rows: Math.max(...entries.map(s => s.rows)), fetched_at: entries.some(s => !s.fetched_at) ? null : entries.map(s => s.fetched_at!).sort()[0], note: 'Oldest retrieval time among period snapshots; retrieval is not upstream accounting close.' }; });
  for (const source of sources) if (source.stale) exceptions.push(`${source.source} snapshots are older than 36 hours or lack a retrieval time; refresh for late corrections.`);
  const finalized = !missing.length && !exceptions.length && metrics.every(m => m.quality === 'confirmed') && (args.financialLedger?args.financialLedger.reconciliation==='verified':args.finance?.finalized);
  return { report_version:REPORT_VERSION,...(args.financialLedger&&args.ledgerRevision?{financial_ledger:{...args.ledgerRevision,report:args.financialLedger}}:{}),cadence, period, version: METRIC_VERSION, as_of: now, completeness: finalized ? 'finalized' : 'preliminary', location: config.location, metrics, sources, exceptions, coverage: { expected_days: expected.length, available_days: relevant.length, missing_dates: missing }, changes,
    decisions: ['Resolve provisional financial definitions and data exceptions before using this report for budget or expansion decisions.', ...(config.approved ? [] : ['Approve private cadence-specific targets; proposed targets have not been adopted.'])],
    actions: cadence === 'daily' ? ['Review unresolved safety, staffing, system and payment exceptions.'] : [`Select at most ${cadence === 'weekly' ? 'two' : 'three'} initiatives with an owner, evidence window and due date.`, 'Reconcile missing source data and restate affected periods after corrections.'],
    daily: relevant.map(f => ({ date: f.date, detail: { ...f.detail, new_households: f.metrics.find(m => m.id === 'ACQ_NEW_HH')?.value ?? null, admission_receipts_cents: f.metrics.find(m => m.id === 'RECEIPTS_ADMISSION')?.value ?? null } })), cash_forecast: finances.forecast };
}
