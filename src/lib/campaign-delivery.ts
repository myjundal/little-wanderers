import type { SupabaseClient } from '@supabase/supabase-js';
import { getCampaignRecipients, getSiteUrl, renderMarketingEmail, sendResendEmail } from '@/lib/email-campaigns';

// Each HTTP request is bounded; the client continues with another request.
export const DELIVERY_BATCH_SIZE = 25;
const LEASE_MS = 6 * 60_000;
const RETRY_WINDOW_MS = 23 * 60 * 60_000;
type Delivery = { to: string; from: string; subject: string; html: string; idempotencyKey: string; started_at: string };
type SendRow = { id: string; contact_id: string; status: string; metadata: { delivery?: Delivery } };

function productionSiteUrl() {
  const url = new URL(getSiteUrl());
  if (url.protocol !== 'https:' || !['www.thelittlewanderers.com', 'thelittlewanderers.com'].includes(url.hostname)
    || url.port || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Campaign delivery requires the verified production site URL. No email was sent.');
  }
  return url.origin;
}

export async function deliverCampaignBatch(admin: SupabaseClient, campaignId: string, userId: string, tags: string[]) {
  const siteUrl = productionSiteUrl();
  const checkedAt = new Date();
  const { data: campaign, error } = await admin.from('email_campaigns')
    .select('id,subject,preview_text,body_html,status,test_sent_at,updated_at').eq('id', campaignId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!campaign) throw new Error('Campaign not found.');
  if (!campaign.test_sent_at || !campaign.subject || !campaign.body_html) throw new Error('Save the campaign and send a successful test first.');
  if (campaign.status === 'sending' && checkedAt.getTime() - Date.parse(campaign.updated_at) < LEASE_MS) {
    return { ok: false, busy: true, error: 'Another batch is sending. Please wait before resuming.' };
  }
  // Compare-and-swap prevents two tabs/workers from acquiring the same campaign.
  const { data: lease, error: leaseError } = await admin.from('email_campaigns')
    .update({ status: 'sending', updated_by: userId }).eq('id', campaignId).eq('updated_at', campaign.updated_at)
    .select('updated_at').maybeSingle();
  if (leaseError) throw new Error(leaseError.message);
  if (!lease) return { ok: false, busy: true, error: 'Another batch acquired this campaign. Please retry.' };
  const release = async (complete: boolean) => {
    const result = await admin.from('email_campaigns').update({ status: complete ? 'sent' : 'draft',
      ...(complete ? { sent_at: new Date().toISOString() } : {}), updated_by: userId })
      .eq('id', campaignId).eq('updated_at', lease.updated_at).select('id').maybeSingle();
    if (result.error) throw new Error(result.error.message);
    if (!result.data) throw new Error('Campaign lease was changed. Refresh before continuing.');
  };
  try {
    const recipients = await getCampaignRecipients(admin, campaignId, { tags, includeAlreadySent: true });
    const rows: SendRow[] = [];
    for (let offset = 0; ; offset += 500) {
      const page = await admin.from('email_sends').select('id,contact_id,status')
        .eq('campaign_id', campaignId).eq('send_type', 'campaign').order('id').range(offset, offset + 499);
      if (page.error) throw new Error(page.error.message);
      rows.push(...(page.data as SendRow[]));
      if (page.data.length < 500) break;
    }
    const existing = new Map(rows.map(row => [row.contact_id, row]));
    const pending = recipients.filter(recipient => existing.get(recipient.id)?.status !== 'sent');
    let sent = 0, skipped = 0, processed = 0;
    const started = Date.now();
    for (const recipient of pending.slice(0, DELIVERY_BATCH_SIZE)) {
      if (Date.now() - started > 30_000) break;
      // Recheck opt-outs immediately before each send, even within a batch.
      const contact = await admin.from('contacts').select('unsubscribed_at,bounced_at,complained_at').eq('id', recipient.id).maybeSingle();
      if (contact.error) throw new Error(contact.error.message);
      if (!contact.data || contact.data.unsubscribed_at || contact.data.bounced_at || contact.data.complained_at) { skipped++; processed++; continue; }
      let row = existing.get(recipient.id);
      if (row) {
        const prior = await admin.from('email_sends').select('metadata').eq('id', row.id).single();
        if (prior.error) throw new Error(prior.error.message);
        row = { ...row, metadata: prior.data.metadata };
      }
      let delivery = row?.metadata?.delivery;
      if (row?.status === 'queued' && !delivery) throw new Error('An older send has an uncertain result. Verify it with the email provider before resuming.');
      if (delivery && (!Number.isFinite(Date.parse(delivery.started_at)) || Date.now() - Date.parse(delivery.started_at) >= RETRY_WINDOW_MS)) {
        throw new Error('A pending send is outside the safe retry window. Verify it with the email provider before resuming.');
      }
      if (delivery && !delivery.html.includes(`href="${siteUrl}/unsubscribe?token=`)) {
        throw new Error('A pending email contains an invalid unsubscribe URL. Reconcile with the provider before continuing.');
      }
      if (!delivery) delivery = {
        to: recipient.email, from: process.env.RESEND_FROM_EMAIL ?? 'Little Wanderers <onboarding@resend.dev>',
        subject: campaign.subject, html: renderMarketingEmail({ campaign,
          unsubscribeUrl: `${siteUrl}/unsubscribe?token=${encodeURIComponent(recipient.unsubscribe_token)}` }),
        idempotencyKey: `campaign/${campaignId}/${recipient.id}`, started_at: new Date().toISOString(),
      };
      // Persist the exact payload before calling the provider so interrupted sends
      // can replay the same key AND body, without sending a second email.
      const metadata = { ...row?.metadata, sent_by: userId, delivery };
      if (row) {
        const reset = await admin.from('email_sends').update({ status: 'queued', error_message: null, metadata }).eq('id', row.id);
        if (reset.error) throw new Error(reset.error.message);
      } else {
        const inserted = await admin.from('email_sends').insert({ campaign_id: campaignId, contact_id: recipient.id,
          send_type: 'campaign', email: recipient.email, status: 'queued', metadata }).select('id').single();
        if (inserted.error) throw new Error(inserted.error.message);
        row = { id: inserted.data.id, contact_id: recipient.id, status: 'queued', metadata };
      }
      const result = await sendResendEmail(delivery);
      const saved = await admin.from('email_sends').update({ status: result.ok ? 'sent' : 'failed',
        provider_message_id: result.ok ? result.id : null, error_message: result.ok ? null : result.error,
        sent_at: result.ok ? new Date().toISOString() : null }).eq('id', row.id);
      if (saved.error) throw new Error(saved.error.message);
      if (!result.ok) throw new Error(`Delivery paused: ${result.error}`);
      sent++; processed++;
      await new Promise(resolve => setTimeout(resolve, 550));
    }
    const remaining = Math.max(0, pending.length - processed);
    await release(remaining === 0);
    return { ok: true, sent, failed: 0, skipped, remaining, complete: remaining === 0,
      recipient_count: pending.length, batch_size: DELIVERY_BATCH_SIZE, tags };
  } catch (error) {
    await release(false);
    throw error;
  }
}
