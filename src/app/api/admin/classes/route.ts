import type { SupabaseClient } from '@supabase/supabase-js';
import { classRosterPaymentChoice } from '@/lib/class-rosters';
import { revalidateTag } from 'next/cache';
import { requireStaffContext, requireClassManagementContext } from '@/lib/authz';

export const dynamic = 'force-dynamic';

const CLASS_SELECT = 'id,title,category,start_time,end_time,duration_minutes,instructor_name,description,age_range,caregiver_participation,schedule_note,schedule_label,capacity,price_cents,status,created_at,updated_at';
const CLASS_SELECT_BASE = 'id,title,category,start_time,end_time,capacity,price_cents,status,created_at,updated_at';

type AttendanceStatus = 'unknown' | 'attended' | 'cancelled' | 'no_show';

type ClassRow = {
  id: string;
  title: string;
  category: string | null;
  start_time: string;
  end_time: string;
  duration_minutes?: number | null;
  instructor_name?: string | null;
  description?: string | null;
  age_range?: string | null;
  caregiver_participation?: string | null;
  schedule_note?: string | null;
  schedule_label?: string | null;
  capacity: number | null;
  price_cents: number;
  status: string;
};

function normalizeOptionalText(value: unknown) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function isMissingClassDetailColumn(message: string) {
  return /column .* does not exist|Could not find the '.*' column/i.test(message);
}

function isMissingDurationColumn(message: string) {
  return /duration_minutes/i.test(message) && isMissingClassDetailColumn(message);
}

function parseClassPayload(body: Record<string, unknown>) {
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  const category = normalizeOptionalText(body.category);
  const instructor_name = normalizeOptionalText(body.instructor_name);
  const description = normalizeOptionalText(body.description);
  const age_range = normalizeOptionalText(body.age_range);
  const caregiver_participation = normalizeOptionalText(body.caregiver_participation);
  const schedule_note = normalizeOptionalText(body.schedule_note);
  const schedule_label = normalizeOptionalText(body.schedule_label);
  const start_time = typeof body.start_time === 'string' ? body.start_time : '';
  const end_time = typeof body.end_time === 'string' ? body.end_time : '';
  const capacity = body.capacity == null || body.capacity === '' ? null : Number(body.capacity);
  const price_cents = body.price_cents == null || body.price_cents === '' ? 0 : Number(body.price_cents);
  const status = body.status === 'cancelled' ? 'cancelled' : 'scheduled';

  const start = new Date(start_time);
  const end = new Date(end_time);

  if (!title) return { error: 'class title is required' } as const;
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) {
    return { error: 'start time and end time must form a valid range' } as const;
  }
  if (capacity != null && (!Number.isInteger(capacity) || capacity < 0)) {
    return { error: 'capacity must be a whole number greater than or equal to 0' } as const;
  }
  if (!Number.isFinite(price_cents) || price_cents < 0) {
    return { error: 'price must be greater than or equal to 0' } as const;
  }

  const duration_minutes = Math.max(Math.round((end.getTime() - start.getTime()) / 60_000), 1);
  const baseData = {
    title,
    category,
    start_time: start.toISOString(),
    end_time: end.toISOString(),
    capacity,
    price_cents: Math.round(price_cents),
    status,
    instructor_name,
    description,
    age_range,
    caregiver_participation,
    schedule_note,
    schedule_label,
  };

  return {
    data: { ...baseData, duration_minutes },
    dataWithoutDuration: baseData,
  } as const;
}

async function selectClasses(admin: SupabaseClient) {
  const primary = await admin.from('classes').select(CLASS_SELECT).order('start_time', { ascending: true });
  if (!primary.error) return primary.data as ClassRow[];
  if (isMissingClassDetailColumn(primary.error.message)) {
    const fallback = await admin.from('classes').select(CLASS_SELECT_BASE).order('start_time', { ascending: true });
    if (!fallback.error) return (fallback.data ?? []) as ClassRow[];
    throw new Error(fallback.error.message);
  }
  throw new Error(primary.error.message);
}

