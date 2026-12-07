import { renderStudioLocationEmail } from '@/lib/studio-location';
import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { sendResendEmail } from '@/lib/email-campaigns';
import { loadOpenPlayConfirmation, type OpenPlayConfirmation } from '@/lib/open-play-confirmation';

const PROVIDER = 'open_play_reminder_email';
const DAY = 86400000;
const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
export function openPlayReminderId(id: string, startTime: string) {
  const hash = createHash('sha256').update(`${PROVIDER}:v1:${id}:${new Date(startTime).toISOString()}`).digest('hex').slice(0, 32);
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20)}`;
}
export function isOpenPlayReminderDue(startTime: string, now = new Date()) {
  const remaining = Date.parse(startTime) - now.getTime();
  return remaining > 0 && remaining <= DAY;
}
export function renderOpenPlayReminder(input: OpenPlayConfirmation) {
  const date = new Date(input.startTime).toLocaleDateString('en-US', { timeZone: 'America/New_York', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  const time = (value: string) => new Date(value).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' });
  const manage = `https://www.thelittlewanderers.com/landing?manage=${encodeURIComponent(input.reservationId)}#open-play-visits`;
  const waiver = `https://www.thelittlewanderers.com/landing/waiver?reservation=${encodeURIComponent(input.reservationId)}`;
  // Explicit dates also stay correct for late bookings, retries and daylight saving changes.
  const subject = `Your Open Play visit is coming up — ${date}`;
  const html = `<!doctype html><html lang="en"><body style="margin:0;padding:24px;background:#faf7ff;color:#3f355a;font-family:Arial,Helvetica,sans-serif;line-height:1.6"><main style="max-width:600px;margin:auto;padding:28px;background:#fff;border:1px solid #eadff3;border-radius:18px"><p style="font-size:13px;color:#79658f">LITTLE WANDERERS PLAY STUDIO &amp; CAFE</p><h1 style="color:#4f3f82;font-size:26px">Your Open Play visit is coming up!</h1><p>Hi ${escape(input.guardianName || 'Little Wanderers family')},</p><p>A friendly reminder of your upcoming reservation. We’re looking forward to seeing your family!</p><p><strong>${escape(date)}</strong><br>ARRIVAL WINDOW: ${escape(time(input.startTime))}–${escape(time(input.endTime))} Eastern Time<br>${input.childCount} child${input.childCount === 1 ? '' : 'ren'} · ${input.adultCount} adult${input.adultCount === 1 ? '' : 's'}</p><p><strong>UNLIMITED STAY until closing.</strong> Arrive any time within your reserved arrival window.${input.closingTime ? ` Open Play closes at ${escape(time(input.closingTime))} on this date for a private party. Please finish your visit by then.` : ' Our usual closing time is 6 PM; hours are subject to scheduled private events.'}</p>${renderStudioLocationEmail()}<p>Plans changed? No worries! You can choose a new date and arrival window from your dashboard. Any online payment stays with your reservation.</p><p style="margin:24px 0"><a href="${manage}" style="display:inline-block;padding:12px 20px;border-radius:12px;background:#5f3da4;color:#fff;text-decoration:none;font-weight:700">Change my reservation</a></p><p><a href="${waiver}" style="color:#5f3da4">Complete or check your family waiver</a> before your visit.</p><p>Questions? Reply to this email and we’ll be happy to help.</p><p>See you soon!<br>Little Wanderers</p></main></body></html>`;
  return { to: input.email.trim().toLowerCase(), subject, html };
}

type Email = ReturnType<typeof renderOpenPlayReminder>;
type State = { version: 1; state: 'queued' | 'sending' | 'sent' | 'review' | 'skipped'; email: Email; from: string; reservation_id: string; start_time: string; first_attempt_at: string | null; lease_until: string | null; provider_id?: string | null; sent_at?: string; reason?: string };
type Store = { get: (id: string) => Promise<State | null>; insert: (id: string, state: State) => Promise<void>; cas: (id: string, prior: State, next: State) => Promise<boolean> };

