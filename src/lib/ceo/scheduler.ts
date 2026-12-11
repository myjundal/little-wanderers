import { randomUUID } from 'node:crypto';
import { alertPendingFailures } from '@/lib/ceo/alerts';
import type { SupabaseClient } from '@supabase/supabase-js';
import { dateKey, shiftDay,validDate } from '@/lib/ceo/dates';
import { duePackages, REPORT_VERSION } from '@/lib/ceo/calendar';
import { loadFinanceRevision } from '@/lib/ceo/finance/store';
import { loadConfig, storedFacts } from '@/lib/ceo/store';
import { loadEvidence } from '@/lib/ceo/data';
import { refreshDate, runKey, runReport, parseRunKey } from '@/lib/ceo/jobs';
import {publishPendingReports} from '@/lib/ceo/delivery';
/** Hosted invocation; UTC trigger is only a tick. Business due times are Eastern/DST-aware. */
export async function schedulerTick(admin: SupabaseClient, now: Date) {
  const config = await loadConfig(admin);
  if (!config.schedules_enabled) return { enabled: false, completed: 0 };
  const token = randomUUID(), lock = await admin.rpc('ceo_claim_run', { p_key: 'scheduler-tick', p_token: token, p_force: true });
  if (lock.error) throw new Error('Scheduler lock unavailable.');
  if (!lock.data) return { enabled: true, completed: 0, locked: true };
  try {
    const result = await performTick(admin, now);
    const delivery=await publishPendingReports(admin);
    const finish = await admin.rpc('ceo_finish_tick', { p_token: token });
    if (finish.error || !finish.data) throw new Error('Scheduler lock was lost.');
    await alertPendingFailures(admin);
    return {...result,delivery};
  } catch {
    await admin.rpc('ceo_fail_run', { p_key: 'scheduler-tick', p_token: token });
    await alertPendingFailures(admin);
    throw new Error('Scheduler tick failed.');
  }
}
async function performTick(admin: SupabaseClient, now: Date) {
  const config = await loadConfig(admin);
  if (!config.schedules_enabled) return { enabled: false, completed: 0 };
  const due = duePackages(now); if (!due.length) return { enabled: true, completed: 0 };
  const closed = shiftDay(dateKey(now), -1), facts = await storedFacts(admin);
  // Current day plus one missing historical date bootstrap due periods without an unbounded provider scan.
  const current = facts.find(f => f.date === closed), dates: string[] = [];
  if (!current || Date.parse(current.generated_at) < Date.parse(`${dateKey(now)}T00:00:00Z`)) dates.push(closed);
  const floor=process.env.CEO_REPORT_HISTORY_START;
  if(floor&&validDate(floor)&&floor<=closed){
    let candidate=floor<shiftDay(closed,-365)?shiftDay(closed,-365):floor;const known=new Set(facts.map(f=>f.date));
    // Bounded to one year; larger historical imports need an explicit backfill job.
    for(let i=0;i<366&&candidate<closed;i++,candidate=shiftDay(candidate,1))if(!known.has(candidate)){dates.push(candidate);break;}
  }
  const correction = facts.filter(f => f.date >= shiftDay(closed, -90) && f.date < closed).sort((a, b) => a.generated_at.localeCompare(b.generated_at))[0];
  if (dates.length<2&&correction&&Date.parse(correction.generated_at)<now.getTime()-24*3600000)dates.push(correction.date);
  const evidence = dates.length ? await loadEvidence(admin) : undefined;
  for (const date of dates) await refreshDate(admin, date, evidence);
  const tasks = new Map(due.map(task => [runKey(task.cadence,task.period,task.kind), {cadence:task.cadence,period:task.period,kind:task.kind as import('@/lib/ceo/calendar').PackageKind|undefined}]));
  // Only restate published packages; corrections cannot publish a month before its due date.
  const saved = await admin.from('ceo_report_snapshots').select('run_key,period_start,period_end').gte('period_end',shiftDay(closed,-90)).lte('period_start',closed).limit(1000);
  if (saved.error || saved.data.length===1000) throw new Error('Correction snapshot inventory incomplete.');
  for (const row of saved.data) {
    const task=parseRunKey(row.run_key);
    if(task && task.period.end<=closed && dates.some(d=>d>=task.period.start&&d<=task.period.end)) tasks.set(row.run_key,task);
  }
  const failed = await admin.from('ceo_report_runs').select('run_key').eq('status', 'failed').lte('next_attempt_at', now.toISOString()).limit(5);
  if (failed.error) throw new Error('Retry ledger unavailable.');
  for (const row of failed.data) {
    const task=parseRunKey(row.run_key);
    if(task && task.period.end<=closed) tasks.set(row.run_key,task);
  }
  let contentHash:string|null=null;
  try { contentHash=(await loadFinanceRevision(admin)).content_hash; } catch { /* Preview marks unavailable ledger explicitly. */ }
  let completed = 0;
  for (const [key,task] of tasks) {
    const snapshot = await admin.from('ceo_report_snapshots').select('report').eq('run_key', key).maybeSingle();
    if (snapshot.error) throw new Error('Snapshot ledger unavailable.');
    const affected = dates.some(d => d >= task.period.start && d <= task.period.end);
    const ledgerChanged=!!snapshot.data && snapshot.data.report.financial_ledger?.content_hash!==contentHash;
    const result = await runReport(admin, config, task.cadence, task.period, !!snapshot.data && (affected || ledgerChanged), task.kind);
    if (result.claimed) completed++;
  }
  return { enabled: true, completed, version: REPORT_VERSION, late_packages: due.filter(d=>d.late).map(d=>d.kind) };
}
