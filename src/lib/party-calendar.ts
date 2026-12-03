import { getPartyDateKey } from '@/lib/party-config';

export function shiftPartyMonth(month: string, offset: number) {
  const date = new Date(`${month}-01T12:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + offset);
  return date.toISOString().slice(0, 7);
}

export function partyCalendarDays(month: string) {
  const first = new Date(`${month}-01T12:00:00Z`);
  const last = new Date(first);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  const cells = Math.ceil((first.getUTCDay() + last.getUTCDate()) / 7) * 7;
  return Array.from({ length: cells }, (_, index) => {
    const day = new Date(first);
    day.setUTCDate(1 - first.getUTCDay() + index);
    return day.toISOString().slice(0, 10);
  });
}

export function partiesOnDate<T extends { start_time: string }>(items: T[], date: string) {
  return items.filter(item => getPartyDateKey(item.start_time) === date)
    .sort((a, b) => Date.parse(a.start_time) - Date.parse(b.start_time));
}
