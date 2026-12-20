import { z } from 'zod';
import { requireStaffContext } from '@/lib/authz';
import { identityName, reconcileGuestWaiverFamily } from '@/lib/guest-family-reconciliation';
import { getWaiverStatus, WAIVER_STATUS_SELECT } from '@/lib/waivers';

type Params = { params: Promise<{ id: string }> };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
const schema = z.object({ waiver_id: z.uuid(), confirmed: z.literal(true) }).strict();

export async function GET(_: Request, { params }: Params) {
  const context = await requireStaffContext();
  if (!context.ok) return context.response;
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) return json({ ok: false, error: 'Invalid family.' }, 400);
  try {
    const { data: family, error } = await context.admin.from('households').select('id,email,phone').eq('id', id).maybeSingle();
    const { data: guardians, error: peopleError } = await context.admin.from('people').select('first_name,last_name').eq('household_id', id).eq('role', 'adult');
    if (error || peopleError || !family) throw Error('Unable to review this family.');
    const names = (guardians ?? []).map(p => identityName(`${p.first_name} ${p.last_name ?? ''}`));
    const phone = (value: string | null) => (value ?? '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
    const items = [];
    for (let offset = 0; ; offset += 500) {
      const { data, error } = await context.admin.from('waivers')
        .select(`id,household_id,parent_name,email,phone,electronic_signature,agreement_snapshot,${WAIVER_STATUS_SELECT}`)
        .eq('source', 'guest_website').gte('signed_at', new Date(Date.now() - 90 * 86400000).toISOString())
        .order('id').range(offset, offset + 499);
      if (error || !data) throw Error('Unable to review signed waivers.');
      for (const waiver of data) {
        if (waiver.household_id === id || !waiver.electronic_signature || getWaiverStatus([waiver]).status !== 'completed') continue;
        const sameEmail = family.email && waiver.email?.trim().toLowerCase() === family.email.trim().toLowerCase();
        const samePhone = phone(family.phone) && phone(family.phone) === phone(waiver.phone);
        if (!sameEmail && !samePhone && !names.includes(identityName(waiver.parent_name))) continue;
        const plan = await reconcileGuestWaiverFamily(context.admin, waiver.id, false);
        if (plan.status !== 'match' || plan.household_id !== id) continue;
        items.push({ id: waiver.id, parent_name: waiver.parent_name, signature: waiver.electronic_signature, signed_at: waiver.signed_at,
          expires_at: waiver.waiver_expires_at, children: (waiver.agreement_snapshot?.children ?? []).map((child: { first_name: string; last_name: string; birthdate: string }) => ({
            name: `${child.first_name} ${child.last_name}`, birthdate: child.birthdate,
          })) });
      }
      if (data.length < 500) break;
    }
    return json({ ok: true, items });
  } catch (error) { return json({ ok: false, error: error instanceof Error ? error.message : 'Unable to review waivers.' }, 500); }
}

export async function POST(request: Request, { params }: Params) {
  const context = await requireStaffContext();
  if (!context.ok) return context.response;
  const { id } = await params;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!z.uuid().safeParse(id).success || !parsed.success) return json({ ok: false, error: 'Confirm the signed waiver first.' }, 400);
  try {
    const { data: waiver, error } = await context.admin.from('waivers')
      .select(`household_id,electronic_signature,${WAIVER_STATUS_SELECT}`).eq('id', parsed.data.waiver_id).maybeSingle();
    if (error || !waiver?.electronic_signature || getWaiverStatus([waiver]).status !== 'completed') return json({ ok: false, error: 'A current signed waiver is required.' }, 409);
    const plan = await reconcileGuestWaiverFamily(context.admin, parsed.data.waiver_id, false);
    if (!['match', 'linked'].includes(plan.status) || plan.household_id !== id) return json({ ok: false, error: 'Family details do not uniquely match. Ask an owner to review the records.' }, 409);
    const result = await reconcileGuestWaiverFamily(context.admin, parsed.data.waiver_id, true, false, context.user.id, id);
    if (result.status !== 'linked' || result.household_id !== id) return json({ ok: false, error: 'Family records changed. Review again.' }, 409);
    return json({ ok: true });
  } catch { return json({ ok: false, error: 'Unable to finish linking. Refresh and retry.' }, 500); }
}
