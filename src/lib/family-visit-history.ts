import { admissionDate, stayMinutes } from '@/lib/admission-stays';

export type FamilyVisit = {
  id: string;
  person_id: string;
  person_name: string;
  checked_in_at: string;
  checked_out_at: string | null;
  checked_out: boolean;
};

export type FamilyReservation = {
  id: string;
  status: string;
  child_count?: number;
  adult_count?: number;
  amount_cents?: number;
  payment_status?: string;
  slot: { starts_at: string; ends_at: string; label: string } | null;
};

export type FamilyHistoryDay = {
  date: string;
  reservations: FamilyReservation[];
  visits: FamilyVisit[];
  checked_in_at: string | null;
  checked_out_at: string | null;
  departed: boolean;
  minutes: number | null;
};

// The desk permits one check-in per person per Eastern day. Group the family
// once, so siblings and adjacent reservations do not multiply actual visits.
export function familyHistoryDays(visits: FamilyVisit[], reservations: FamilyReservation[]) {
  const days = new Map<string, FamilyHistoryDay>();
  const group = (timestamp: string) => {
    if (!Number.isFinite(Date.parse(timestamp))) return null;
    const date = admissionDate(timestamp);
    if (!days.has(date)) days.set(date, { date, reservations: [], visits: [], checked_in_at: null,
      checked_out_at: null, departed: false, minutes: null });
    return days.get(date)!;
  };
  for (const reservation of reservations) {
    if (reservation.slot) group(reservation.slot.starts_at)?.reservations.push(reservation);
  }
  for (const visit of visits) group(visit.checked_in_at)?.visits.push(visit);
  for (const row of days.values()) {
    row.reservations.sort((a, b) => Date.parse(a.slot!.starts_at) - Date.parse(b.slot!.starts_at) || a.id.localeCompare(b.id));
    row.visits.sort((a, b) => Date.parse(a.checked_in_at) - Date.parse(b.checked_in_at) || a.id.localeCompare(b.id));
    row.checked_in_at = row.visits[0]?.checked_in_at ?? null;
    row.departed = row.visits.length > 0 && row.visits.every(visit => visit.checked_out);
    // A partial checkout cannot establish when the whole family left.
    if (row.visits.length && row.visits.every(visit => stayMinutes(visit.checked_in_at, visit.checked_out_at) !== null)) {
      row.checked_out_at = row.visits.reduce((end, visit) => Date.parse(visit.checked_out_at!) > Date.parse(end)
        ? visit.checked_out_at! : end, row.visits[0].checked_out_at!);
      row.minutes = stayMinutes(row.checked_in_at, row.checked_out_at);
    }
  }
  return [...days.values()].sort((a, b) => b.date.localeCompare(a.date));
}
