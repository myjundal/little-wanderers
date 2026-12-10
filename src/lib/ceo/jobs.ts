import {REPORT_VERSION,packageCadence,packageKinds,type PackageKind} from '@/lib/ceo/calendar';
import {loadFinanceRevision,emptyDataset} from '@/lib/ceo/finance/store';
import {financialReport} from '@/lib/ceo/finance/report';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getServiceDayRevenue } from '@/lib/service-day-revenue-data';
import { loadEvidence } from '@/lib/ceo/data';
import { buildDailyFact, cohortMetrics, coverageIsComplete, metric, type Evidence } from '@/lib/ceo/metrics';
import { generateReport } from '@/lib/ceo/reports';
import { type PrivateConfig } from '@/lib/ceo/contracts';
import { dateKey, days, priorPeriod, shiftDay, type Cadence, type Period } from '@/lib/ceo/dates';
import { storedFacts, storedVisitEvidence, saveDaily, loadConfig } from '@/lib/ceo/store';
export const runKey = (cadence: Cadence, p: Period,kind?:PackageKind) => `${kind??cadence}:${p.start}:${p.end}:${REPORT_VERSION}`;
export function parseRunKey(key:string){
 const [prefix,start,end,version,...extra]=key.split(':');
 if(extra.length||version!==REPORT_VERSION)return null;
 const kind=packageKinds.includes(prefix as PackageKind)?prefix as PackageKind:undefined;
 const cadence=kind?packageCadence[kind]:['daily','weekly','monthly','quarterly','annual'].includes(prefix)?prefix as Cadence:null;
 if(!cadence)return null;
 const period={start,end};try{days(period);}catch{return null;}
 return{cadence,period,kind};
}
export function validJobSecret(header: string | null, secret?: string) { if (!secret || secret.length < 32 || !header) return false; const actual = Buffer.from(header), expected = Buffer.from(`Bearer ${secret}`); return actual.length === expected.length && timingSafeEqual(actual, expected); }
export async function refreshDate(admin: SupabaseClient, date: string, input?: Evidence) {
  const evidence = input ?? await loadEvidence(admin);
  let revenue = null; try { revenue = await getServiceDayRevenue(admin, date); } catch { /* Explicit unavailable receipt source below. */ }
  const state = { source: 'square_service_day_receipts', complete: revenue?.complete ?? false, fetched_at: revenue?.generated_at ?? null, rows: revenue?.rows.length ?? 0, note: 'Existing receipt calculator; separate from accounting recognition.' };
  const result = buildDailyFact({ ...evidence, sources: [...evidence.sources, state] }, date, revenue, new Date().toISOString(), await loadConfig(admin));
  await saveDaily(admin, result.fact, result.householdDays);
  return result.fact;
}
export async function previewReport(admin: SupabaseClient, config: PrivateConfig, cadence: Cadence, period: Period) {
  const [facts, evidence, householdDays] = await Promise.all([storedFacts(admin), loadEvidence(admin), storedVisitEvidence(admin)]);
  const prior = priorPeriod(cadence, period);
  let ledger,ledgerUnavailable=false;try{ledger=await loadFinanceRevision(admin);}catch{ledger={revision:0,content_hash:null,dataset:emptyDataset()};ledgerUnavailable=true;}
  const asOf=new Date().toISOString(),financialLedger=financialReport(ledger.dataset,period,asOf),priorFinancialLedger=financialReport(ledger.dataset,prior,asOf);
  const today = dateKey(new Date()), closedThrough = shiftDay(today, -1);
  const cohortStart = evidence.visits.length ? evidence.visits.map(v => dateKey(v.checked_in_at)).sort()[0] : period.start;
  const historyComplete = cohortStart <= closedThrough && coverageIsComplete(facts.filter(f => f.metrics.find(m => m.id === 'VISITS_UNKNOWN')?.value === 0 && f.sources.every(s => s.complete)).map(f => f.date), cohortStart, closedThrough);
  const extra = cohortMetrics(evidence, householdDays, period, closedThrough, historyComplete);
  for (const horizon of [30, 60]) {
    const upcoming = evidence.parties.filter(p => p.square_environment !== 'sandbox' && p.status === 'confirmed' && dateKey(p.start_time) > period.end && dateKey(p.start_time) <= shiftDay(period.end, horizon));
    const sourceOk = evidence.sources.some(s => s.source === 'party_bookings' && s.complete);
    // Current status is a current pipeline view; never invent historical status at a past report date.
    const current = period.end === closedThrough;
    extra.push(metric(`PARTY_PIPELINE_${horizon}`, `Confirmed party pipeline next ${horizon} days`, sourceOk && current ? upcoming.length : null, 'count', 'Current confirmed events by event date; historical pipeline snapshots unavailable.'));
    extra.push(metric(`PARTY_PIPELINE_VALUE_${horizon}`, `Quoted party pipeline next ${horizon} days`, sourceOk && current && upcoming.every(p => p.price_quote_cents !== null) ? upcoming.reduce((s, p) => s + p.price_quote_cents!, 0) : null, 'cents', 'Quoted amount, not verified contracted net sales or cash; deposits excluded from this count.'));
  }
  const report = generateReport({ cadence, period, facts, config, now: new Date().toISOString(), extra,financialLedger,priorFinancialLedger,ledgerRevision:{revision:ledger.revision,content_hash:ledger.content_hash} });
  if(ledgerUnavailable)report.exceptions.push('Financial ledger storage unavailable; no legacy estimate substituted.');
  if (!historyComplete) report.exceptions.push('Complete historical paid-visit evidence is not available; paid retention and cohort revenue remain unavailable.');
  const ops = await admin.from('ceo_ops_events').select('kind,severity,resolved_at,checks').gte('business_date', period.start).lte('business_date', period.end);
  if (ops.error) report.exceptions.push('Operational checklists/issues could not be loaded.');
  else {
    const issues = ops.data.filter(r => r.kind === 'issue' && !r.resolved_at);
    report.exceptions.push(...(['critical', 'material'] as const).flatMap(level => { const count = issues.filter(i => i.severity === level).length; return count ? [`${count} unresolved ${level} operational issues in period; review staff issue log.`] : []; }));
    const time = ops.data.filter(r => r.kind === 'owner_time');
    if (time.length) report.metrics = report.metrics.map(m => m.id === 'OPS_OWNER' ? { ...m, value: time.reduce((s, r) => s + Number(r.checks.routine_minutes ?? 0), 0) / 60, quality: 'provisional', note: `${time.length} owner time entries; incomplete logging possible.` } : m);
  }
  return report;
}
export async function runReport(admin: SupabaseClient, config: PrivateConfig, cadence: Cadence, period: Period, force = false,kind?:PackageKind) {
  days(period); if (period.end >= dateKey(new Date())) throw new Error('Choose a closed period.');
  const key = runKey(cadence, period,kind), token = randomUUID();
  const claim = await admin.rpc('ceo_claim_run', { p_key: key, p_token: token, p_force: force });
  if (claim.error) throw new Error('Run ledger unavailable.');
  if (!claim.data) return { claimed: false, key };
  try {
    const report = await previewReport(admin, config, cadence, period);
    if(kind)report.report_type=kind;
    const saved = await admin.rpc('ceo_complete_run', { p_key: key, p_token: token, p_report: report });
    if (saved.error || !saved.data) throw new Error('Report lease expired.');
    return { claimed: true, key, report };
  } catch {
    await admin.rpc('ceo_fail_run', { p_key: key, p_token: token });
    throw new Error('Report generation failed; retry is recorded in the private run ledger.');
  }
}