async function loadClasses(admin: SupabaseClient) {
  const classes = await selectClasses(admin);
  const ids = classes.map((item) => item.id);

  let regs: {
    id: string;
    class_id: string;
    person_id: string;
    status: string;
    customer_note?: string | null;
    attendance_status?: AttendanceStatus;
    attendance_marked_at?: string | null;
    attendance_marked_by?: string | null;
  }[] = [];

  if (ids.length > 0) {
    const primaryRegs = await admin
      .from('class_registrations')
      .select('id,class_id,person_id,status,attendance_status,attendance_marked_at,attendance_marked_by,customer_note')
      .in('class_id', ids);

    if (primaryRegs.error) {
      throw new Error(primaryRegs.error.message);
    } else {
      regs = primaryRegs.data ?? [];
    }
  }

  const personIds = [...new Set(regs.map((row) => row.person_id))];
  let people = new Map<string, { first_name: string | null; last_name: string | null; household_id: string | null }>();

  if (personIds.length > 0) {
    const { data: peopleRows, error: peopleErr } = await admin
      .from('people')
      .select('id,first_name,last_name,household_id')
      .in('id', personIds);
    if (peopleErr) throw new Error(peopleErr.message);

    people = new Map((peopleRows ?? []).map((row) => [row.id, row]));
  }

  const bookedCounts = new Map<string, number>();
  const registrantsByClass = new Map<string, Array<Record<string, unknown>>>();

  regs.forEach((row) => {
    if (row.status === 'scheduled' || row.status === 'attended') {
      bookedCounts.set(row.class_id, (bookedCounts.get(row.class_id) ?? 0) + 1);
    }

    const person = people.get(row.person_id);
    const list = registrantsByClass.get(row.class_id) ?? [];
    list.push({
      registration_id: row.id,
      person_id: row.person_id,
      person_name: `${person?.first_name ?? ''} ${person?.last_name ?? ''}`.trim() || 'Unknown',
      household_id: person?.household_id ?? null,
      registration_status: row.status,
      payment_choice: classRosterPaymentChoice(row.status, row.customer_note),
      attendance_status: row.attendance_status ?? 'unknown',
      attendance_marked_at: row.attendance_marked_at ?? null,
      attendance_marked_by: row.attendance_marked_by ?? null,
    });
    registrantsByClass.set(row.class_id, list);
  });

  return classes.map((item) => {
    const booked = bookedCounts.get(item.id) ?? 0;
    const registrants = (registrantsByClass.get(item.id) ?? []).sort((a, b) =>
      String(a.person_name).localeCompare(String(b.person_name))
    );

    return {
      ...item,
      duration_minutes:
        item.duration_minutes ??
        Math.max(Math.round((new Date(item.end_time).getTime() - new Date(item.start_time).getTime()) / 60_000), 1),
      instructor_name: item.instructor_name ?? null,
      description: item.description ?? null,
      age_range: item.age_range ?? null,
      caregiver_participation: item.caregiver_participation ?? null,
      schedule_note: item.schedule_note ?? null,
      schedule_label: item.schedule_label ?? null,
      booked_count: booked,
      seats_left: item.capacity == null ? null : Math.max(item.capacity - booked, 0),
      registrants,
    };
  });
}

type ParsedClassPayload = Exclude<ReturnType<typeof parseClassPayload>, { error: string }>;

async function insertClasses(admin: SupabaseClient, payloads: ParsedClassPayload[]) {
  const primary = await admin.from('classes').insert(payloads.map((payload) => payload.data));
  if (!primary.error) return;
  if (isMissingDurationColumn(primary.error.message)) {
    const fallback = await admin.from('classes').insert(payloads.map((payload) => payload.dataWithoutDuration));
    if (!fallback.error) return;
    throw new Error(fallback.error.message);
  }
  if (isMissingClassDetailColumn(primary.error.message)) {
    throw new Error('Class detail columns are missing. Run the latest class metadata migration, then save the class again.');
  }
  throw new Error(primary.error.message);
}

export async function GET() {
  const context = await requireStaffContext();
  if (!context.ok) return context.response;

  try {
    const items = await loadClasses(context.admin);
    return Response.json({ ok: true, items });
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : 'unknown error';
    return Response.json({ ok: false, error: message }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const context = await requireClassManagementContext();
  if (!context.ok) return context.response;

  try {
    const body = (await req.json()) as Record<string, unknown>;
    const rawItems = Array.isArray(body.items) ? body.items : [body];
    if (rawItems.length === 0) return Response.json({ ok: false, error: 'At least one class is required.' }, { status: 400 });
    if (rawItems.length > 120) return Response.json({ ok: false, error: 'Create 120 or fewer classes at a time.' }, { status: 400 });

    const parsedItems: ParsedClassPayload[] = [];
    for (const [index, item] of rawItems.entries()) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        return Response.json({ ok: false, error: `Class ${index + 1}: invalid class payload` }, { status: 400 });
      }

      const parsed = parseClassPayload(item as Record<string, unknown>);
      if ('error' in parsed) return Response.json({ ok: false, error: `Class ${index + 1}: ${parsed.error}` }, { status: 400 });
      parsedItems.push(parsed);
    }

    await insertClasses(context.admin, parsedItems);
    revalidateTag('public-class-catalog');
    const items = await loadClasses(context.admin);
    return Response.json({ ok: true, items, created_count: parsedItems.length });
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : 'unknown error';
    return Response.json({ ok: false, error: message }, { status: 500 });
  }
}
