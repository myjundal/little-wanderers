import { WANDERLIST_CUTOFF } from '@/lib/signup-policy';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isLikelyEmail, normalizeWaitlistEmail } from '@/lib/waitlist';

export const CAMPAIGN_BATCH_SIZE = 100;
export const MEMBER_CAMPAIGN_TAG = 'registered_member';
export const DEFAULT_MARKETING_ADDRESS = "Little Wanderers, Bishop's Corner, West Hartford, CT";
const ALWAYS_INCLUDED_CAMPAIGN_EMAILS: string[] = [];
const ADMIN_ONLY_CAMPAIGN_EMAILS = new Set(['myjundal11@gmail.com', 'sojungkim0917@gmail.com', 'hello@thelittlewanderers.com']);

export type CampaignRecipient = {
  id: string;
  email: string;
  first_name: string | null;
  last_name: string | null;
  unsubscribe_token: string;
};

export type EmailCampaign = {
  id: string;
  name: string;
  subject: string;
  preview_text: string;
  body_html: string;
  status: 'draft' | 'sending' | 'sent';
  test_sent_at: string | null;
  sent_at: string | null;
  created_at: string;
  updated_at: string;
};

type SendEmailInput = {
  to: string;
  subject: string;
  html: string;
  idempotencyKey?: string;
  from?: string;
};

export function normalizeContactEmail(input: string) {
  return normalizeWaitlistEmail(input);
}

export function parseCampaignPayload(body: Record<string, unknown>) {
  const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : 'Untitled campaign';
  const subject = typeof body.subject === 'string' ? body.subject.trim() : '';
  const preview_text = typeof body.preview_text === 'string' ? body.preview_text.trim() : '';
  const body_html = typeof body.body_html === 'string' ? body.body_html.trim() : '';

  if (!subject) return { error: 'Subject is required.' } as const;
  if (!body_html) return { error: 'Email body is required.' } as const;

  return { data: { name, subject, preview_text, body_html } } as const;
}

export function validateEmail(input: string) {
  const email = input.trim().toLowerCase();
  if (!isLikelyEmail(email)) return null;
  return email;
}

export function chunkArray<T>(items: T[], size: number) {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}

type WaitlistContactInput = {
  email: string;
  normalized_email: string;
  first_name: string | null;
  last_name: string | null;
  source?: string | null;
  id?: string | null;
  created_at?: string;
};

type ContactLookupRow = {
  id: string;
  normalized_email: string;
};

// PostgREST caps unpaginated reads; audiences must include every page.
export async function loadCampaignRows<T>(
  admin: SupabaseClient,
  table: string,
  fields: string,
  orderKeys = ['id']
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += 500) {
    let query = admin.from(table).select(fields);
    for (const key of orderKeys) query = query.order(key, { ascending: true });
    const { data, error } = await query.range(from, from + 499);
    if (error) throw new Error(error.message);
    const page = (data ?? []) as T[];
    rows.push(...page);
    if (page.length < 500) return rows;
  }
}

const INTERNAL_CAMPAIGN_ROLES = new Set(['owner', 'admin', 'staff', 'instructor']);

type CampaignAccountAudience = {
  memberEmails: Map<string, string>;
  excludedEmails: Set<string>;
  memberCount: number;
};

// Use both role stores, including additional instructor/staff permissions.
// Apply these exclusions to every audience, including old Wanderlist contacts.
export async function loadCampaignAccountAudience(admin: SupabaseClient): Promise<CampaignAccountAudience> {
  const [roles, extraRoles, members, households] = await Promise.all([
    loadCampaignRows<{ id: string; role: string }>(admin, 'roles', 'id,role'),
    loadCampaignRows<{ user_id: string; role: string }>(admin, 'user_roles', 'user_id,role', ['user_id', 'role']),
    loadCampaignRows<{ user_id: string | null; household_id: string }>(admin, 'household_members', 'user_id,household_id'),
    loadCampaignRows<{ id: string; email: string | null }>(admin, 'households', 'id,email'),
  ]);
  const internalUsers = new Set([
    ...roles.filter(row => INTERNAL_CAMPAIGN_ROLES.has(row.role)).map(row => row.id),
    ...extraRoles.filter(row => INTERNAL_CAMPAIGN_ROLES.has(row.role)).map(row => row.user_id),
  ]);
  const excludedEmails = new Set(ADMIN_ONLY_CAMPAIGN_EMAILS);
  const memberEmails = new Map<string, string>();
  const userIds = new Set<string>();
  const addEmail = (input: string | null | undefined, internal = false) => {
    const email = input && validateEmail(input);
    if (!email) return;
    const normalized = normalizeContactEmail(email);
    if (internal) excludedEmails.add(normalized);
    else memberEmails.set(normalized, email);
  };
  for (let page = 1; ; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 500 });
    if (error) throw new Error(error.message);
    for (const user of data.users) {
      if (user.is_anonymous) continue;
      const internal = internalUsers.has(user.id);
      if (!internal) userIds.add(user.id);
      addEmail(user.email, internal);
    }
    if (data.users.length < 500) break;
  }

  // Phone signups supply email during onboarding. Guest-only families have no
  // registered user. Staff household addresses must also be excluded.
  const memberHouseholds = new Set(members.filter(row => row.user_id && userIds.has(row.user_id)).map(row => row.household_id));
  const internalHouseholds = new Set(members.filter(row => row.user_id && internalUsers.has(row.user_id)).map(row => row.household_id));
  for (const household of households) {
    if (internalHouseholds.has(household.id)) addEmail(household.email, true);
    else if (memberHouseholds.has(household.id)) addEmail(household.email);
  }
  for (const email of excludedEmails) memberEmails.delete(email);
  return { memberEmails, excludedEmails, memberCount: userIds.size };
}

