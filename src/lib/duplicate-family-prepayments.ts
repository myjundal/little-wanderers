import type { SupabaseClient } from '@supabase/supabase-js';
import { getPartyDateKey, toPartyDateTimeIso } from '@/lib/party-config';

type Family = { id: string; email?: string | null; phone?: string | null };
type Person = { id: string; household_id: string; role: string; first_name: string | null; last_name: string | null; birthdate: string | null };
type Visit = { person_id: string; household_id?: string | null; checked_in_at: string; payment_status: string; price_cents: number; square_environment?: string | null };
type Booking = { household_id: string; child_ids: string[]; slot_id: string; square_order_id: string | null };
const name = (value?: string | null) => (value ?? '').normalize('NFKD').replace(/\p{M}/gu, '').trim().replace(/\s+/g, ' ').toLowerCase();
const email = (value?: string | null) => (value ?? '').trim().toLowerCase();
const phone = (value?: string | null) => { const digits = (value ?? '').replace(/\D/g, ''); return digits.length === 10 ? `1${digits}` : digits; };
const sameName = (left: Person, right: Person) => !!name(left.first_name) && !!name(left.last_name)
  && name(left.first_name) === name(right.first_name) && name(left.last_name) === name(right.last_name);
const day = (value: string) => getPartyDateKey(new Date(value));
const fail = () => new Error('Duplicate family admission needs review. Verify the prepaid reservation before collecting payment.');
const checked = <T>(result: { data: T; error: unknown }) => { if (result.error) throw fail(); return result.data as NonNullable<T>; };

/** Payment display only. No accounts, people, waivers or receipts are moved.
 * A contact match alone (including a shared family phone) never covers a child. */
export function duplicateFamilyChildren(source: Family, target: Family, people: Person[], childIds: string[]) {
  const sameEmail = !!email(source.email) && email(source.email) === email(target.email);
  const samePhone = !!phone(source.phone) && phone(source.phone) === phone(target.phone);
  if ((!sameEmail && !samePhone) || (email(source.email) && email(target.email) && !sameEmail)
    || (phone(source.phone) && phone(target.phone) && !samePhone)) return null;
  const from = people.filter(person => person.household_id === source.id);
  const to = people.filter(person => person.household_id === target.id);
  if (!from.some(person => person.role === 'adult' && to.some(other => other.role === 'adult' && sameName(person, other)))) return null;
  if (!childIds.length || new Set(childIds).size !== childIds.length) return null;
  const mapping = new Map<string, string>();
  for (const id of childIds) {
    const child = from.find(person => person.id === id && person.role === 'child');
    if (!child?.birthdate) return null;
    const matches = to.filter(person => person.role === 'child' && person.birthdate === child.birthdate && sameName(person, child));
    // Require unique identities on both sides of the reservation.
    if (matches.length !== 1 || from.filter(person => person.role === 'child' && person.birthdate === child.birthdate && sameName(person, child)).length !== 1) return null;
    mapping.set(id, matches[0].id);
  }
  return new Set(mapping.values()).size === mapping.size ? mapping : null;
}

export async function getDuplicateFamilyPrepayments<T extends Visit>(admin: SupabaseClient, visits: T[], environment: string) {
  const unpaid = visits.filter(visit => visit.payment_status === 'due' && visit.household_id && (visit.square_environment ?? 'production') === environment);
  if (!unpaid.length) return visits;
  const dates = unpaid.map(visit => day(visit.checked_in_at)).sort();
  const next = new Date(Date.parse(`${dates.at(-1)}T12:00:00Z`) + 86400000).toISOString().slice(0, 10);
  const start = toPartyDateTimeIso(dates[0], 0), end = toPartyDateTimeIso(next, 0);
  const slots = checked(await admin.from('open_play_reservation_slots').select('id,starts_at').gte('starts_at', start).lt('starts_at', end).limit(1001));
  if (slots.length > 1000) throw fail();
  if (!slots.length) return visits;
  const bookings = checked(await admin.from('open_play_reservations').select('household_id,child_ids,slot_id,square_order_id')
    .in('slot_id', slots.map(slot => slot.id)).eq('payment_status', 'paid').eq('payment_environment', environment).neq('status', 'cancelled').limit(1001)) as Booking[];
  if (bookings.length > 1000) throw fail();
  const foreign = bookings.filter(booking => unpaid.some(visit => visit.household_id !== booking.household_id && day(visit.checked_in_at) === day(slots.find(slot => slot.id === booking.slot_id)!.starts_at)));
  if (!foreign.length) return visits;
  const familyIds = [...new Set([...unpaid.map(visit => visit.household_id!), ...foreign.map(booking => booking.household_id)])];
  const [familyResult, peopleResult] = await Promise.all([
    admin.from('households').select('id,email,phone').in('id', familyIds).limit(1001),
    admin.from('people').select('id,household_id,role,first_name,last_name,birthdate').in('household_id', familyIds).limit(2001),
  ]);
  const families = checked(familyResult) as Family[], people = checked(peopleResult) as Person[];
  if (families.length !== familyIds.length || people.length > 2000) throw fail();
  const coverage = new Map<string, { source: string; target: string; date: string }>();
  for (const booking of foreign) {
    if (!booking.square_order_id) continue;
    const source = families.find(family => family.id === booking.household_id)!;
    const date = day(slots.find(slot => slot.id === booking.slot_id)!.starts_at);
    for (const targetId of new Set(unpaid.filter(visit => day(visit.checked_in_at) === date && visit.household_id !== source.id).map(visit => visit.household_id!))) {
      const mapping = duplicateFamilyChildren(source, families.find(family => family.id === targetId)!, people, booking.child_ids);
      if (!mapping) continue;
      for (const [sourceId, target] of mapping) {
        if (!unpaid.some(visit => visit.person_id === target && day(visit.checked_in_at) === date)) continue;
        const key = `${target}:${date}`;
        // Multiple reservations or duplicate family attendance must not spend
        // the same paid child entitlement twice.
        if (coverage.has(key)) throw fail();
        coverage.set(key, { source: sourceId, target, date });
      }
    }
  }
  if (!coverage.size) return visits;
  const attendance = checked(await admin.from('checkins').select('person_id,checked_in_at,square_environment')
    .in('person_id', [...new Set([...coverage.values()].flatMap(item => [item.source, item.target]))]).gte('checked_in_at', start).lt('checked_in_at', end).limit(1001));
  if (attendance.length > 1000) throw fail();
  for (const item of coverage.values()) {
    const equivalentIds = new Set([...coverage.values()].filter(other => other.source === item.source && other.date === item.date).flatMap(other => [other.source, other.target]));
    const matching = attendance.filter(visit => equivalentIds.has(visit.person_id) && day(visit.checked_in_at) === item.date && (visit.square_environment ?? 'production') === environment);
    if (matching.length !== 1 || matching[0].person_id !== item.target) throw fail();
  }
  return visits.map(visit => visit.payment_status === 'due' && (visit.square_environment ?? 'production') === environment && coverage.has(`${visit.person_id}:${day(visit.checked_in_at)}`)
    ? { ...visit, payment_status: 'prepaid', price_cents: 0 } : visit);
}
