import type { SupabaseClient } from '@supabase/supabase-js';
import { squareConfig, squareRequest } from '@/lib/square-client';
import { getPartyDateKey, toPartyDateTimeIso } from '@/lib/party-config';

export const admissionCreditProvider = (environment: string) => `admission_credit:${environment}`;
export type AdmissionCredit = {
  id: string; person_id: string; amount_cents: number; source_reservation_id: string; source_order_id: string;
  state: 'available' | 'redeemed'; granted_at: string; reason: string;
  checkin_id?: string; redeemed_at?: string; applied_cents?: number; granted_by?: string;
};
export type AdmissionCreditJournal = {
  id: string; event_id: string;
  payload: { version: 1; household_id: string; environment: string; credits: AdmissionCredit[] };
};
type Person = { id: string; household_id: string; role?: string };
type Visit = { id: string; person_id: string; price_cents: number; payment_status: string; checked_in_at: string; square_environment?: string | null };
const fail = () => new Error('Admission credit needs verification. Refresh before collecting payment.');

async function verifyCredit(admin: SupabaseClient, family: string, credit: AdmissionCredit, environment: string, credits: AdmissionCredit[], allowReserved = false) {
  const source = await admin.from('open_play_reservations').select('household_id,child_ids,status,payment_status,payment_environment,square_order_id,amount_cents')
    .eq('id', credit.source_reservation_id).single();
  if (source.error || !source.data || source.data.household_id !== family || !(allowReserved ? ['reserved', 'cancelled'] : ['cancelled']).includes(source.data.status)
    || source.data.payment_status !== 'paid' || source.data.payment_environment !== environment
    || source.data.square_order_id !== credit.source_order_id || !source.data.child_ids?.includes(credit.person_id)
    || source.data.amount_cents < credits.filter(c => c.source_reservation_id === credit.source_reservation_id).reduce((sum, c) => sum + c.amount_cents, 0)
    || credits.filter(c => c.source_reservation_id === credit.source_reservation_id && c.person_id === credit.person_id).length !== 1) throw fail();
  const config = squareConfig();
  if (config.environment !== environment) throw fail();
  const { order } = await squareRequest<{ order: { id: string; location_id: string; total_money: { amount: number; currency: string }; tenders?: { payment_id?: string }[] } }>(`/v2/orders/${encodeURIComponent(credit.source_order_id)}`);
  if (order.id !== credit.source_order_id || order.location_id !== config.locationId || order.total_money?.currency !== 'USD'
    || order.total_money.amount !== source.data.amount_cents || !order.tenders?.length) throw fail();
  let total = 0;
  const ids = order.tenders.map(t => t.payment_id);
  if (ids.some(id => !id) || new Set(ids).size !== ids.length) throw fail();
  for (const id of ids) {
    const { payment } = await squareRequest<{ payment: { id: string; order_id: string; location_id: string; status: string; amount_money: { amount: number; currency: string }; refunded_money?: { amount: number } } }>(`/v2/payments/${encodeURIComponent(id!)}`);
    if (payment.id !== id || payment.order_id !== order.id || payment.location_id !== config.locationId || payment.status !== 'COMPLETED'
      || payment.amount_money?.currency !== 'USD' || !Number.isSafeInteger(payment.amount_money.amount) || payment.amount_money.amount <= 0
      || (payment.refunded_money?.amount ?? 0) !== 0) throw fail();
    total += payment.amount_money.amount;
  }
  if (total !== source.data.amount_cents) throw fail();
}