export async function syncMemberContacts(admin: SupabaseClient, source?: CampaignAccountAudience) {
  const audience = source ?? await loadCampaignAccountAudience(admin);
  const emails = audience.memberEmails;
  let taggedCount = 0;
  for (const entries of chunkArray([...emails], 500)) {
    const { error: insertError } = await admin.from('contacts').upsert(entries.map(([normalized_email, email]) => ({
      email,
      normalized_email,
      source: MEMBER_CAMPAIGN_TAG,
    })), { onConflict: 'normalized_email', ignoreDuplicates: true });
    if (insertError) throw new Error(insertError.message);

    // Never overwrite an existing contact's unsubscribe or delivery status.
    const { data, error } = await admin.from('contacts').select('id').in('normalized_email', entries.map(([email]) => email));
    if (error) throw new Error(error.message);
    const tags = (data ?? []).map(row => ({ contact_id: row.id, tag: MEMBER_CAMPAIGN_TAG }));
    if (tags.length) {
      const { error: tagError } = await admin.from('contact_tags').upsert(tags, { onConflict: 'contact_id,tag' });
      if (tagError) throw new Error(tagError.message);
    }
    taggedCount += tags.length;
  }
  return { member_count: audience.memberCount, contact_count: emails.size, tagged_count: taggedCount };
}

function toWaitlistContactRows(rows: WaitlistContactInput[]) {
  const rowsByEmail = new Map<string, {
    email: string;
    normalized_email: string;
    first_name: string | null;
    last_name: string | null;
    source: string;
    raw_metadata: Record<string, unknown>;
  }>();

  rows.forEach((row) => {
    if (!row.normalized_email || !row.email) return;
    rowsByEmail.set(row.normalized_email, {
      email: row.email,
      normalized_email: row.normalized_email,
      first_name: row.first_name,
      last_name: row.last_name,
      source: 'waitlist',
      raw_metadata: {
        waitlist_entry_id: row.id ?? undefined,
        waitlist_source: row.source ?? 'waitlist',
      },
    });
  });

  return [...rowsByEmail.values()];
}

export async function syncWaitlistContacts(
  admin: SupabaseClient,
  waitlistRows?: WaitlistContactInput[]
) {
  let sourceRows = waitlistRows;

  if (!sourceRows) {
    const allRows: WaitlistContactInput[] = [];
    const pageSize = 1000;

    for (let from = 0; ; from += pageSize) {
      const { data, error } = await admin
        .from('waitlist_entries')
        .select('id,email,normalized_email,first_name,last_name,source,created_at')
        .lt('created_at', WANDERLIST_CUTOFF)
        .order('created_at', { ascending: true })
        .range(from, from + pageSize - 1);

      if (error) throw new Error(error.message);

      const page = (data ?? []) as WaitlistContactInput[];
      allRows.push(...page);
      if (page.length < pageSize) break;
    }

    sourceRows = allRows;
  }

  sourceRows = sourceRows.filter((row) => row.created_at && new Date(row.created_at).getTime() < new Date(WANDERLIST_CUTOFF).getTime());
  const contactRows = toWaitlistContactRows(sourceRows);
  if (contactRows.length === 0) {
    return { waitlist_count: sourceRows.length, contact_count: 0, tagged_count: 0 };
  }

  const { error: insertError } = await admin
    .from('contacts')
    .upsert(contactRows, { onConflict: 'normalized_email', ignoreDuplicates: true });

  if (insertError) throw new Error(insertError.message);

  const contactsByEmail = new Map<string, ContactLookupRow>();
  for (const chunk of chunkArray(contactRows, 500)) {
    const { data, error } = await admin
      .from('contacts')
      .select('id,normalized_email')
      .in('normalized_email', chunk.map((row) => row.normalized_email));

    if (error) throw new Error(error.message);
    ((data ?? []) as ContactLookupRow[]).forEach((contact) => {
      contactsByEmail.set(contact.normalized_email, contact);
    });
  }

  const tagRows = [...contactsByEmail.values()].map((contact) => ({
    contact_id: contact.id,
    tag: 'waitlist',
  }));

  if (tagRows.length > 0) {
    const { error: tagError } = await admin
      .from('contact_tags')
      .upsert(tagRows, { onConflict: 'contact_id,tag' });

    if (tagError) throw new Error(tagError.message);
  }

  return {
    waitlist_count: sourceRows.length,
    contact_count: contactsByEmail.size,
    tagged_count: tagRows.length,
  };
}

