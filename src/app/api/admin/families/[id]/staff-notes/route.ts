import { requireStaffContext } from '@/lib/authz';
import { z } from 'zod';

type Params = { params: Promise<{ id: string }> };
const headers = { 'Cache-Control': 'private, no-store' };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers });
const fields = 'support_flag,concern_flag,support_notes,concern_notes,notes,updated_at';
const schema = z.object({
  support_flag: z.boolean(), concern_flag: z.boolean(),
  support_notes: z.string().trim().max(2000),
  concern_notes: z.string().trim().max(2000),
  notes: z.string().trim().max(4000),
}).strict().refine(value => !value.support_flag || !!value.support_notes, 'Describe the support needed.')
  .refine(value => !value.concern_flag || !!value.concern_notes, 'Describe the concern and relevant facts.');

export async function GET(_: Request, { params }: Params) {
  const context = await requireStaffContext();
  if (!context.ok) return context.response;
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) return json({ ok: false, error: 'Invalid family.' }, 400);
  const { data, error } = await context.admin.from('staff_family_notes').select(fields).eq('household_id', id).maybeSingle();
  if (error) return json({ ok: false, error: 'Unable to load private notes.' }, 500);
  return json({ ok: true, item: data });
}

export async function PUT(request: Request, { params }: Params) {
  const context = await requireStaffContext();
  if (!context.ok) return context.response;
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) return json({ ok: false, error: 'Invalid family.' }, 400);
  const body = schema.safeParse(await request.json().catch(() => null));
  if (!body.success) return json({ ok: false, error: body.error.issues[0]?.message ?? 'Invalid notes.' }, 400);
  const { data: family, error: familyError } = await context.admin.from('households').select('id').eq('id', id).maybeSingle();
  if (familyError) return json({ ok: false, error: 'Unable to verify family.' }, 500);
  if (!family) return json({ ok: false, error: 'Family not found.' }, 404);
  const { data, error } = await context.admin.from('staff_family_notes').upsert({
    household_id: id, ...body.data, updated_at: new Date().toISOString(), updated_by: context.user.id,
  }).select(fields).single();
  if (error) return json({ ok: false, error: 'Unable to save private notes.' }, 500);
  return json({ ok: true, item: data });
}
