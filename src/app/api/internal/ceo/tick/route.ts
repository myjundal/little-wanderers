import { createAdminSupabaseClient } from '@/lib/supabase/admin';
import { validJobSecret } from '@/lib/ceo/jobs';
import { schedulerTick } from '@/lib/ceo/scheduler';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;
const headers = { 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex' };
export async function POST(req: Request) {
  if (!validJobSecret(req.headers.get('authorization'), process.env.CEO_REPORT_CRON_SECRET)) return Response.json({ ok: false }, { status: 401, headers });
  if (process.env.CEO_COMMAND_CENTER_ENABLED !== 'true' || process.env.CEO_REPORT_SCHEDULES_ENABLED !== 'true' || process.env.CEO_COMMAND_CENTER_WRITES_ENABLED !== 'true') return Response.json({ ok: false, error: 'Reporting schedules are disabled.' }, { status: 503, headers });
  try { return Response.json({ ok: true, ...await schedulerTick(createAdminSupabaseClient(), new Date()) }, { headers }); }
  catch { return Response.json({ ok: false, error: 'Reporting job failed. Review private run ledger.' }, { status: 503, headers }); }
}