/** Owner-authorized transfer, without charging, refunding or inventing a visit. */
export async function grantAdmissionCredit(admin: SupabaseClient, reservationId: string, actor: string, reason: string) {
  const environment = squareConfig().environment;
  const original = await admin.from('open_play_reservations').select('*').eq('id', reservationId).single();
  if (original.error || !original.data) throw fail();
  const source = original.data;
  const provider = admissionCreditProvider(environment);
  const creditId = `unused-open-play-${reservationId}`;
  const existing = await admin.from('webhook_log').select('id,event_id,payload').eq('provider', provider).eq('event_id', source.household_id).maybeSingle();
  if (existing.error) throw fail();
  const prior = (existing.data as AdmissionCreditJournal | null)?.payload.credits?.find(c => c.id === creditId);
  if (prior) return { credit_id: prior.id, amount_cents: prior.amount_cents, state: prior.state, already_granted: true };
  if (!['reserved', 'cancelled'].includes(source.status) || source.payment_status !== 'paid' || source.payment_environment !== environment
    || source.child_count !== 1 || source.child_ids?.length !== 1 || !source.square_order_id || !Number.isSafeInteger(source.amount_cents)
    || source.amount_cents <= 0 || source.amount_cents > 1600 || source.adult_count > 2) throw new Error('Choose an unused, paid single-child admission for transfer.');
  const person = await admin.from('people').select('id,household_id,role').eq('id', source.child_ids[0]).single();
  const slot = await admin.from('open_play_reservation_slots').select('starts_at').eq('id', source.slot_id).single();
  if (person.error || person.data?.household_id !== source.household_id || person.data.role !== 'child' || slot.error || !slot.data) throw fail();
  const day = getPartyDateKey(new Date(slot.data.starts_at));
  const end = new Date(Date.parse(`${day}T12:00:00Z`) + 86400000).toISOString().slice(0, 10);
  const unused = async () => {
    const visits = await admin.from('checkins').select('id').eq('person_id', person.data.id)
      .gte('checked_in_at', toPartyDateTimeIso(day, 0)).lt('checked_in_at', toPartyDateTimeIso(end, 0)).limit(1);
    if (visits.error || visits.data?.length) throw new Error('This admission has visit history and needs owner review.');
  };
  await unused();
  const credit: AdmissionCredit = { id: creditId, person_id: person.data.id, amount_cents: source.amount_cents,
    source_reservation_id: source.id, source_order_id: source.square_order_id, state: 'available',
    granted_at: new Date().toISOString(), granted_by: actor, reason };
  await verifyCredit(admin, source.household_id, credit, environment, [credit], true);
  const marker = `Admission transferred to next visit: ${creditId}.`;
  if (source.status === 'cancelled' && !source.notes?.includes(marker)) throw new Error('This reservation was cancelled separately and needs owner review.');
  if (source.status === 'reserved') {
    const cancelled = await admin.from('open_play_reservations').update({ status: 'cancelled', cancelled_at: new Date().toISOString(), cancelled_by_user_id: actor,
      notes: [source.notes, marker, reason].filter(Boolean).join('\n') })
      .eq('id', source.id).eq('status', 'reserved').eq('payment_status', 'paid').eq('square_order_id', source.square_order_id).select('id');
    if (cancelled.error || !cancelled.data?.length) throw fail();
  }
  await unused();
  for (let attempt = 0; attempt < 4; attempt++) {
    const current = await admin.from('webhook_log').select('id,event_id,payload').eq('provider', provider).eq('event_id', source.household_id).maybeSingle();
    if (current.error) throw fail();
    const journal = current.data as AdmissionCreditJournal | null;
    if (!journal) {
      const saved = await admin.from('webhook_log').insert({ provider, event_id: source.household_id,
        payload: { version: 1, household_id: source.household_id, environment, credits: [credit] } }).select('id');
      if (saved.error?.code === '23505') continue;
      if (saved.error || !saved.data?.length) throw fail();
    } else {
      if (journal.payload.version !== 1 || journal.payload.environment !== environment || journal.payload.household_id !== source.household_id || journal.payload.credits.length >= 100) throw fail();
      const prior = journal.payload.credits.find(c => c.id === creditId);
      if (prior) return { credit_id: prior.id, amount_cents: prior.amount_cents, state: prior.state, already_granted: true };
      const saved = await admin.from('webhook_log').update({ payload: { ...journal.payload, credits: [...journal.payload.credits, credit] } })
        .eq('id', journal.id).eq('payload', JSON.stringify(journal.payload)).select('id');
      if (saved.error) throw fail();
      if (!saved.data?.length) continue;
    }
    return { credit_id: creditId, amount_cents: credit.amount_cents, state: 'available', already_granted: false };
  }
  throw fail();
}

/** The household journal uses the existing unique (provider,event_id) key.
 * Compare the complete JSON document when claiming a credit. A committed claim
 * always names its check-in, so a retry can finish a failed attendance update
 * without releasing or spending the same credit on another visit.
 */
