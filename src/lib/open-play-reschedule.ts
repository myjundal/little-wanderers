import type { SupabaseClient } from '@supabase/supabase-js';
import { PUBLIC_OPEN_PLAY_START, SOFT_OPENING_END, isOpenPlayArrivalAvailable, OPEN_PLAY_RESERVATION_SELECT } from '@/lib/open-play-reservations';
import { readPrivatePartyDays, overlapsPrivateParty, privatePartyClosingToConfirm } from '@/lib/private-party-open-play';
import { readSoftOpeningFamily } from '@/lib/soft-opening-family';
import { softOpeningAmount } from '@/lib/soft-opening-pricing';
import { getPartyDateKey } from '@/lib/party-config';

type Reservation = {
  id: string; household_id: string; slot_id: string; status: string; child_ids: string[];
  payment_choice: string; payment_status: string; payment_environment: string | null;
  square_order_id: string | null; amount_cents: number; notes: string | null; status_updated_at: string;
};

export class RescheduleError extends Error {
  constructor(message: string, public code = 'reservation_changed') { super(message); }
}

/** Move the original reservation. Its identity, guests and online payment remain intact. */
export async function rescheduleOpenPlay(admin: SupabaseClient, reservation: Reservation, slotId: string, closingConfirmedAt?: string, now = new Date(), partyConfirmedSlot?: string) {
  if (reservation.status !== 'reserved') throw new RescheduleError('Only upcoming reserved visits can be changed.');
  if (reservation.payment_status === 'review' || reservation.payment_environment === 'sandbox') throw new RescheduleError('Please contact us to review this reservation before changing it.');
  const slots = await admin.from('open_play_reservation_slots').select('id,starts_at,ends_at,status,is_soft_opening,notes,party_base_capacity_children').in('id', [reservation.slot_id, slotId]);
  if (slots.error) throw new Error('Unable to check arrival windows.');
  const current = slots.data?.find(slot => slot.id === reservation.slot_id);
  const target = slots.data?.find(slot => slot.id === slotId);
  if (!current || Date.parse(current.starts_at) <= now.getTime()) throw new RescheduleError('This visit has already started. Please contact us for help.');
  if (!target || target.status !== 'open' || !target.is_soft_opening || Date.parse(target.starts_at) <= now.getTime() || Date.parse(target.starts_at) < Date.parse(PUBLIC_OPEN_PLAY_START) || Date.parse(target.starts_at) >= Date.parse(SOFT_OPENING_END) || !isOpenPlayArrivalAvailable(target)) throw new RescheduleError('Please choose an available future arrival window.');
  const privateDays = await readPrivatePartyDays(admin, [target]);
  if (overlapsPrivateParty(target, privateDays)) throw new RescheduleError('This arrival window is unavailable for a private party. Please choose another time.', 'private_party');
  if (target.party_base_capacity_children != null && partyConfirmedSlot !== target.id) throw new RescheduleError('Please confirm that sharing the play space with birthday party guests is okay for your family.', 'shared_party_confirmation');
  const closing = privatePartyClosingToConfirm(target, privateDays);
  if (closing && closingConfirmedAt !== closing) throw new RescheduleError('Please confirm the earlier closing time for your new visit.', 'private_closing_confirmation');
  const patch: Record<string, unknown> = { slot_id: target.id, status_updated_at: now.toISOString() };
  // Only uncommitted admission quotes can change. Never recreate or detach a checkout.
  if (reservation.payment_status !== 'paid' && reservation.payment_choice !== 'now' && !reservation.square_order_id) {
    const family = await readSoftOpeningFamily(admin, reservation.household_id);
    const amount = softOpeningAmount(reservation.child_ids, family.memberships, getPartyDateKey(target.starts_at), family.children);
    patch.amount_cents = amount;
    patch.payment_status = amount === 0 ? 'covered' : 'due';
    patch.payment_choice = amount === 0 ? 'membership' : 'counter';
  }
  // Replace the old date-specific acknowledgment while retaining the family's notes.
  const notes = (reservation.notes || '').split('\n').filter(line => !line.startsWith('Early closing acknowledged:') && !line.startsWith('Shared birthday party acknowledged:')).join('\n').trim();
  patch.notes = [notes, ...(target.party_base_capacity_children != null ? [`Shared birthday party acknowledged: ${target.starts_at}–${target.ends_at}; confirmed at ${now.toISOString()}.`] : []), ...(closing ? [`Early closing acknowledged: Open Play ends at ${new Date(closing).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' })} on ${getPartyDateKey(target.starts_at)} for a private party.`] : [])].filter(Boolean).join('\n') || null;
  let query = admin.from('open_play_reservations').update(patch).eq('id', reservation.id).eq('household_id', reservation.household_id)
    .eq('status', 'reserved').eq('slot_id', reservation.slot_id).eq('status_updated_at', reservation.status_updated_at)
    .eq('payment_choice', reservation.payment_choice).eq('payment_status', reservation.payment_status).eq('amount_cents', reservation.amount_cents);
  query = reservation.square_order_id ? query.eq('square_order_id', reservation.square_order_id) : query.is('square_order_id', null);
  const updated = await query.select(OPEN_PLAY_RESERVATION_SELECT).maybeSingle();
  // Existing database triggers serialize capacity/private-party checks for moves too.
  if (updated.error) {
    if (['23505', '23514', '23503'].includes(updated.error.code)) throw new RescheduleError(updated.error.code === '23505' ? 'You already have a visit at that time. Choose another arrival window.' : updated.error.message);
    throw new Error('Unable to change your reservation.');
  }
  if (!updated.data) throw new RescheduleError('Your reservation changed. Please refresh and try again.');
  return updated.data;
}
