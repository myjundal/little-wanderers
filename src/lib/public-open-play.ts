import { loadAllOpenPlaySlots } from '@/lib/open-play-reservations';
import { readPrivatePartyDays, overlapsPrivateParty, privatePartyDayForSlot } from '@/lib/private-party-open-play';
import type { SupabaseClient } from '@supabase/supabase-js';
import { PUBLIC_OPEN_PLAY_START, SOFT_OPENING_END, isOpenPlayArrivalAvailable, getOpenPlayBookingNotice } from '@/lib/open-play-reservations';

export type PublicOpenPlaySlot = { id: string; starts_at: string; ends_at: string; remaining_children: number; capacity_children: number; is_closed: boolean; is_full: boolean; is_private_party_blocked: boolean; closing_at: string | null; reopens_at?: string; has_shared_party?: boolean; booking_notice?: string };

// Public output contains availability only. Family contacts, notes and bookings stay private.
const dayFormatter = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });

export async function loadPublicOpenPlaySlots(admin: SupabaseClient): Promise<PublicOpenPlaySlot[]> {
  const slots = await loadAllOpenPlaySlots(admin.from('open_play_reservation_slots').select('id,starts_at,ends_at,status,capacity_children,capacity_total,notes,party_base_capacity_children')
    .eq('is_soft_opening', true).neq('status', 'hidden').gte('starts_at', PUBLIC_OPEN_PLAY_START)
    .lt('starts_at', SOFT_OPENING_END).gt('ends_at', new Date().toISOString()).order('starts_at'));
  if (slots.error) throw new Error('Unable to load arrival windows.');
  if (!slots.data?.length) return [];
  const privateDays = await readPrivatePartyDays(admin, slots.data);
  const occupancy = new Map<string, { children: number; total: number }>();
  for (let offset = 0; ; offset += 500) {
    const reservations = await admin.from('open_play_reservations').select('slot_id,child_count,adult_count,slot:open_play_reservation_slots!inner(starts_at)')
      .gte('slot.starts_at', slots.data[0].starts_at).lt('slot.starts_at', SOFT_OPENING_END).neq('status', 'cancelled').order('id').range(offset, offset + 499);
    if (reservations.error) throw new Error('Unable to confirm availability.');
    for (const row of reservations.data ?? []) {
      const current = occupancy.get(row.slot_id) ?? { children: 0, total: 0 };
      current.children += row.child_count; current.total += row.child_count + row.adult_count; occupancy.set(row.slot_id, current);
    }
    if ((reservations.data?.length ?? 0) < 500) break;
  }
  return slots.data.filter(isOpenPlayArrivalAvailable).map(slot => {
    const used = occupancy.get(slot.id) ?? { children: 0, total: 0 };
    const remaining = Math.max(0, slot.capacity_children - used.children);
    const privateDay = privatePartyDayForSlot(slot, privateDays);
    const morningBlock = privateDays.find(day => day.morning && day.date === dayFormatter.format(new Date(slot.starts_at)));
    const blocked = overlapsPrivateParty(slot, privateDay ? [privateDay] : []);
    const morningClosingLabel = morningBlock ? new Date(morningBlock.starts_at).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' }) : '';
    const notice = getOpenPlayBookingNotice(slot.notes) || (morningBlock ? `Morning private party: Open Play arrivals are 9–10 AM only, up to 10 children. All Open Play guests must leave by ${morningClosingLabel}. Does this shorter visit work for your family? ${morningBlock.reopens_at ? `Open Play resumes at ${new Date(morningBlock.reopens_at).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' })}.` : 'No afternoon Open Play on this date.'}` : null);
    return { id: slot.id, starts_at: slot.starts_at, ends_at: slot.ends_at, remaining_children: remaining, capacity_children: slot.capacity_children,
      has_shared_party: slot.party_base_capacity_children != null,
      ...(notice ? { booking_notice: notice } : {}),
      is_closed: slot.status === 'closed' || blocked, is_private_party_blocked: blocked,
      ...(privateDay?.reopens_at ? { reopens_at: privateDay.reopens_at } : {}),
      closing_at: privateDay?.starts_at ?? null, is_full: remaining === 0 || (slot.capacity_total != null && used.total >= slot.capacity_total) };
  });
}
