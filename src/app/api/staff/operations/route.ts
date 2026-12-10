import { requireStaffContext } from '@/lib/authz';
import { requireRevenueContext } from '@/lib/revenue-access';
import { dateKey } from '@/lib/ceo/dates';
import { opsSchema } from '@/lib/ceo/validation';
export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie', 'X-Robots-Tag': 'noindex' };
export async function GET() {
  const context = await requireStaffContext(); if (!context.ok) return context.response;
  if (process.env.CEO_COMMAND_CENTER_ENABLED !== 'true') return Response.json({ ok: false }, { status: 503, headers });
  const { data, error } = await context.admin.from('ceo_ops_events').select('id,kind,severity,summary,checks,resolved_at,created_at').eq('business_date', dateKey(new Date())).neq('kind', 'owner_time').order('created_at', { ascending: false }).limit(100);
  if (error) return Response.json({ ok: false, error: 'Operations log unavailable.' }, { status: 503, headers });
  return Response.json({ ok: true, events: data, writes_enabled: process.env.CEO_COMMAND_CENTER_WRITES_ENABLED === 'true' }, { headers });
}
export async function POST(req: Request) {
  const context = await requireStaffContext(); if (!context.ok) return context.response;
  if (process.env.CEO_COMMAND_CENTER_ENABLED !== 'true' || process.env.CEO_COMMAND_CENTER_WRITES_ENABLED !== 'true') return Response.json({ ok: false, error: 'Operational logging awaits release approval.' }, { status: 403, headers });
  if (req.headers.get('origin') !== new URL(req.url).origin) return Response.json({ ok: false }, { status: 403, headers });
  try {
    const raw = await req.text(); if (raw.length > 8000) return Response.json({ ok: false }, { status: 413, headers });
    const body = JSON.parse(raw);
    if (body.action === 'resolve' && typeof body.id === 'string' && /^[0-9a-f-]{36}$/i.test(body.id)) {
      const result = await context.admin.from('ceo_ops_events').update({ resolved_at: new Date().toISOString() }).eq('id', body.id).eq('kind', 'issue');
      if (result.error) throw new Error('Resolution failed.');
    } else {
      const input = opsSchema.safeParse(body);
      if (!input.success) return Response.json({ ok: false, error: 'Check all required fields.' }, { status: 400, headers });
      if (input.data.kind === 'owner_time' && !(await requireRevenueContext()).ok) return Response.json({ ok: false }, { status: 403, headers });
      if (input.data.business_date !== dateKey(new Date())) return Response.json({ ok: false, error: 'Use today’s business date.' }, { status: 400, headers });
      const saved = await context.admin.from('ceo_ops_events').insert({ ...input.data, actor_id: context.user.id });
      if (saved.error) throw new Error('Save failed.');
    }
    return Response.json({ ok: true }, { headers });
  } catch { return Response.json({ ok: false, error: 'Could not save operational log.' }, { status: 503, headers }); }
}
