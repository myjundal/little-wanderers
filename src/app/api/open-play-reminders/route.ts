import { createAdminSupabaseClient } from '@/lib/supabase/admin';
import { authorizeOpenPlayReminderTrigger } from '@/lib/open-play-reminder-auth';
import { runOpenPlayReminders } from '@/lib/open-play-reminders';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;
const headers = { 'cache-control': 'private, no-store' };
export async function POST(req: Request) {
  if (!authorizeOpenPlayReminderTrigger(req)) return Response.json({ ok: false, error: 'unauthorized' }, { status: 401, headers });
  const input = await req.json().catch(() => null);
  if (typeof input?.dry_run !== 'boolean') return Response.json({ ok: false, error: 'Specify dry_run.' }, { status: 400, headers });
  if (process.env.VERCEL_ENV !== 'production') return Response.json({ ok: false, error: 'Production only.' }, { status: 409, headers });
  try {
    const result = await runOpenPlayReminders({ db: createAdminSupabaseClient(), dryRun: input.dry_run });
    return Response.json(result, { status: result.ok ? 200 : 503, headers });
  } catch { return Response.json({ ok: false, error: 'Unable to verify reminder run.' }, { status: 503, headers }); }
}