function escapeHtml(input: string) {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function normalizeEmailBodyHtml(input: string) {
  return input
    .replace(/font-family\s*:\s*[^;"']+;?/gi, '')
    .replace(/\sstyle=(["'])\s*\1/gi, '');
}

export function renderMarketingEmail(input: {
  campaign: Pick<EmailCampaign, 'subject' | 'preview_text' | 'body_html'>;
  unsubscribeUrl: string;
  physicalAddress?: string;
}) {
  const address = input.physicalAddress?.trim() || process.env.MARKETING_PHYSICAL_ADDRESS || DEFAULT_MARKETING_ADDRESS;
  const bodyHtml = normalizeEmailBodyHtml(input.campaign.body_html);
  const preheader = input.campaign.preview_text
    ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${escapeHtml(input.campaign.preview_text)}</div>`
    : '';

  return `<!doctype html>
<html>
  <body style="margin:0;padding:0;background:#ffffff;color:#4f3f82;font-family:Arial,Helvetica,sans-serif;">
    ${preheader}
    <main style="max-width:640px;margin:0 auto;background:#ffffff;background-color:#ffffff;padding:24px;line-height:1.6;font-family:Arial,Helvetica,sans-serif;">
      <div style="font-family:Arial,Helvetica,sans-serif;color:#4f3f82;line-height:1.6;">
        ${bodyHtml}
      </div>
      <hr style="border:0;border-top:1px solid #eadff3;margin:28px 0 16px;" />
      <p style="font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#6d6480;margin:0 0 8px;">
        You are receiving this because you joined Little Wanderers updates.
      </p>
      <p style="font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#6d6480;margin:0 0 8px;">
        ${escapeHtml(address)}
      </p>
      <p style="font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#6d6480;margin:0;">
        <a href="${input.unsubscribeUrl}" style="color:#5f3da4;">Unsubscribe</a>
      </p>
    </main>
  </body>
</html>`;
}

export async function sendResendEmail(input: SendEmailInput) {
  const resendKey = process.env.RESEND_API_KEY;
  if (!resendKey) return { ok: false as const, error: 'RESEND_API_KEY is not configured.' };

  const from = input.from ?? process.env.RESEND_FROM_EMAIL ?? 'Little Wanderers <onboarding@resend.dev>';
  const request = {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${resendKey}`,
      'content-type': 'application/json',
      ...(input.idempotencyKey ? { 'Idempotency-Key': input.idempotencyKey } : {}),
    },
    body: JSON.stringify({
      from,
      to: [input.to],
      subject: input.subject,
      html: input.html,
    }),
  };
  // Only retry keyed requests: an uncertain response must not send duplicate emails.
  const attempts = input.idempotencyKey ? 3 : 1;
  for (let attempt = 0; attempt < attempts; attempt++) {
    let retryable = false;
    let error = 'Failed to send email.';
    let code: string | undefined;
    try {
      const res = await fetch('https://api.resend.com/emails', {
        ...request,
        ...(input.idempotencyKey ? { signal: AbortSignal.timeout(8000) } : {}),
      });
      const text = await res.text();
      let parsed: { id?: string; message?: string; error?: string; name?: string } = {};
      if (text) {
        try { parsed = JSON.parse(text); } catch { parsed = { message: text }; }
      }
      if (res.ok) return { ok: true as const, id: parsed.id ?? null };
      error = parsed.message || parsed.error || text || error;
      code = parsed.name;
      retryable = res.status === 429 || res.status >= 500 || (res.status === 409 && parsed.name === 'concurrent_idempotent_requests');
    } catch (cause) {
      if (!input.idempotencyKey) throw cause;
      error = cause instanceof Error ? cause.message : error;
      retryable = true;
    }
    if (!retryable || attempt === attempts - 1) return { ok: false as const, error, code };
    await new Promise(resolve => setTimeout(resolve, 500 * (attempt + 1)));
  }
  return { ok: false as const, error: 'Failed to send email.' };
}

async function getContactIdsForTag(admin: SupabaseClient, tag: string) {
  const ids = new Set<string>();
  for (let from = 0; ; from += 500) {
    const { data, error } = await admin.from('contact_tags').select('contact_id').eq('tag', tag)
      .order('contact_id').range(from, from + 499);
    if (error) throw new Error(error.message);
    (data ?? []).forEach(row => ids.add(row.contact_id as string));
    if ((data ?? []).length < 500) return ids;
  }
}

async function getAlwaysIncludedCampaignRecipients(admin: SupabaseClient) {
  const normalizedEmails = ALWAYS_INCLUDED_CAMPAIGN_EMAILS
    .map(normalizeContactEmail)
    .filter(Boolean);

  if (normalizedEmails.length === 0) return [];

  await Promise.all(normalizedEmails.map((normalizedEmail) =>
    admin
      .from('contacts')
      .upsert({
        email: normalizedEmail,
        normalized_email: normalizedEmail,
        source: 'internal_copy',
        raw_metadata: { always_include_campaigns: true },
      }, { onConflict: 'normalized_email', ignoreDuplicates: true })
  ));

  const { data, error } = await admin
    .from('contacts')
    .select('id,email,first_name,last_name,unsubscribe_token')
    .in('normalized_email', normalizedEmails)
    .is('unsubscribed_at', null)
    .is('bounced_at', null)
    .is('complained_at', null);

  if (error) throw new Error(error.message);
  return (data ?? []) as CampaignRecipient[];
}

export function normalizeCampaignTags(input: unknown) {
  if (!Array.isArray(input)) return [];
  return [...new Set(input
    .map((item) => (typeof item === 'string' ? item.trim().toLowerCase() : ''))
    .filter((item) => /^[a-z0-9_:-]+$/.test(item))
  )];
}

export async function getCampaignRecipients(
  admin: SupabaseClient,
  campaignId: string,
  options: { tags?: string[]; includeAlreadySent?: boolean; includeQueued?: boolean } = {}
) {
  const tags = normalizeCampaignTags(options.tags);
  const audience = await loadCampaignAccountAudience(admin);
  if (tags.length === 0 || tags.includes(MEMBER_CAMPAIGN_TAG)) await syncMemberContacts(admin, audience);
  const eligibleIds = new Set<string>();

  for (const tag of tags) {
    const ids = await getContactIdsForTag(admin, tag);
    ids.forEach((id) => eligibleIds.add(id));
  }

  let recipients: CampaignRecipient[] = [];

  if (tags.length === 0 || eligibleIds.size > 0) {
    // Read in pages even when the audience exceeds the database response cap.
    for (const ids of tags.length ? chunkArray([...eligibleIds], 500) : [null]) {
      for (let from = 0; ; from += 500) {
        let query = admin
          .from('contacts')
          .select('id,email,first_name,last_name,unsubscribe_token')
          .is('unsubscribed_at', null)
          .is('bounced_at', null)
          .is('complained_at', null)
          .order('created_at', { ascending: true })
          .order('id', { ascending: true })
          .range(from, from + 499);

        if (ids) query = query.in('id', ids);

        const { data: contacts, error } = await query;
        if (error) throw new Error(error.message);
        recipients.push(...((contacts ?? []) as CampaignRecipient[]));
        if ((contacts ?? []).length < 500) break;
      }
    }
  }

  const recipientMap = new Map(recipients.map((recipient) => [recipient.id, recipient]));
  const alwaysIncluded = await getAlwaysIncludedCampaignRecipients(admin);
  alwaysIncluded.forEach((recipient) => recipientMap.set(recipient.id, recipient));
  recipients = [...recipientMap.values()].filter((recipient) => !audience.excludedEmails.has(normalizeContactEmail(recipient.email)));
  if (options.includeAlreadySent) return recipients;

  const alreadyHandled = new Set<string>();
  for (let from = 0; ; from += 500) {
    const { data: sends, error: sendsError } = await admin
      .from('email_sends')
      .select('contact_id,status')
      .eq('campaign_id', campaignId)
      .eq('send_type', 'campaign')
      .not('contact_id', 'is', null)
      .order('id').range(from, from + 499);

    if (sendsError) throw new Error(sendsError.message);

    (sends ?? [])
      .filter((row) => row.status === 'sent' || (row.status === 'queued' && !options.includeQueued))
      .forEach((row) => alreadyHandled.add(row.contact_id as string));
    if ((sends ?? []).length < 500) break;
  }
  recipients = recipients.filter((contact) => !alreadyHandled.has(contact.id));
  return recipients;
}

export function getSiteUrl() {
  return (process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost:3000').replace(/\/$/, '');
}
