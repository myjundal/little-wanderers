import { loadAllOpenPlaySlots } from '@/lib/open-play-reservations';
import { readBatchedIds } from '@/lib/batched-query';
import { readPrivatePartyDays, overlapsPrivateParty } from '@/lib/private-party-open-play';
import { getWaiverStatus, WAIVER_STATUS_SELECT } from '@/lib/waivers';
import { requireStaffContext, requireOwnerContext } from '@/lib/authz';
import { getPartyDateKey, toPartyDateTimeIso } from '@/lib/party-config';
import { getReservationAdmissionStatuses } from '@/lib/reservation-admission-status';
import { squareEnvironment } from '@/lib/square-client';
import {
  SOFT_OPENING_START,
  defaultOpenPlayCapacity,
  formatOpenPlayReservationError,
  isMissingOpenPlayReservationTable,
  OPEN_PLAY_RESERVATION_SELECT,
  OPEN_PLAY_SLOT_SELECT,
  sanitizeReservationCount,
} from '@/lib/open-play-reservations';

export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = { 'cache-control': 'no-store, max-age=0' };

type SlotPayload = {
  label?: string;
  starts_at?: string;
  ends_at?: string;
  capacity_children?: number;
  capacity_total?: number | null;
  status?: string;
  notes?: string | null;
};

type SlotStatusPayload = {
  action?: 'update_slots';
  status?: string;
  date?: string;
  start_date?: string;
  end_date?: string;
  starts_at?: string;
  ends_at?: string;
  window_start?: string;
  window_end?: string;
};

function normalizeSlotStatus(input: unknown) {
  const value = typeof input === 'string' ? input : 'open';
  return ['open', 'hidden', 'closed'].includes(value) ? value : 'open';
}

function easternTimeKey(iso: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date(iso));

  const hour = parts.find((part) => part.type === 'hour')?.value ?? '00';
  const minute = parts.find((part) => part.type === 'minute')?.value ?? '00';
  return `${hour}:${minute}`;
}

function easternDayBoundary(value: string, nextDay = false): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const day = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== value) return null;
  if (nextDay) day.setUTCDate(day.getUTCDate() + 1);
  return new Date(toPartyDateTimeIso(day.toISOString().slice(0, 10), 0));
}

