export const CLASS_START_AT = '2026-11-12T00:00:00-05:00';
export const CLASS_START_LABEL = 'November 12, 2026';
export const CLASS_START_NOTE = 'January 2027: Little Theatre & Tales meets January 7, 14, 21 & 28, Thursdays 10:00–10:45 AM Eastern. Ages 0–2 with caregivers. Choose the four-class series or individual drop-in dates.';
export const CLASS_TERM_END_AT = '2026-12-18T00:00:00-05:00';
export const CLASS_HOLIDAY_DATE = '2026-11-26';
export const CLASS_PRE_REGISTRATION_NOTE = 'Pay at the counter before class, subject to availability, or pay now to confirm your seat. A seat is confirmed only after payment is completed. Spaces are limited and first come, first served by completed payment.';
export const CLASS_PAY_AT_COUNTER_NOTE = 'Payment choice: Pay at counter. Payment is required before participation; a seat is not reserved until payment.';

// January is an explicit program release; other winter programs remain closed.
import { isJanuaryTheatreSession } from '@/lib/january-theatre';
export function isClassDateOpen(row: { id: string; title: string; start_time: string }) {
  const start = Date.parse(row.start_time);
  return Number.isFinite(start) && ((start < Date.parse(CLASS_TERM_END_AT)
    && new Date(start).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }) !== CLASS_HOLIDAY_DATE)
    || isJanuaryTheatreSession(row));
}

export function classSizeLabel(capacity: number | null) {
  return capacity == null ? 'Class size TBA' : `Class size: ${capacity} kids`;
}

export function earliestClassTime(now: Date = new Date()) {
  return new Date(Math.max(now.getTime(), new Date(CLASS_START_AT).getTime())).toISOString();
}
