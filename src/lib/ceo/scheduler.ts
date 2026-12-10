import { randomUUID } from 'node:crypto';
import { alertPendingFailures } from '@/lib/ceo/alerts';
import type { SupabaseClient } from '@supabase/supabase-js';
import { dateKey, dueReports, periodFor, shiftDay, type Cadence } from '@/lib/ceo/dates';
import { METRIC_VERSION } from '@/lib/ceo/contracts';
import { loadConfig, storedFacts } from '@/lib/ceo/store';
import { loadEvidence } from '@/lib/ceo/data';
import { refreshDate, runKey, runReport } from '@/lib/ceo/jobs';
/** Hosted invocation; UTC trigger is only a tick. Business due times are Eastern/DST-aware. */
export async function schedulerTick(admin: SupabaseClient, now: Date) {
  const token = randomUUID(), lock = await admin.rpc('ceo_claim_run', { p_key: 'scheduler-tick', p_token: token, p_force: true });
  if (lock.error) throw new Error('Scheduler lock unavailable.');
  if (!lock.data) return { enabled: true, completed: 0, locked: true };
  try {
    const result = await performTick(admin, now);
    const finish = await admin.rpc('ceo_finish_tick', { p_token: token });
    if (finish.error || !finish.data) throw new Error('Scheduler lock was lost.');
    await alertPendingFailures(admin);
    return result;
  } catch {
    await admin.rpc('ceo_fail_run', { p_key: 'scheduler-tick', p_token: token });
    await alertPendingFailures(admin);
    throw new Error('Scheduler tick failed.');
  }
}
async function performTick(admin: SupabaseClient, now: Date) {
  const config = await loadConfig(admin);
  if (!config.schedules_enabled) return { enabled: false, completed: 0 };
  const due = dueReports(now); if (!due.length) return { enabled: true, completed: 0 };
  const closed = shiftDay(dateKey(now), -1), facts = await storedFacts(admin);
  // One current day and one rolling correction date per tick bounds provider load.
  const current = facts.find(f => f.date === closed), dates: string[] = [];
  if (!current || Date.parse(current.generated_at) < Date.parse(`${dateKey(now)}T00:00:00Z`)) dates.push(closed);
  const correction = facts.filter(f => f.date >= shiftDay(closed, -90) && f.date < closed).sort((a, b) => a.generated_at.localeCompare(b.generated_at))[0];
  if (correction && Date.parse(correction.generated_at) < now.getTime() - 24 * 3600000) dates.push(correction.date);
  const evidence = dates.length ? await loadEvidence(admin) : undefined;
  for (const date of dates) await refreshDate(admin, date, evidence);
  const tasks = [...due];
  // Restate affected saved periods after late corrections; never activate pre-2027 strategic reports.
  for (const date of dates) for (const cadence of ['daily', 'weekly', 'monthly', 'quarterly', 'annual'] as Cadence[]) {
    const period = periodFor(cadence, date);
    if (period.end <= closed && (!['quarterly', 'annual'].includes(cadence) || period.start >= '2027-01-01') && !tasks.some(t => runKey(t.cadence, t.period) === runKey(cadence, period))) tasks.push({ cadence, period });
  }
  const failed = await admin.from('ceo_report_runs').select('run_key').eq('status', 'failed').lte('next_attempt_at', now.toISOString()).limit(5);
  if (failed.error) throw new Error('Retry ledger unavailable.');
  for (const row of failed.data) {
    const [cadence, start, end, version] = row.run_key.split(':');
    if (version === METRIC_VERSION && ['daily','weekly','monthly','quarterly','annual'].includes(cadence) && !tasks.some(t => runKey(t.cadence,t.period) === row.run_key)) tasks.push({ cadence: cadence as Cadence, period: {start,end} });
  }
  let completed = 0;
  for (const task of tasks) {
    const key = runKey(task.cadence, task.period);
    const snapshot = await admin.from('ceo_report_snapshots').select('generated_at').eq('run_key', key).maybeSingle();
    if (snapshot.error) throw new Error('Snapshot ledger unavailable.');
    const affected = dates.some(d => d >= task.period.start && d <= task.period.end);
    const result = await runReport(admin, config, task.cadence, task.period, !!snapshot.data && affected);
    if (result.claimed) completed++;
  }
  return { enabled: true, completed, version: METRIC_VERSION };
}
