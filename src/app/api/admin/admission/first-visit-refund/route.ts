import { requireRevenueContext } from '@/lib/revenue-access';
import { isSameOriginRequest } from '@/lib/request-origin';
import { isUuid } from '@/lib/open-play-reservations';
import { previewApprovedFirstVisitRefund, refundApprovedFirstVisit } from '@/lib/approved-first-visit-refund';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;
const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };
export async function POST(req: Request) {
  const c = await requireRevenueContext();
  if (!c.ok) return c.response;
  if (!isSameOriginRequest(req)) return Response.json({ ok: false, error: 'Owner access required.' }, { status: 403, headers });
  const body = await req.json().catch(() => null);
  if (!isUuid(String(body?.authorization_id ?? '')) || !['preview', 'refund'].includes(body?.action) || (body.action === 'refund' && body.confirmation !== 'REFUND ORIGINAL ADMISSION PAYMENT')) return Response.json({ ok: false, error: 'Choose an approved original-payment refund.' }, { status: 400, headers });
  try {
    if (body.action === 'preview') {
      const p = await previewApprovedFirstVisitRefund(c.admin, body.authorization_id);
      return Response.json({ ok: true, amount_cents: p.a.amount_cents, payment_id: p.payment.id, card_brand: p.payment.card_details?.card?.card_brand, card_last4: p.payment.card_details?.card?.last_4, existing_refund: p.existing ? { id: p.existing.id, status: p.existing.status } : null }, { headers });
    }
    return Response.json({ ok: true, ...await refundApprovedFirstVisit(c.admin, body.authorization_id) }, { headers });
  } catch (error) {
    return Response.json({ ok: false, error: error instanceof Error && !error.message.startsWith('Square request') ? error.message : 'Refund verification failed. Check provider status before retrying.' }, { status: 409, headers });
  }
}
