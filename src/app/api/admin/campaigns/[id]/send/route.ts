import { requireOwnerContext } from '@/lib/authz';
import { DELIVERY_BATCH_SIZE, deliverCampaignBatch } from '@/lib/campaign-delivery';
import { getCampaignRecipients, normalizeCampaignTags } from '@/lib/email-campaigns';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function POST(req: Request, { params: pendingParams }: { params: Promise<{ id: string }> }) {
  const { id } = await pendingParams;
  const context = await requireOwnerContext();
  if (!context.ok) return context.response;
  try {
    const body = await req.json() as { dry_run?: boolean; confirm?: boolean; tags?: string[] };
    const tags = normalizeCampaignTags(body.tags);
    if (body.dry_run) {
      const recipients = await getCampaignRecipients(context.admin, id, { tags, includeQueued: true });
      return Response.json({ ok: true, dry_run: true, recipient_count: recipients.length,
        batch_size: DELIVERY_BATCH_SIZE, batches: Math.ceil(recipients.length / DELIVERY_BATCH_SIZE),
        sample: recipients.slice(0, 5).map(item => item.email), tags });
    }
    if (body.confirm !== true) return Response.json({ ok: false, error: 'Please confirm the campaign send.' }, { status: 400 });
    const result = await deliverCampaignBatch(context.admin, id, context.user.id, tags);
    return Response.json(result, { status: result.ok ? 200 : 409 });
  } catch (error) {
    return Response.json({ ok: false, error: error instanceof Error ? error.message : 'Campaign send failed.' }, { status: 500 });
  }
}
