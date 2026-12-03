import { requireRevenueContext } from '@/lib/revenue-access';
import { isSameOriginRequest } from '@/lib/request-origin';
import { isUuid } from '@/lib/open-play-reservations';
import { previewPartyDepositTransfer, transferPartyDeposit } from '@/lib/party-deposit-transfer';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;
const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };

export async function POST(req: Request) {
  const context = await requireRevenueContext();
  if (!context.ok) return context.response;
  if (!isSameOriginRequest(req)) return Response.json({ ok: false, error: 'Invalid request origin.' }, { status: 403, headers });
  const body = await req.json().catch(() => null);
  if (!isUuid(String(body?.source_id ?? '')) || !isUuid(String(body?.target_id ?? ''))
    || body.source_id === body.target_id || !['preview', 'transfer'].includes(body?.action)
    || body?.deposit_cents !== 15000) {
    return Response.json({ ok: false, error: 'Choose two party reservations and the USD 150 deposit.' }, { status: 400, headers });
  }
  if (body.action === 'transfer' && body.confirmation !== 'TRANSFER DEPOSIT AND RELEASE SOURCE DATE') {
    return Response.json({ ok: false, error: 'Confirm the deposit transfer and release of the mistaken date.' }, { status: 400, headers });
  }
  if (body.confirmed_target_household_id !== undefined && (!isUuid(body.confirmed_target_household_id)
    || body.family_confirmation !== 'OWNER CONFIRMS BOTH RESERVATIONS ARE FOR THE SAME FAMILY')) {
    return Response.json({ ok: false, error: 'Confirm the destination account belongs to the same family.' }, { status: 400, headers });
  }
  const input = { sourceId: body.source_id, targetId: body.target_id,
    confirmedTargetHouseholdId: body.confirmed_target_household_id };
  try {
    const result = body.action === 'preview'
      ? await previewPartyDepositTransfer(context.admin, input)
      : await transferPartyDeposit(context.admin, input);
    return Response.json({ ok: true, ...result }, { headers });
  } catch (error) {
    console.error('Party deposit transfer requires review', error instanceof Error ? error.message : 'Unknown error');
    return Response.json({ ok: false, error: 'Transfer requires review. Retry the same reservations to recover an interrupted transfer.' }, { status: 409, headers });
  }
}