export async function GET(req?: Request) {
  const context = await requireStaffContext();
  if (!context.ok) return context.response;

  try {
    const date = (req ? new URL(req.url).searchParams.get('date') : null) ?? getPartyDateKey(new Date());
    const dayStart = easternDayBoundary(date), dayEnd = easternDayBoundary(date, true);
    if (!dayStart || !dayEnd) return Response.json({ ok: false, error: 'Choose a valid date.' }, { status: 400, headers: NO_STORE_HEADERS });
    const monthStart = toPartyDateTimeIso(`${date.slice(0, 7)}-01`, 0);
    const nextMonth = new Date(`${date.slice(0, 7)}-01T12:00:00Z`);
    nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
    const monthEnd = toPartyDateTimeIso(nextMonth.toISOString().slice(0, 10), 0);
    const [slotsRes, reservationsRes, calendarRes] = await Promise.all([
      loadAllOpenPlaySlots(context.admin
        .from('open_play_reservation_slots')
        .select(OPEN_PLAY_SLOT_SELECT)
        .eq('is_soft_opening', true)
        .gte('starts_at', SOFT_OPENING_START)
        .gte('starts_at', monthStart).lt('starts_at', monthEnd)
        .order('starts_at', { ascending: true })),
      loadAllOpenPlaySlots(context.admin
        .from('open_play_reservations')
        .select(`${OPEN_PLAY_RESERVATION_SELECT}, slot:open_play_reservation_slots!inner(${OPEN_PLAY_SLOT_SELECT})`)
        .gte('slot.starts_at', dayStart.toISOString()).lt('slot.starts_at', dayEnd.toISOString())
        .order('created_at', { ascending: false }).order('id')),
      loadAllOpenPlaySlots(context.admin.from('open_play_reservations')
        .select('id,slot_id,child_count,adult_count,status,slot:open_play_reservation_slots!inner(starts_at)')
        .gte('slot.starts_at', monthStart).lt('slot.starts_at', monthEnd).order('id')),
    ]);

    if (slotsRes.error) throw new Error(slotsRes.error.message);
    if (reservationsRes.error) throw new Error(reservationsRes.error.message);
    if (calendarRes.error) throw new Error(calendarRes.error.message);

    const householdIds = [...new Set((reservationsRes.data ?? []).map((item) => item.household_id as string).filter(Boolean))];
    const [privatePartyDays, admission, familyData] = await Promise.all([
      readPrivatePartyDays(context.admin, slotsRes.data ?? []),
      getReservationAdmissionStatuses(context.admin, reservationsRes.data ?? [], squareEnvironment()),
      Promise.all([
        readBatchedIds(householdIds, ids => context.admin.from('households').select('id,name,email,phone').in('id', ids).order('id')),
        readBatchedIds(householdIds, ids => context.admin.from('people').select('id,household_id,first_name,last_name,role').in('household_id', ids).order('created_at', { ascending: true }).order('id')),
        readBatchedIds(householdIds, ids => context.admin.from('waivers').select(`household_id,${WAIVER_STATUS_SELECT}`).in('household_id', ids).order('id')),
      ]),
    ]);
    const effectiveSlots = (slotsRes.data ?? []).map(slot => ({ ...slot,
      is_private_party_blocked: overlapsPrivateParty(slot, privatePartyDays),
      status: overlapsPrivateParty(slot, privatePartyDays) ? 'closed' : slot.status,
    }));

    let waiverRows: Array<{ household_id: string; signed_at?: string | null; signed_date?: string | null; waiver_expires_at?: string | null; waiver_version?: string | null; covered_person_ids?: string[] | null }> = [];
    const childIdsByHousehold = new Map<string, string[]>();
    const peopleByHousehold = new Map<string, string[]>();
    let householdsById = new Map<string, { name: string | null; email: string | null; phone: string | null }>();

    if (householdIds.length > 0) {
      const [householdsRes, peopleRes, waiversRes] = familyData;

      if (householdsRes.error) throw new Error(householdsRes.error.message);
      if (waiversRes.error) throw new Error('Unable to verify family waivers.');
      waiverRows = waiversRes.data ?? [];
      if (peopleRes.error) throw new Error(peopleRes.error.message);

      householdsById = new Map((householdsRes.data ?? []).map((item) => [item.id as string, {
        name: item.name as string | null,
        email: item.email as string | null,
        phone: item.phone as string | null,
      }]));

      (peopleRes.data ?? []).forEach((person) => {
        const householdId = person.household_id as string;
        if (person.role === 'child') childIdsByHousehold.set(householdId, [...(childIdsByHousehold.get(householdId) ?? []), person.id]);
        const name = [person.first_name, person.last_name].filter(Boolean).join(' ').trim();
        if (!name) return;
        const current = peopleByHousehold.get(householdId) ?? [];
        current.push(`${name}${person.role === 'child' ? ' (child)' : person.role === 'adult' ? ' (adult)' : ''}`);
        peopleByHousehold.set(householdId, current);
      });
    }

    const reservations = (reservationsRes.data ?? []).map((reservation) => {
      const household = householdsById.get(reservation.household_id as string) ?? null;
      const waiver = getWaiverStatus(waiverRows.filter(w => w.household_id === reservation.household_id), new Date(), reservation.child_ids?.length ? reservation.child_ids : childIdsByHousehold.get(reservation.household_id) ?? []);
      return {
        ...reservation,
        admission_status: admission.get(reservation.id),
        waiver_status: waiver.status, waiver_signed_at: waiver.signedAt, waiver_expires_at: waiver.expiresAt,
        household_name: household?.name ?? null,
        household_email: household?.email ?? null,
        household_phone: household?.phone ?? null,
        people: peopleByHousehold.get(reservation.household_id as string) ?? [],
      };
    });

    return Response.json({ ok: true, date, slots: effectiveSlots, reservations, calendar_reservations: calendarRes.data ?? [] }, { headers: NO_STORE_HEADERS });
  } catch (e: unknown) {
    const rawMessage = e instanceof Error ? e.message : 'unknown error';
    const status = isMissingOpenPlayReservationTable(rawMessage) ? 503 : 500;
    return Response.json({ ok: false, error: formatOpenPlayReservationError(rawMessage) }, { status, headers: NO_STORE_HEADERS });
  }
}

