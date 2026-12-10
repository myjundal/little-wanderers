import type { SupabaseClient } from '@supabase/supabase-js';
import { METRIC_VERSION, type DailyFact, type PrivateConfig, type FinanceInput } from '@/lib/ceo/contracts';
import { type HouseholdDay } from '@/lib/ceo/metrics';
import { readAll } from '@/lib/ceo/data';
import { configSchema, financeSchema } from '@/lib/ceo/validation';
export async function loadConfig(admin: SupabaseClient): Promise<PrivateConfig> {
  const { data, error } = await admin.from('ceo_config').select('config').eq('id', true).single();
  if (error || !data) throw new Error('Command Center storage unavailable.');
  return configSchema.parse(data.config);
}
export async function saveDaily(admin: SupabaseClient, fact: DailyFact, evidence: HouseholdDay[]) {
  const { error } = await admin.rpc('ceo_save_day', { p_date: fact.date, p_version: METRIC_VERSION, p_fact: fact, p_evidence: evidence });
  if (error) throw new Error('Daily snapshot could not be saved.');
}
export async function storedFacts(admin: SupabaseClient) {
  // Composite keys are paged on a unique date after filtering the version.
  const rows = await readAll(admin, 'ceo_daily_facts', 'date,fact', 'date', { version: METRIC_VERSION });
  return rows.map(r => r.fact as DailyFact);
}
export async function storedVisitEvidence(admin: SupabaseClient): Promise<HouseholdDay[]> {
  // Stable composite order; fail closed if the bounded private evidence scan is incomplete.
  const results: HouseholdDay[] = []; let offset = 0;
  for (;;) {
    const { data, error } = await admin.from('ceo_visit_evidence').select('date,household_id,member,paid_cents').eq('version', METRIC_VERSION).order('date').order('household_id').range(offset, offset + 499);
    if (error || !data) throw new Error('Visit evidence is unavailable.');
    results.push(...data.map(r => ({ household: r.household_id, date: r.date, member: r.member, paid_cents: r.paid_cents })));
    if (data.length < 500) return results;
    offset += 500; if (offset > 100000) throw new Error('Visit evidence exceeds reporting limits.');
  }
}
export async function financeFor(admin: SupabaseClient, start: string, end: string): Promise<FinanceInput | undefined> {
  const { data, error } = await admin.from('ceo_finance_inputs').select('input').eq('period_start', start).eq('period_end', end).maybeSingle();
  if (error) throw new Error('Financial input unavailable.');
  return data ? financeSchema.parse(data.input) : undefined;
}
