import type { SupabaseClient } from '@supabase/supabase-js';
import { sendResendEmail } from '@/lib/email-campaigns';
export function failureAlert(to: string, origin: string, key: string) {
  const url = new URL('/staff/ceo', origin);
  if (url.protocol !== 'https:' || url.username || url.password || !/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(to)) throw new Error('Private alert configuration is invalid.');
  return { to, subject: 'Executive reporting needs attention', html: `<p>An executive reporting job needs attention. Open the private dashboard to review the run ledger.</p><p><a href="${url.href.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}">Open private dashboard</a></p>`, idempotencyKey: `ceo-report-alert/${key}` };
}
/** Off by default. No metrics, family data, provider errors or credentials enter an alert. */
export async function alertPendingFailures(admin: SupabaseClient) {
  if (process.env.CEO_REPORT_ALERTS_ENABLED !== 'true') return;
  const to = process.env.CEO_REPORT_OWNER_EMAIL, origin = process.env.NEXT_PUBLIC_SITE_URL;
  if (!to || !origin) throw new Error('Private owner alert configuration is incomplete.');
  const { data, error } = await admin.from('ceo_report_runs').select('run_key').eq('status', 'failed').is('alerted_at', null).limit(5);
  if (error) throw new Error('Failure alert ledger unavailable.');
  for (const run of data) {
    const reserved = await admin.from('ceo_report_runs').update({ alerted_at: new Date().toISOString() }).eq('run_key', run.run_key).eq('status', 'failed').is('alerted_at', null).select('run_key');
    if (reserved.error || !reserved.data?.length) continue;
    try { await sendResendEmail(failureAlert(to, origin, run.run_key)); }
    catch { await admin.from('ceo_report_runs').update({ alerted_at: null }).eq('run_key', run.run_key).eq('status', 'failed'); }
  }
}
