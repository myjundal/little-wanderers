import type { SupabaseClient } from '@supabase/supabase-js';

export const PUBLIC_OPEN_PLAY_START_DATE = '2026-11-14';
export const PUBLIC_OPEN_PLAY_START = `${PUBLIC_OPEN_PLAY_START_DATE}T00:00:00-05:00`;

export const SOFT_OPENING_START_DATE = '2026-11-11';
export const SOFT_OPENING_START = `${SOFT_OPENING_START_DATE}T00:00:00-05:00`;

export const SOFT_OPENING_END = '2028-01-01T00:00:00-05:00';

export function defaultOpenPlayCapacity(startsAt: string | Date) {
  const start = typeof startsAt === 'string' ? Date.parse(startsAt) : startsAt.getTime();
  if (start >= Date.parse('2026-12-29T00:00:00-05:00')) {
    const { date, minutes } = arrivalParts(new Date(start).toISOString());
    const hour = Math.floor(minutes / 60);
    if (hour >= 9 && hour <= 16) {
      const day = new Date(`${date}T12:00:00Z`).getUTCDay();
      const weekend = day === 0 || day === 6;
      return (weekend ? [10, 10, 9, 8, 8, 8, 7, 7] : [10, 10, 9, 8, 8, 8, 6, 6])[hour - 9];
    }
  }
  if (start >= Date.parse('2026-11-16T00:00:00-05:00')) return 6;
  if (start >= Date.parse('2026-11-14T00:00:00-05:00')) return 7;
  return 5;
}

// Arrival reservations end at 5 PM Eastern from November 16; play continues until closing.
const arrivalFormatter = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const arrivalParts = (iso: string) => {
  const parts = arrivalFormatter.formatToParts(new Date(iso));
  const value = (type: string) => parts.find(part => part.type === type)!.value;
  return { date: `${value('year')}-${value('month')}-${value('day')}`, minutes: Number(value('hour')) * 60 + Number(value('minute')) };
};
export function specialOpenPlayClosing(iso: string) {
  const date = arrivalParts(iso).date;
  return date === '2026-12-31' ? `${date}T16:00:00-05:00` : date === '2027-01-01' ? `${date}T14:00:00-05:00` : null;
}
export function openPlayClosingLabel(iso: string) {
  const closing = specialOpenPlayClosing(iso);
  return closing ? `${arrivalParts(closing).minutes / 60 - 12} PM` : '6 PM';
}
export function lastOpenPlayArrivalNotice(slot: { starts_at: string; ends_at: string }) {
  if (!specialOpenPlayClosing(slot.starts_at)) return LAST_OPEN_PLAY_ARRIVAL_NOTICE;
  return `We close at ${openPlayClosingLabel(slot.starts_at)} on this date. Your visit will be one hour or less depending on when you arrive. Does this shorter visit work for your family? Please confirm before reserving.`;
}

// The first request retains the normal query shape; subsequent pages avoid the database row limit.
export async function loadAllOpenPlaySlots<T>(query: PromiseLike<{ data: T[] | null; error: { message: string } | null }> & { range(from: number, to: number): PromiseLike<{ data: T[] | null; error: { message: string } | null }> }) {
  const first = await query;
  if (first.error) return first;
  const data = [...(first.data ?? [])];
  for (let offset = 1000; data.length === offset; offset += 1000) {
    const page = await query.range(offset, offset + 999);
    if (page.error) return { data: null, error: page.error };
    data.push(...(page.data ?? []));
  }
  return { data, error: null };
}

export function isOpenPlayArrivalAvailable(slot: { starts_at: string; ends_at: string }) {
  const start = arrivalParts(slot.starts_at), end = arrivalParts(slot.ends_at);
  const closing = specialOpenPlayClosing(slot.starts_at);
  if (closing) return start.date === end.date && end.minutes <= arrivalParts(closing).minutes && start.minutes < end.minutes;
  return start.date < '2026-11-16' || (start.minutes < 17 * 60 && end.date === start.date && end.minutes <= 17 * 60);
}
export function isLastOpenPlayArrival(slot: { starts_at: string; ends_at: string }) {
  const start = arrivalParts(slot.starts_at), end = arrivalParts(slot.ends_at);
  const closing = specialOpenPlayClosing(slot.starts_at);
  if (closing) return start.date === end.date && end.minutes === arrivalParts(closing).minutes && start.minutes === end.minutes - 60;
  return start.date >= '2026-11-16' && start.minutes === 16 * 60 && end.date === start.date && end.minutes === 17 * 60;
}
export const LAST_OPEN_PLAY_ARRIVAL_NOTICE = 'Arriving 4–5 PM? We close at 6 PM. You will have 1–2 hours to play, depending on when you arrive. Please confirm this works for your visit.';

// Only explicitly published lines belong in the booking calendar.
export function getOpenPlayBookingNotice(notes?: string | null) {
  return notes?.split(/\r?\n/).filter(line => line.startsWith('Public notice:'))
    .map(line => line.slice('Public notice:'.length).trim()).filter(Boolean).join(' ') || null;
}

export const OPEN_PLAY_SLOT_SELECT = 'id,label,starts_at,ends_at,capacity_children,capacity_total,status,notes,is_soft_opening,created_at,party_base_capacity_children';
export const OPEN_PLAY_RESERVATION_SELECT = 'id,slot_id,household_id,created_by_user_id,contact_email,child_count,adult_count,notes,status,cancelled_at,status_updated_at,created_at,child_ids,payment_choice,payment_status,amount_cents,square_order_id,square_payment_link_id,payment_url,payment_environment';

export const SHARED_PARTY_NOTICE = 'A birthday party will be taking place during your visit. Open Play will share the play space with party guests. Is this okay for your family?';

export function isMissingOpenPlayReservationTable(message: string) {
  return /relation .*open_play_reservation|table .*open_play_reservation|schema cache.*open_play_reservation|Could not find the table/i.test(message);
}

export function isUuid(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export function sanitizeReservationCount(value: unknown, fallback: number, max: number) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, max);
}

export async function getReservationOccupancy(admin: SupabaseClient, slotId: string) {
  const { data, error } = await admin
    .from('open_play_reservations')
    .select('child_count,adult_count,status')
    .eq('slot_id', slotId)
    .neq('status', 'cancelled');

  if (error) throw new Error(error.message);

  return (data ?? []).reduce(
    (total, row) => ({
      children: total.children + Number(row.child_count ?? 0),
      adults: total.adults + Number(row.adult_count ?? 0),
      total: total.total + Number(row.child_count ?? 0) + Number(row.adult_count ?? 0),
    }),
    { children: 0, adults: 0, total: 0 }
  );
}

export function formatOpenPlayReservationError(message: string) {
  if (isMissingOpenPlayReservationTable(message)) {
    return 'Open Play reservation tables are not set up yet. Run the Open Play reservation migration in Supabase first.';
  }

  return message;
}
