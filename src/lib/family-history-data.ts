import type { SupabaseClient } from '@supabase/supabase-js';
import { getAdmissionCheckouts } from '@/lib/admission-checkout';
import type { FamilyReservation, FamilyVisit } from '@/lib/family-visit-history';

type Checkin = { id: string; person_id: string; checked_in_at: string };

// ID cursors keep large families' history complete past the API's row cap.
async function allRows<T extends { id: string }>(query: (cursor: string) => PromiseLike<{
  data: T[] | null; error: { message: string } | null;
}>) {
  const rows: T[] = [];
  let cursor = '';
  for (;;) {
    const result = await query(cursor);
    if (result.error || !result.data) throw new Error('History source unavailable.');
    rows.push(...result.data);
    if (result.data.length < 500) return rows;
    if (rows.length >= 15000) throw new Error('History needs a narrower range.');
    const next = result.data[result.data.length - 1].id;
    if (next <= cursor) throw new Error('Unable to load complete history.');
    cursor = next;
  }
}

export async function loadFamilyHistory(admin: SupabaseClient, householdId: string, names: Map<string, string>) {
  let visits: FamilyVisit[] = [], reservations: FamilyReservation[] = [];
  let visitError: string | null = null, reservationError: string | null = null, departureError: string | null = null;
  await Promise.all([
    (async () => {
      let checkins: Checkin[];
      try {
        checkins = await allRows<Checkin>(cursor => {
          // IDs originate in the loaded household/people rows, not URL input.
          let query = admin.from('checkins').select('id,person_id,checked_in_at')
            .or(`household_id.eq.${householdId}${names.size ? `,person_id.in.(${[...names.keys()].join(',')})` : ''}`)
            .order('id').limit(500);
          if (cursor) query = query.gt('id', cursor);
          return query;
        });
      } catch { visitError = 'Unable to load visit history. Please refresh.'; return; }
      let departures = new Map<string, string | null>();
      try { departures = await getAdmissionCheckouts(admin, checkins); }
      catch { departureError = 'Unable to load departure times. Arrival records are still shown; please refresh.'; }
      visits = checkins.map(visit => ({ ...visit, person_name: names.get(visit.person_id) ?? 'Family member',
        checked_out: departures.has(visit.id), checked_out_at: departures.get(visit.id) ?? null }));
    })(),
    (async () => {
      try {
        type RawReservation = Omit<FamilyReservation, 'slot'> & { slot: FamilyReservation['slot'] | NonNullable<FamilyReservation['slot']>[] };
        const rows = await allRows<RawReservation>(cursor => {
          let query = admin.from('open_play_reservations')
            .select('id,status,child_count,adult_count,amount_cents,payment_status,slot:open_play_reservation_slots(starts_at,ends_at,label)')
            .eq('household_id', householdId).order('id').limit(500);
          if (cursor) query = query.gt('id', cursor);
          return query;
        });
        reservations = rows.map(row => ({ ...row, slot: Array.isArray(row.slot) ? row.slot[0] ?? null : row.slot }));
        if (reservations.some(row => !row.slot || !Number.isFinite(Date.parse(row.slot.starts_at)) || !Number.isFinite(Date.parse(row.slot.ends_at)))) {
          throw new Error('Reservation slot unavailable.');
        }
      } catch { reservationError = 'Unable to load complete Open Play reservation history. Please refresh.'; }
    })(),
  ]);
  return { visits, reservations, visitError, reservationError, departureError };
}
