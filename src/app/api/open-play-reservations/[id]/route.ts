import { NextResponse } from 'next/server';
import { createAdminSupabaseClient } from '@/lib/supabase/admin';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { getLatestHouseholdIdForUser } from '@/lib/households';
import { rescheduleOpenPlay, RescheduleError } from '@/lib/open-play-reschedule';
import {
  formatOpenPlayReservationError,
  isMissingOpenPlayReservationTable,
  isUuid,
  OPEN_PLAY_RESERVATION_SELECT,
} from '@/lib/open-play-reservations';

export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = { 'cache-control': 'no-store, max-age=0' };

export async function PATCH(req: Request, { params: pendingParams }: { params: Promise<{ id: string }> }) {
  const params = await pendingParams;
  try {
    const body = (await req.json().catch(() => null)) as { action?: string; slot_id?: string; contact_email?: string; private_closing_confirmed_at?: string; party_overlap_confirmed_slot?: string } | null;
    if (!body || !['cancel', 'reschedule', 'update_contact'].includes(body.action || '')) {
      return NextResponse.json({ ok: false, error: 'invalid action' }, { status: 400, headers: NO_STORE_HEADERS });
    }
    if (!isUuid(params.id)) {
      return NextResponse.json({ ok: false, error: 'invalid reservation id' }, { status: 400, headers: NO_STORE_HEADERS });
    }

    const server = await createServerSupabaseClient();
    const {
      data: { user },
    } = await server.auth.getUser();

    if (!user) return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401, headers: NO_STORE_HEADERS });

    const admin = createAdminSupabaseClient();
    const householdId = await getLatestHouseholdIdForUser(admin, user.id);
    if (!householdId) {
      return NextResponse.json({ ok: false, error: 'household not found' }, { status: 404, headers: NO_STORE_HEADERS });
    }

    const { data: reservation, error: reservationError } = await admin
      .from('open_play_reservations')
      .select(OPEN_PLAY_RESERVATION_SELECT)
      .eq('id', params.id)
      .eq('household_id', householdId)
      .maybeSingle();

    if (reservationError) throw new Error(reservationError.message);
    if (!reservation) {
      return NextResponse.json({ ok: false, error: 'reservation not found' }, { status: 404, headers: NO_STORE_HEADERS });
    }
    if (body.action === 'reschedule') {
      if (!body.slot_id || !isUuid(body.slot_id)) return NextResponse.json({ ok: false, error: 'Choose a valid arrival window.' }, { status: 400, headers: NO_STORE_HEADERS });
      const updated = await rescheduleOpenPlay(admin, reservation, body.slot_id, body.private_closing_confirmed_at, new Date(), body.party_overlap_confirmed_slot);
      return NextResponse.json({ ok: true, reservation: updated }, { headers: NO_STORE_HEADERS });
    }
    if (body.action === 'update_contact') {
      const email = typeof body.contact_email === 'string' ? body.contact_email.trim().toLowerCase() : '';
      if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return NextResponse.json({ ok: false, error: 'Enter a valid reminder email.' }, { status: 400, headers: NO_STORE_HEADERS });
      const result = await admin.from('open_play_reservations').update({ contact_email: email }).eq('id', reservation.id).eq('household_id', householdId).eq('status', 'reserved').select(OPEN_PLAY_RESERVATION_SELECT).maybeSingle();
      if (result.error) throw new Error(result.error.message);
      if (!result.data) return NextResponse.json({ ok: false, error: 'This reservation is no longer active. Please refresh.' }, { status: 409, headers: NO_STORE_HEADERS });
      return NextResponse.json({ ok: true, reservation: result.data }, { headers: NO_STORE_HEADERS });
    }
    if (reservation.payment_choice === 'now' || reservation.payment_status === 'paid') {
      return NextResponse.json({ok:false,error:'Please contact us to change or cancel a reservation with online checkout so we can review your payment.'},{status:409,headers:NO_STORE_HEADERS});
    }
    if (reservation.status === 'cancelled') {
      return NextResponse.json({ ok: true, reservation, already_cancelled: true }, { headers: NO_STORE_HEADERS });
    }
    if (reservation.status !== 'reserved') {
      return NextResponse.json({ ok: false, error: `This reservation is already marked ${reservation.status}.` }, { status: 409, headers: NO_STORE_HEADERS });
    }

    const now = new Date().toISOString();
    const { data: updated, error: updateError } = await admin
      .from('open_play_reservations')
      .update({
        status: 'cancelled',
        cancelled_at: now,
        cancelled_by_user_id: user.id,
        status_updated_at: now,
      })
      .eq('id', params.id)
      .eq('household_id', householdId)
      .eq('status', 'reserved')
      .neq('payment_choice', 'now')
      .neq('payment_status', 'paid')
      .select(OPEN_PLAY_RESERVATION_SELECT)
      .maybeSingle();

    if (updateError) throw new Error(updateError.message);
    if (!updated) return NextResponse.json({ ok: false, error: 'Reservation status changed. Refresh and try again.' }, { status: 409, headers: NO_STORE_HEADERS });

    return NextResponse.json({ ok: true, reservation: updated }, { headers: NO_STORE_HEADERS });
  } catch (e: unknown) {
    if (e instanceof RescheduleError) return NextResponse.json({ ok: false, error: e.message, code: e.code }, { status: 409, headers: NO_STORE_HEADERS });
    const rawMessage = e instanceof Error ? e.message : 'unknown error';
    const status = isMissingOpenPlayReservationTable(rawMessage) ? 503 : 500;
    return NextResponse.json({ ok: false, error: formatOpenPlayReservationError(rawMessage) }, { status, headers: NO_STORE_HEADERS });
  }
}
