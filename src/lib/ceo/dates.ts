import { revenueDay, validRevenueDate } from '@/lib/service-day-revenue';
import { toPartyDateTimeIso } from '@/lib/party-config';
export const TIMEZONE = 'America/New_York';
export const cadences = ['daily', 'weekly', 'monthly', 'quarterly', 'annual'] as const;
export type Cadence = typeof cadences[number];
export type Period = { start: string; end: string };
export const dateKey = revenueDay;
export const validDate = validRevenueDate;
export const shiftDay = (date: string, n: number) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
export const localMidnight = (date: string) => toPartyDateTimeIso(date, 0);
export function days(period: Period) {
  if (!validDate(period.start) || !validDate(period.end) || period.end < period.start) throw new Error('Invalid closed period.');
  const count = Math.round((Date.parse(period.end) - Date.parse(period.start)) / 86400000) + 1;
  if (count > 366) throw new Error('Period exceeds one year.');
  return Array.from({ length: count }, (_, n) => shiftDay(period.start, n));
}
export const localHour = (now: Date) => Number(new Intl.DateTimeFormat('en-US', { timeZone: TIMEZONE, hour: 'numeric', hourCycle: 'h23' }).format(now));
export function periodFor(cadence: Cadence, anchor: string): Period {
  if (!validDate(anchor)) throw new Error('Invalid date.');
  const [year, month] = anchor.split('-').map(Number);
  const monthStart = (y: number, m: number) => `${y}-${String(m).padStart(2, '0')}-01`;
  if (cadence === 'daily') return { start: anchor, end: anchor };
  if (cadence === 'weekly') {
    const weekday = new Date(`${anchor}T12:00:00Z`).getUTCDay();
    const start = shiftDay(anchor, -((weekday + 6) % 7)); return { start, end: shiftDay(start, 6) };
  }
  if (cadence === 'annual') return { start: `${year}-01-01`, end: `${year}-12-31` };
  const firstMonth = cadence === 'quarterly' ? Math.floor((month - 1) / 3) * 3 + 1 : month;
  const start = monthStart(year, firstMonth), nextMonth = firstMonth + (cadence === 'quarterly' ? 3 : 1);
  return { start, end: shiftDay(monthStart(nextMonth > 12 ? year + 1 : year, nextMonth > 12 ? nextMonth - 12 : nextMonth), -1) };
}
export function lastClosedPeriod(cadence: Cadence, now: Date): Period {
  const today = dateKey(now), current = periodFor(cadence, today);
  return periodFor(cadence, shiftDay(current.start, -1));
}
export function priorPeriod(cadence: Cadence, period: Period) { return periodFor(cadence, shiftDay(period.start, -1)); }
export function dueReports(now: Date): { cadence: Cadence; period: Period }[] {
  const today = dateKey(now), hour = localHour(now), day = Number(today.slice(8));
  const weekday = new Date(`${today}T12:00:00Z`).getUTCDay(), month = Number(today.slice(5, 7));
  const due: Cadence[] = hour >= 7 ? ['daily'] : [];
  // Due after the proposed hour, not only in a single minute: delayed ticks catch up.
  if (hour >= 8) {
    if (weekday >= 0) due.push('weekly');
    if (day >= 5) due.push('monthly');
    if (![1, 4, 7, 10].includes(month) || day >= 10) due.push('quarterly');
    if (month > 1 || day >= 15) due.push('annual');
  }
  return due.map(cadence => ({ cadence, period: lastClosedPeriod(cadence, now) }))
    .filter(({ cadence, period }) => !['quarterly', 'annual'].includes(cadence) || period.start >= '2027-01-01');
}