export async function POST(req: Request) {
  const context = await requireOwnerContext();
  if (!context.ok) return context.response;

  try {
    const body = (await req.json().catch(() => null)) as SlotPayload | null;
    const label = typeof body?.label === 'string' && body.label.trim() ? body.label.trim().slice(0, 80) : 'Open Play';
    const startsAt = typeof body?.starts_at === 'string' ? body.starts_at : '';
    const endsAt = typeof body?.ends_at === 'string' ? body.ends_at : '';
    const start = new Date(startsAt);
    const end = new Date(endsAt);

    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) {
      return Response.json({ ok: false, error: 'Choose a valid start and end time.' }, { status: 400, headers: NO_STORE_HEADERS });
    }

    if (start.getTime() < new Date(SOFT_OPENING_START).getTime()) {
      return Response.json({ ok: false, error: 'Open Play reservations begin November 11.' }, { status: 400, headers: NO_STORE_HEADERS });
    }

    const capacityChildren = sanitizeReservationCount(body?.capacity_children, defaultOpenPlayCapacity(start), 200);
    const capacityTotal = body?.capacity_total == null ? null : sanitizeReservationCount(body.capacity_total, capacityChildren * 2, 400);
    const notes = typeof body?.notes === 'string' && body.notes.trim() ? body.notes.trim().slice(0, 500) : null;

    const { data, error } = await context.admin
      .from('open_play_reservation_slots')
      .insert({
        label,
        starts_at: start.toISOString(),
        ends_at: end.toISOString(),
        capacity_children: capacityChildren,
        capacity_total: capacityTotal,
        status: normalizeSlotStatus(body?.status),
        notes,
        is_soft_opening: true,
        created_by_user_id: context.user.id,
      })
      .select(OPEN_PLAY_SLOT_SELECT)
      .maybeSingle();

    if (error) throw new Error(error.message);

    return Response.json({ ok: true, slot: data }, { headers: NO_STORE_HEADERS });
  } catch (e: unknown) {
    const rawMessage = e instanceof Error ? e.message : 'unknown error';
    const status = isMissingOpenPlayReservationTable(rawMessage) ? 503 : 500;
    return Response.json({ ok: false, error: formatOpenPlayReservationError(rawMessage) }, { status, headers: NO_STORE_HEADERS });
  }
}

export async function PATCH(req: Request) {
  const context = await requireOwnerContext();
  if (!context.ok) return context.response;

  try {
    const body = (await req.json().catch(() => null)) as SlotStatusPayload | null;
    if (body?.action !== 'update_slots') {
      return Response.json({ ok: false, error: 'invalid action' }, { status: 400, headers: NO_STORE_HEADERS });
    }

    const nextStatus = normalizeSlotStatus(body.status);
    let start: Date | null = null;
    let end: Date | null = null;

    if (body.starts_at && body.ends_at) {
      start = new Date(body.starts_at);
      end = new Date(body.ends_at);
    } else if (body.date) {
      start = easternDayBoundary(body.date);
      end = easternDayBoundary(body.date, true);
    } else if (body.start_date && body.end_date) {
      start = easternDayBoundary(body.start_date);
      end = easternDayBoundary(body.end_date, true);
    }

    if (!start || !end || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) {
      return Response.json({ ok: false, error: 'Choose a valid date range.' }, { status: 400, headers: NO_STORE_HEADERS });
    }

    let query = context.admin
      .from('open_play_reservation_slots')
      .select('id,starts_at,ends_at')
      .eq('is_soft_opening', true)
      .gte('starts_at', new Date(Math.max(start.getTime(), new Date(SOFT_OPENING_START).getTime())).toISOString())
      .lt('starts_at', end.toISOString());

    if (body.window_start && body.window_end) {
      query = query.order('starts_at', { ascending: true });
    }

    const { data, error } = await query;
    if (error) throw new Error(error.message);

    const matchingIds = (data ?? [])
      .filter((slot) => {
        if (!body.window_start || !body.window_end) return true;
        return easternTimeKey(slot.starts_at as string) === body.window_start && easternTimeKey(slot.ends_at as string) === body.window_end;
      })
      .map((slot) => slot.id as string);

    if (matchingIds.length === 0) {
      return Response.json({ ok: true, updated_count: 0 }, { headers: NO_STORE_HEADERS });
    }

    const { error: updateError } = await context.admin
      .from('open_play_reservation_slots')
      .update({ status: nextStatus })
      .in('id', matchingIds);

    if (updateError) throw new Error(updateError.message);

    return Response.json({ ok: true, updated_count: matchingIds.length }, { headers: NO_STORE_HEADERS });
  } catch (e: unknown) {
    const rawMessage = e instanceof Error ? e.message : 'unknown error';
    const status = isMissingOpenPlayReservationTable(rawMessage) ? 503 : 500;
    return Response.json({ ok: false, error: formatOpenPlayReservationError(rawMessage) }, { status, headers: NO_STORE_HEADERS });
  }
}
