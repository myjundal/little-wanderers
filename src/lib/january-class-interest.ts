import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getSiteUrl, normalizeContactEmail, renderMarketingEmail, sendResendEmail, validateEmail } from '@/lib/email-campaigns';

export const JANUARY_INTEREST_TAG = 'classes_2027_01_interest';
const RELEASE_PROVIDER = 'january_class_release';
const EMAIL_PROVIDER = 'january_class_announcement';
export const januaryEventId = (key: string) => {
  const hash = createHash('sha256').update(`january-2027:${key}`).digest('hex');
  return `${hash.slice(0,8)}-${hash.slice(8,12)}-4${hash.slice(13,16)}-8${hash.slice(17,20)}-${hash.slice(20,32)}`;
};
const RELEASE_ID = januaryEventId('release');
const checked = <T,>(result: { data: T; error: { message: string } | null }): T => {
  if (result.error) throw Error(result.error.message);
  return result.data;
};
export type JanuarySession = { id: string; title: string; start_time: string; end_time: string; age_range: string | null; instructor_name: string | null };
type Contact = { id: string; email: string; first_name: string | null; unsubscribe_token: string; unsubscribed_at: string | null; bounced_at: string | null; complained_at: string | null };
export type JanuaryRelease = { sessions: JanuarySession[]; digest: string; published_at: string; published_by: string; contact_ids: string[]; subject: string; body_html: string };
type Delivery = { contact_id: string; state: 'pending' | 'sending' | 'sent' | 'skipped' | 'review'; first_attempt_at?: string; lease_until?: string; to?: string; html?: string; subject?: string; sent_at?: string; provider_id?: string; error?: string };
const contactFields = 'id,email,first_name,unsubscribe_token,unsubscribed_at,bounced_at,complained_at';
const eligible = (contact: Contact) => Boolean(validateEmail(contact.email) && !contact.unsubscribed_at && !contact.bounced_at && !contact.complained_at);
const escape = (text: string) => text.replace(/[&<>"']/g, char => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[char]!);
export const januaryDate = (iso: string) => new Date(iso).toLocaleString('en-US', { timeZone:'America/New_York', weekday:'short', month:'short', day:'numeric', hour:'numeric', minute:'2-digit' });

export async function readJanuaryRelease(db: SupabaseClient): Promise<JanuaryRelease | null> {
  const row = checked(await db.from('webhook_log').select('payload').eq('id',RELEASE_ID).eq('provider',RELEASE_PROVIDER).maybeSingle());
  return row?.payload ?? null;
}
export async function readJanuaryContact(db: SupabaseClient, email: string) {
  return checked(await db.from('contacts').select(contactFields).eq('normalized_email',normalizeContactEmail(email)).maybeSingle()) as Contact | null;
}
export async function hasJanuaryInterest(db: SupabaseClient, contactId: string) {
  return Boolean(checked(await db.from('contact_tags').select('contact_id').eq('contact_id',contactId).eq('tag',JANUARY_INTEREST_TAG).maybeSingle()));
}
export async function saveJanuaryInterest(db: SupabaseClient, email: string, interested: boolean) {
  const valid = validateEmail(email);
  if (!valid) throw Error('A verified account email is required.');
  if (interested) checked(await db.from('contacts').upsert({ email:valid, normalized_email:normalizeContactEmail(valid), source:'january_class_interest' }, {onConflict:'normalized_email',ignoreDuplicates:true}));
  const contact = await readJanuaryContact(db,valid);
  if (!contact) return { interested:false, email_updates_enabled:true };
  if (interested) checked(await db.from('contact_tags').upsert({contact_id:contact.id,tag:JANUARY_INTEREST_TAG},{onConflict:'contact_id,tag',ignoreDuplicates:true}));
  else checked(await db.from('contact_tags').delete().eq('contact_id',contact.id).eq('tag',JANUARY_INTEREST_TAG));
  return { interested, email_updates_enabled:eligible(contact) };
}
export async function readJanuaryAudience(db: SupabaseClient) {
  const ids: string[] = [];
  for (let from=0; ; from+=500) {
    const rows = checked(await db.from('contact_tags').select('contact_id').eq('tag',JANUARY_INTEREST_TAG).order('contact_id').range(from,from+499));
    ids.push(...(rows ?? []).map(row=>row.contact_id));
    if (!rows || rows.length<500) break;
  }
  const contacts: Contact[] = [];
  for(let from=0;from<ids.length;from+=100) contacts.push(...checked(await db.from('contacts').select(contactFields).in('id',ids.slice(from,from+100))) as Contact[]);
  return contacts;
}
export async function readJanuarySessions(db: SupabaseClient) {
  return checked(await db.from('classes').select('id,title,start_time,end_time,age_range,instructor_name').eq('status','scheduled')
    .gte('start_time','2027-01-01T05:00:00Z').lt('start_time','2027-02-01T05:00:00Z').order('start_time').order('id')) as JanuarySession[];
}
export const januaryScheduleDigest = (sessions: JanuarySession[]) => createHash('sha256').update(JSON.stringify(sessions)).digest('hex');
export function januaryAnnouncement(sessions: JanuarySession[]) {
  const rows = sessions.map(row=>`<li><strong>${escape(row.title)}</strong><br>${escape(januaryDate(row.start_time))}–${escape(new Date(row.end_time).toLocaleTimeString('en-US',{timeZone:'America/New_York',hour:'numeric',minute:'2-digit'}))} Eastern${row.age_range?` · Ages ${escape(row.age_range)}`:''}</li>`).join('');
  return { subject:'January class dates are here — Little Wanderers', body_html:`<h1>Our January series dates are confirmed!</h1><p>You asked us to let you know when our new January series were ready. Here are the confirmed class dates:</p><ul>${rows}</ul><p><a href="${escape(getSiteUrl())}/classes#january-series">View January class dates</a></p><p>This update is an invitation to explore the new series. Your interest does not register your child or reserve a seat.</p><p>Questions? Reply to this email — we’re happy to help.</p><p>Sojung &amp; Little Wanderers</p>` };
}
/** This explicit owner action freezes the schedule and audience once. Saving a class never sends mail. */
export async function publishJanuarySchedule(db: SupabaseClient, userId: string, digest: string) {
  const existing = await readJanuaryRelease(db);
  if (existing) {
    if(existing.digest!==digest) throw Error('January dates were already announced. Review the published schedule before making another announcement.');
    return existing;
  }
  const sessions = await readJanuarySessions(db);
  if (!sessions.length || sessions.some(row=>Date.parse(row.start_time)<=Date.now() || Date.parse(row.end_time)<=Date.parse(row.start_time))) throw Error('Add valid, upcoming January class dates first.');
  if (januaryScheduleDigest(sessions)!==digest) throw Error('The schedule changed. Refresh and review the January dates before confirming.');
  const contacts = (await readJanuaryAudience(db)).filter(eligible);
  const release: JanuaryRelease = {sessions,digest,published_at:new Date().toISOString(),published_by:userId,contact_ids:contacts.map(row=>row.id),...januaryAnnouncement(sessions)};
  const result = await db.from('webhook_log').insert({id:RELEASE_ID,provider:RELEASE_PROVIDER,payload:release});
  if(result.error) {
    if(result.error.code!=='23505') throw Error(result.error.message);
    const concurrent=await readJanuaryRelease(db);
    if(!concurrent || concurrent.digest!==digest) throw Error('Another schedule was just confirmed. Refresh to review it.');
    return concurrent;
  }
  return release;
}
/** The provider body and key stay frozen; uncertain attempts stop before the 24-hour key expiry. */
export function januaryDeliveryDisposition(delivery: Delivery, now = Date.now()) {
  if(['sent','skipped','review'].includes(delivery.state)) return delivery.state;
  if(delivery.lease_until && Date.parse(delivery.lease_until)>now) return 'busy';
  if(delivery.first_attempt_at && now-Date.parse(delivery.first_attempt_at)>23*3600_000) return 'review';
  return 'send';
}
export async function dispatchJanuaryAnnouncements(db: SupabaseClient, dryRun = false) {
  const release = await readJanuaryRelease(db);
  const result = {ok:true,sent:0,skipped:0,pending:0,review:0,published:Boolean(release)};
  if(!release) return result;
  let attempted=0;
  for(const contactId of release.contact_ids) {
    const id=januaryEventId('email:'+contactId);
    const previous=checked(await db.from('webhook_log').select('payload').eq('id',id).eq('provider',EMAIL_PROVIDER).maybeSingle());
    const current: Delivery = previous?.payload ?? {contact_id:contactId,state:'pending'};
    const disposition=januaryDeliveryDisposition(current);
    if(disposition==='sent'||disposition==='skipped') { result.skipped++; continue; }
    if(disposition==='review') { result.review++; continue; }
    if(disposition==='busy'||dryRun||attempted>=10) { result.pending++; continue; }
    const contact=checked(await db.from('contacts').select(contactFields).eq('id',contactId).maybeSingle()) as Contact|null;
    const subscribed=contact && eligible(contact) && await hasJanuaryInterest(db,contactId);
    const payload: Delivery = !subscribed ? {...current,state:'skipped'} : {...current,state:'sending',first_attempt_at:current.first_attempt_at??new Date().toISOString(),lease_until:new Date(Date.now()+120_000).toISOString(),
      to:current.to??contact.email,subject:current.subject??release.subject,html:current.html??renderMarketingEmail({campaign:{...release,preview_text:'The January dates you asked about are now confirmed.'},unsubscribeUrl:`${getSiteUrl()}/unsubscribe?token=${encodeURIComponent(contact.unsubscribe_token)}`})};
    const claim=previous
      ? await db.from('webhook_log').update({payload}).eq('id',id).eq('payload',JSON.stringify(current)).select('id').maybeSingle()
      : await db.from('webhook_log').insert({id,provider:EMAIL_PROVIDER,payload}).select('id').maybeSingle();
    if(claim.error?.code==='23505'||!checked(claim)) { result.pending++; continue; }
    if(!subscribed) { result.skipped++; continue; }
    attempted++;
    let next: Delivery;
    try {
      const sent=await sendResendEmail({to:payload.to!,subject:payload.subject!,html:payload.html!,idempotencyKey:`january-class/${id}`});
      if(!sent.ok || !sent.id) throw Error(sent.ok?'Missing email receipt':sent.error);
      next={...payload,state:'sent',sent_at:new Date().toISOString(),provider_id:sent.id,lease_until:undefined};
    } catch(error) {
      next={...payload,state:'pending',lease_until:undefined,error:error instanceof Error?error.message:'Email delivery pending'};
    }
    const saved=checked(await db.from('webhook_log').update({payload:next}).eq('id',id).eq('payload',JSON.stringify(payload)).select('id').maybeSingle());
    if(!saved) throw Error('Announcement delivery state changed. Retry to reconcile.');
    if(next.state==='sent') result.sent++; else result.pending++;
    await new Promise(resolve=>setTimeout(resolve,550));
  }
  result.ok=result.review===0;
  return result;
}
