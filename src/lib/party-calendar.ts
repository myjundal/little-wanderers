import { getPartyDateKey } from '@/lib/party-config';

export function shiftPartyMonth(month: string, offset: number) {
  const date = new Date(`${month}-01T12:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + offset);
  return date.toISOString().slice(0, 7);
}

/** Friday-start weeks keep each weekend together, including month boundaries. */
export function partyCalendarDays(month: string) {
  const first = new Date(`${month}-01T12:00:00Z`);
  const last = new Date(first);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  const offset = (first.getUTCDay() + 2) % 7;
  const weeks = Math.ceil((offset + last.getUTCDate()) / 7);
  return Array.from({ length: weeks * 3 }, (_, index) => {
    const day = new Date(first);
    day.setUTCDate(1 - offset + Math.floor(index / 3) * 7 + index % 3);
    return day.toISOString().slice(0, 10);
  }).filter((_, index, days) => {
    const row = Math.floor(index / 3) * 3;
    return days.slice(row, row + 3).some(day => day.startsWith(month));
  });
}

export function currentPartyWeekend(now = new Date()) {
  const today = getPartyDateKey(now);
  const date = new Date(`${today}T12:00:00Z`);
  const weekday = date.getUTCDay();
  if (weekday >= 1 && weekday <= 4) date.setUTCDate(date.getUTCDate() + 5 - weekday);
  return date.toISOString().slice(0, 10);
}

export function partiesOnDate<T extends { start_time: string }>(items: T[], date: string) {
  return items.filter(item => getPartyDateKey(item.start_time) === date)
    .sort((a, b) => Date.parse(a.start_time) - Date.parse(b.start_time));
}
