import { requireOwnerContext } from '@/lib/authz';
import { sameOrigin } from '@/lib/staff-kiosk';
import { isUuid } from '@/lib/open-play-reservations';
import { grantAdmissionCredit } from '@/lib/admission-credits';

export async function POST(req: Request) {
  if (!sameOrigin(req)) return Response.json({ ok: false, error: 'Invalid request origin.' }, { status: 403 });
  const context = await requireOwnerContext();
  if (!context.ok) return context.response;
  const body = await req.json().catch(() => null);
  if (!isUuid(String(body?.reservation_id ?? '')) || typeof body?.reason !== 'string' || body.reason.trim().length < 10 || body.reason.length > 1000)
    return Response.json({ ok: false, error: 'Choose the paid reservation and enter the transfer reason.' }, { status: 400 });
  try {
    return Response.json({ ok: true, ...await grantAdmissionCredit(context.admin, body.reservation_id, context.user.id, body.reason.trim()) }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    return Response.json({ ok: false, error: error instanceof Error ? error.message : 'Unable to transfer admission.' }, { status: 409 });
  }
}