export async function applyAdmissionCredits<T extends Visit>(admin: SupabaseClient, visits: T[], people: Person[], environment: string, frozen = new Set<string>()): Promise<Array<T & { admission_credit_applied?: boolean }>> {
  const members = new Map(people.map(person => [person.id, person]));
  const candidates = visits.filter(visit => visit.payment_status === 'due' && visit.price_cents > 0 && !frozen.has(visit.id)
    && (visit.square_environment ?? 'production') === environment && members.get(visit.person_id)?.role === 'child');
  const families = [...new Set(candidates.map(visit => members.get(visit.person_id)!.household_id))];
  if (!families.length) return visits;
  const result = await admin.from('webhook_log').select('id,event_id,payload').eq('provider', admissionCreditProvider(environment)).in('event_id', families);
  if (result.error) throw fail();
  if (!result.data?.length) return visits;
  const pending = await admin.from('admission_pos_sales').select('checkin_ids').eq('environment', environment).eq('status', 'open').not('launched_at', 'is', null).limit(101);
  if (pending.error || (pending.data?.length ?? 0) > 100) throw fail();
  const locked = new Set<string>([...frozen, ...(pending.data ?? []).flatMap(row => row.checkin_ids ?? [])]);
  const applied = new Map<string, Record<string, unknown>>();
  for (const record of (result.data ?? []) as AdmissionCreditJournal[]) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const current = await admin.from('webhook_log').select('id,event_id,payload').eq('id', record.id).eq('provider', admissionCreditProvider(environment)).single();
      if (current.error || !current.data) throw fail();
      const journal = current.data as AdmissionCreditJournal;
      const payload = journal.payload;
      if (payload.version !== 1 || payload.environment !== environment || payload.household_id !== journal.event_id || !families.includes(journal.event_id)
        || !Array.isArray(payload.credits) || payload.credits.length > 100 || new Set(payload.credits.map(c => c.id)).size !== payload.credits.length) throw fail();
      const eligible = candidates.filter(v => !locked.has(v.id) && members.get(v.person_id)?.household_id === journal.event_id)
        .sort((a, b) => a.checked_in_at.localeCompare(b.checked_in_at) || a.id.localeCompare(b.id));
      const credits = payload.credits.map(credit => ({ ...credit }));
      let changed = false;
      const verified = new Set<string>();
      const occupied = new Set(credits.filter(c => c.state === 'redeemed').map(c => c.checkin_id));
      for (const credit of credits) {
        if (!['available', 'redeemed'].includes(credit.state) || !Number.isSafeInteger(credit.amount_cents) || credit.amount_cents <= 0
          || !Number.isFinite(Date.parse(credit.granted_at))) throw fail();
        if (credit.state !== 'available') continue;
        const visit = eligible.find(v => v.person_id === credit.person_id && !occupied.has(v.id)
          && Date.parse(v.checked_in_at) >= Date.parse(credit.granted_at) && v.price_cents <= credit.amount_cents);
        if (!visit) continue;
        await verifyCredit(admin, journal.event_id, credit, environment, credits);
        verified.add(credit.id);
        credit.state = 'redeemed'; credit.checkin_id = visit.id; credit.redeemed_at = new Date().toISOString(); credit.applied_cents = visit.price_cents;
        occupied.add(visit.id); changed = true;
      }
      if (changed) {
        const saved = await admin.from('webhook_log').update({ payload: { ...payload, credits } })
          .eq('id', journal.id).eq('provider', admissionCreditProvider(environment)).eq('payload', JSON.stringify(payload)).select('id');
        if (saved.error) throw fail();
        if (!saved.data?.length) { if (attempt === 3) throw fail(); continue; }
      }
      for (const credit of credits.filter(c => c.state === 'redeemed' && eligible.some(v => v.id === c.checkin_id))) {
        const visit = eligible.find(v => v.id === credit.checkin_id)!;
        if (credit.person_id !== visit.person_id || Date.parse(visit.checked_in_at) < Date.parse(credit.granted_at) || visit.price_cents !== credit.applied_cents || visit.price_cents > credit.amount_cents) throw fail();
        // Verify again on interrupted retries; a later refund never becomes free entry.
        if (!verified.has(credit.id)) await verifyCredit(admin, journal.event_id, credit, environment, credits);
        const saved = await admin.from('checkins').update({ payment_status: 'prepaid', price_cents: visit.price_cents,
          square_order_id: credit.source_order_id, square_environment: environment })
          .eq('id', visit.id).eq('person_id', credit.person_id).eq('payment_status', 'due').is('square_order_id', null).select('id,person_id,price_cents,payment_status,square_order_id,square_environment');
        if (saved.error) throw fail();
        const latest = await admin.from('checkins').select('id,person_id,price_cents,payment_status,square_order_id,square_environment').eq('id', visit.id).single();
        if (latest.error || latest.data?.payment_status !== 'prepaid' || latest.data.person_id !== credit.person_id
          || latest.data.square_order_id !== credit.source_order_id || latest.data.square_environment !== environment) throw fail();
        applied.set(visit.id, { ...latest.data, admission_credit_applied: true });
      }
      break;
    }
  }
  return visits.map(visit => ({ ...visit, ...applied.get(visit.id) }));
}
