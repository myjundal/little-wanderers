import { requireStaffContext } from '@/lib/authz';
import { z } from 'zod';

export async function GET(request: Request) {
  const context = await requireStaffContext();
  if (!context.ok) return context.response;
  const headers = { 'Cache-Control': 'private, no-store' };
  const ids = z.array(z.uuid()).min(1).max(100).safeParse(new URL(request.url).searchParams.get('ids')?.split(',') ?? []);
  if (!ids.success) return Response.json({ ok: false, error: 'Invalid families.' }, { status: 400, headers });
  const { data, error } = await context.admin.from('staff_family_notes').select('household_id,support_flag,concern_flag').in('household_id', ids.data);
  if (error) return Response.json({ ok: false, error: 'Unable to load private flags.' }, { status: 500, headers });
  return Response.json({ ok: true, items: data ?? [] }, { headers });
}
