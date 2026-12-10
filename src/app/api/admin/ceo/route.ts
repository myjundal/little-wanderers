import { z } from 'zod';
import { requireRevenueContext } from '@/lib/revenue-access';
import { cadences, days, dateKey, lastClosedPeriod, periodFor } from '@/lib/ceo/dates';
import { loadConfig } from '@/lib/ceo/store';
import { previewReport, refreshDate, runKey, runReport } from '@/lib/ceo/jobs';
import { configSchema, financeSchema, initiativeSchema, periodSchema } from '@/lib/ceo/validation';
import { randomUUID } from 'node:crypto';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;
const headers = { 'Cache-Control': 'private, no-store, max-age=0', Vary: 'Cookie', 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer' };
const querySchema = z.object({ cadence: z.enum(cadences).default('daily'), start: z.string().optional(), export: z.enum(['json']).optional() });
async function access() {
  const auth = await requireRevenueContext(); if (!auth.ok) return auth;
  if (process.env.CEO_COMMAND_CENTER_ENABLED !== 'true') return { ok: false as const, response: Response.json({ ok: false, error: 'Command Center has not been enabled.' }, { status: 503, headers }) };
  return auth;
}
export async function GET(req: Request) {
  const context = await access(); if (!context.ok) return context.response;
  try {
    const url = new URL(req.url), parsed = querySchema.safeParse(Object.fromEntries(url.searchParams));
    if (!parsed.success) return Response.json({ ok: false, error: 'Choose a valid cadence and date.' }, { status: 400, headers });
    const { cadence } = parsed.data;
    const period = parsed.data.start ? periodFor(cadence, parsed.data.start) : lastClosedPeriod(cadence, new Date());
    if (period.end >= dateKey(new Date())) return Response.json({ ok: false, error: 'Choose a completed period.' }, { status: 400, headers });
    const config = await loadConfig(context.admin);
    const report = await previewReport(context.admin, config, cadence, period);
    if (parsed.data.export) return new Response(JSON.stringify(report, null, 2), { headers: { ...headers, 'Content-Type': 'application/json', 'Content-Disposition': `attachment; filename="executive-${cadence}-${period.start}.json"` } });
    const [initiatives, runs, snapshot] = await Promise.all([
      context.admin.from('ceo_initiatives').select('id,initiative,revision').order('updated_at', { ascending: false }).limit(100),
      context.admin.from('ceo_report_runs').select('run_key,status,attempts,finished_at,error_code,next_attempt_at').order('started_at', { ascending: false }).limit(20),
      context.admin.from('ceo_report_snapshots').select('generated_at,revision').eq('run_key', runKey(cadence, period)).maybeSingle(),
    ]);
    if (initiatives.error || runs.error || snapshot.error) throw new Error('Private storage unavailable.');
    return Response.json({ ok: true, report, config, initiatives: initiatives.data, runs: runs.data, saved: snapshot.data, writes_enabled: process.env.CEO_COMMAND_CENTER_WRITES_ENABLED === 'true' }, { headers });
  } catch { return Response.json({ ok: false, error: 'Command Center could not load verified data. Check private storage, source permissions and migration status.' }, { status: 503, headers }); }
}
const mutationSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('config'), config: configSchema }).strict(),
  z.object({ action: z.literal('finance'), input: financeSchema }).strict(),
  z.object({ action: z.literal('initiative'), initiative: initiativeSchema, revision: z.number().int().nonnegative() }).strict(),
  z.object({ action: z.literal('refresh'), period: periodSchema }).strict(),
  z.object({ action: z.literal('run'), cadence: z.enum(cadences), period: periodSchema }).strict(),
]);
export async function POST(req: Request) {
  const context = await access(); if (!context.ok) return context.response;
  if (req.headers.get('origin') !== new URL(req.url).origin) return Response.json({ ok: false, error: 'Same-origin request required.' }, { status: 403, headers });
  if (process.env.CEO_COMMAND_CENTER_WRITES_ENABLED !== 'true') return Response.json({ ok: false, error: 'Private reporting writes await release approval.' }, { status: 403, headers });
  if (Number(req.headers.get('content-length') ?? 0) > 64000) return Response.json({ ok: false, error: 'Input too large.' }, { status: 413, headers });
  try {
    const raw = await req.text(); if (raw.length > 64000) return Response.json({ ok: false, error: 'Input too large.' }, { status: 413, headers });
    const parsed = mutationSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return Response.json({ ok: false, error: 'Input failed validation. Check required fields, dates and amounts.' }, { status: 400, headers });
    const body = parsed.data, admin = context.admin;
    if (body.action === 'config') {
      // Schedule activation is a deployment approval step, not a dashboard edit.
      const current = await loadConfig(admin);
      if (body.config.schedules_enabled !== current.schedules_enabled) return Response.json({ ok: false, error: 'Schedule activation requires a separate approved release.' }, { status: 403, headers });
      const result = await admin.from('ceo_config').update({ config: body.config, updated_at: new Date().toISOString() }).eq('id', true); if (result.error) throw new Error('Save failed.');
    } else if (body.action === 'finance') {
      if (body.input.period.end >= dateKey(new Date())) return Response.json({ ok: false, error: 'Financial inputs must cover a closed period.' }, { status: 400, headers });
      const result = await admin.from('ceo_finance_inputs').upsert({ period_start: body.input.period.start, period_end: body.input.period.end, input: body.input, updated_at: new Date().toISOString() }); if (result.error) throw new Error('Save failed.');
    } else if (body.action === 'initiative') {
      const result = await admin.rpc('ceo_save_initiative', { p_id: body.initiative.id || randomUUID(), p_revision: body.revision, p_initiative: body.initiative });
      if (result.error) return Response.json({ ok: false, error: 'Initiative changed elsewhere or the active initiative limit was reached. Refresh and retry.' }, { status: 409, headers });
    } else if (body.action === 'refresh') {
      const dates = days(body.period); if (dates.length > 7 || dates.some(d => d >= dateKey(new Date()))) return Response.json({ ok: false, error: 'Refresh up to seven closed dates at a time.' }, { status: 400, headers });
      for (const date of dates) await refreshDate(admin, date);
    } else {
      // Require whole cadence periods, avoiding arbitrary ranges under a misleading cadence name.
        const canonical = periodFor(body.cadence, body.period.start);
      if (canonical.start !== body.period.start || canonical.end !== body.period.end) return Response.json({ ok: false, error: 'Choose a complete cadence period.' }, { status: 400, headers });
      await runReport(admin, await loadConfig(admin), body.cadence, body.period, true);
    }
    return Response.json({ ok: true }, { headers });
  } catch { return Response.json({ ok: false, error: 'Private reporting update failed. No business transaction was executed.' }, { status: 503, headers }); }
}
