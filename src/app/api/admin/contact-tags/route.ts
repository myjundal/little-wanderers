import { requireStaffContext, requireOwnerContext } from '@/lib/authz';
import { loadCampaignAccountAudience, normalizeContactEmail, loadCampaignRows, MEMBER_CAMPAIGN_TAG, syncMemberContacts, syncWaitlistContacts } from '@/lib/email-campaigns';

export const dynamic = 'force-dynamic';

const DEFAULT_TAGS = [MEMBER_CAMPAIGN_TAG, 'customer', 'waitlist', 'party_early_access'];

async function loadContactTagSummary(context: Awaited<ReturnType<typeof requireStaffContext>> & { ok: true }, excludedEmails: Set<string>) {
  const [tagRows, contacts] = await Promise.all([
    loadCampaignRows<{ tag: string; contact_id: string }>(context.admin, 'contact_tags', 'tag,contact_id', ['contact_id', 'tag']),
    loadCampaignRows<{ id: string; email: string; unsubscribed_at: string | null; bounced_at: string | null; complained_at: string | null }>(
      context.admin, 'contacts', 'id,email,unsubscribed_at,bounced_at,complained_at'
    ),
  ]);

  const eligibleIds = new Set(contacts
    .filter(contact => !excludedEmails.has(normalizeContactEmail(contact.email)) && !contact.unsubscribed_at && !contact.bounced_at && !contact.complained_at)
    .map(contact => contact.id));
  const counts = new Map<string, number>();

  (tagRows ?? []).forEach((row) => {
    if (!eligibleIds.has(row.contact_id as string)) return;
    const tag = row.tag as string;
    counts.set(tag, (counts.get(tag) ?? 0) + 1);
  });

  const allTags = [...new Set([...DEFAULT_TAGS, ...counts.keys()])].sort((a, b) => a.localeCompare(b));

  return {
    total_count: eligibleIds.size,
    tags: allTags.map((tag) => ({ tag, count: counts.get(tag) ?? 0 })),
  };
}

export async function GET() {
  const context = await requireStaffContext();
  if (!context.ok) return context.response;

  try {
    const audience = await loadCampaignAccountAudience(context.admin);
    await syncMemberContacts(context.admin, audience);
    const summary = await loadContactTagSummary(context, audience.excludedEmails);

    return Response.json({
      ok: true,
      ...summary,
    });
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : 'unknown error';
    return Response.json({ ok: false, error: message }, { status: 500 });
  }
}

export async function POST() {
  const context = await requireOwnerContext();
  if (!context.ok) return context.response;

  try {
    const audience = await loadCampaignAccountAudience(context.admin);
    const [sync, member_sync] = await Promise.all([
      syncWaitlistContacts(context.admin),
      syncMemberContacts(context.admin, audience),
    ]);
    const summary = await loadContactTagSummary(context, audience.excludedEmails);

    return Response.json({
      ok: true,
      ...summary,
      sync,
      member_sync,
    });
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : 'unknown error';
    return Response.json({ ok: false, error: message }, { status: 500 });
  }
}