export async function deliverOpenPlayReminder({ id, details, store, from, revalidate, send, now = new Date() }: {
  id: string; details: OpenPlayConfirmation; store: Store; from: string;
  revalidate: () => Promise<OpenPlayConfirmation | null>;
  send: (email: Email, key: string) => Promise<{ ok: boolean; id?: string | null }>;
  now?: Date;
}) {
  let state = await store.get(id);
  if (!state) {
    await store.insert(id, { version: 1, state: 'queued', email: renderOpenPlayReminder(details), from, reservation_id: details.reservationId, start_time: details.startTime, first_attempt_at: null, lease_until: null });
    state = await store.get(id);
  }
  if (!state || state.version !== 1) throw new Error('Reminder claim unavailable.');
  if (state.state === 'sent') return 'already_sent';
  if (state.state === 'review' || state.state === 'skipped') return state.state;
  if (state.lease_until && Date.parse(state.lease_until) > now.getTime()) return 'in_progress';
  if (state.first_attempt_at && now.getTime() - Date.parse(state.first_attempt_at) >= 23 * 3600000) return 'review';
  const claim: State = { ...state, state: 'sending', lease_until: new Date(now.getTime() + 600000).toISOString() };
  if (!await store.cas(id, state, claim)) return 'in_progress';
  const current = await revalidate();
  if (!current || !isOpenPlayReminderDue(current.startTime, now) || current.reservationId !== details.reservationId || new Date(current.startTime).toISOString() !== new Date(details.startTime).toISOString()) {
    await store.cas(id, claim, { ...claim, state: 'skipped', lease_until: null, reason: 'reservation_changed_or_no_longer_due' });
    return 'skipped';
  }
  const email = renderOpenPlayReminder(current);
  // Unsubmitted queued emails can refresh contacts/details. Uncertain submissions
  // must retain exactly the same payload and provider key for safe retries.
  if (claim.first_attempt_at && (JSON.stringify(email) !== JSON.stringify(claim.email) || from !== claim.from)) {
    await store.cas(id, claim, { ...claim, state: 'review', lease_until: null, reason: 'details_changed_after_submission' });
    return 'review';
  }
  const sending: State = { ...claim, email, from, first_attempt_at: claim.first_attempt_at || now.toISOString() };
  if (!await store.cas(id, claim, sending)) return 'in_progress';
  let result;
  try { result = await send(sending.email, `open-play-reminder/${id}`); }
  catch { return 'retry'; }
  if (!result.ok || !result.id) return 'retry';
  if (!await store.cas(id, sending, { ...sending, state: 'sent', provider_id: result.id, sent_at: new Date().toISOString(), lease_until: null })) throw new Error('Provider accepted email; durable confirmation needs review.');
  return 'sent';
}

export async function runOpenPlayReminders({ db, dryRun = true, now = new Date() }: { db: SupabaseClient; dryRun?: boolean; now?: Date }) {
  const from = process.env.RESEND_FROM_EMAIL;
  if (!process.env.RESEND_API_KEY || !from || from.includes('onboarding@resend.dev')) throw new Error('Verified email transport unavailable.');
  const started = Date.now();
  const rows: { id: string }[] = [];
  for (let offset = 0; ; offset += 300) {
    const page = await db.from('open_play_reservations').select('id,slot:open_play_reservation_slots!inner(starts_at)')
      .eq('status', 'reserved').or('payment_environment.is.null,payment_environment.eq.production')
      .gt('slot.starts_at', now.toISOString()).lte('slot.starts_at', new Date(now.getTime() + DAY).toISOString())
      .order('id').range(offset, offset + 299);
    if (page.error) throw new Error('Unable to load due reservations.');
    rows.push(...(page.data || []));
    if ((page.data?.length || 0) < 300) break;
    if (rows.length >= 3000) throw new Error('Reminder queue needs review.');
  }
  const checked = <T,>(result: { data: T; error: { message: string } | null }): T => { if (result.error) throw new Error('Reminder log unavailable.'); return result.data; };
  const store: Store = {
    get: async id => { const row = checked(await db.from('webhook_log').select('payload').eq('id', id).eq('provider', PROVIDER).maybeSingle()); return (row?.payload as State) ?? null; },
    insert: async (id, payload) => { const result = await db.from('webhook_log').insert({ id, provider: PROVIDER, payload }); if (result.error && result.error.code !== '23505') throw new Error('Unable to queue reminder.'); },
    cas: async (id, prior, payload) => Boolean(checked(await db.from('webhook_log').update({ payload }).eq('id', id).eq('provider', PROVIDER).eq('payload', JSON.stringify(prior)).select('id').maybeSingle())),
  };
  const results: { reservation_id: string; status: string }[] = [];
  let submissions = 0;
  for (const row of rows) {
    if (Date.now() - started > 40000 || submissions >= 20) break;
    try {
      const details = await loadOpenPlayConfirmation(db, row.id, dryRun ? now : new Date());
      if (!details || !isOpenPlayReminderDue(details.startTime, dryRun ? now : new Date())) { results.push({ reservation_id: row.id, status: 'skipped' }); continue; }
      const id = openPlayReminderId(row.id, details.startTime);
      const prior = await store.get(id);
      if (prior?.state === 'sent') { results.push({ reservation_id: row.id, status: 'already_sent' }); continue; }
      if (dryRun) { results.push({ reservation_id: row.id, status: 'eligible' }); continue; }
      submissions++;
      const status = await deliverOpenPlayReminder({ id, details, store, from, revalidate: () => loadOpenPlayConfirmation(db, row.id), send: (email, key) => sendResendEmail({ ...email, idempotencyKey: key }) });
      results.push({ reservation_id: row.id, status });
      if (status === 'sent' || status === 'retry') await new Promise(resolve => setTimeout(resolve, 600));
    } catch (error) {
      const needsEmail = error !== null && typeof error === 'object' && 'message' in error && error.message === 'Reservation contact email is unavailable.';
      results.push({ reservation_id: row.id, status: needsEmail ? 'review' : 'error' });
    }
  }
  const count = (status: string) => results.filter(row => row.status === status).length;
  // The scheduler's response deliberately contains counts only, never contacts.
  return { ok: count('error') + count('retry') === 0, dry_run: dryRun, checked_at: now.toISOString(), eligible: rows.length, sent: count('sent'), already_sent: count('already_sent'), in_progress: count('in_progress'), review: count('review'), skipped: count('skipped'), failures: count('error') + count('retry'), pending: rows.length - results.length };
}
