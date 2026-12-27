'use client';

import { startVisiblePolling } from '@/lib/visible-polling';
import PartyPrivacyEditor from '@/components/staff/PartyPrivacyEditor';
import { PARTY_PRIVACY_UPDATED_EVENT } from '@/lib/private-party-open-play';

import { useCallback, useEffect, useMemo, useState } from 'react';
import PartyGuestWaivers from '@/components/waivers/PartyGuestWaivers';
import PartyScheduleEditor, { type PartySchedule } from '@/components/staff/PartyScheduleEditor';
import PartyBookingCalendar from '@/components/staff/PartyBookingCalendar';
import { currentPartyWeekend, partiesOnDate } from '@/lib/party-calendar';
import { PARTY_TIME_ZONE } from '@/lib/party-config';
import { PARTY_SCHEDULE_UPDATED_EVENT } from '@/lib/party-management';
import StaffFamilyRegistration from '@/components/staff/StaffFamilyRegistration';
import Link from 'next/link';
import ClassCheckIn from '@/components/classes/ClassCheckIn';
import ClassCounterPayment from '@/components/classes/ClassCounterPayment';
import ClassPreRegistrationRosters, { ClassViewSwitcher } from '@/components/classes/ClassPreRegistrationRosters';
import { classRosterPaymentLabel, type RosterSession } from '@/lib/class-rosters';
import { groupPartyBookings, hasPartyCancellationRequest as hasCancellationRequest, isCompletedParty } from '@/lib/party-booking-groups';

type OccupancyEvent = {
  id: string;
  event_type: string;
  delta: number;
  created_at: string;
  notes: string | null;
};

type OccupancyState = {
  occupancy: number;
  capacity: number;
  progress: number;
  crowd_level: string;
  label: string;
  description: string;
  accent: string;
  accent_strong: string;
  effective_date: string;
  events: OccupancyEvent[];
};

type ClassItem = {
  id: string;
  title: string;
  category: string | null;
  start_time: string;
  end_time: string;
  duration_minutes: number | null;
  instructor_name: string | null;
  description: string | null;
  age_range: string | null;
  caregiver_participation: string | null;
  schedule_note: string | null;
  schedule_label: string | null;
  capacity: number | null;
  price_cents: number;
  status: 'scheduled' | 'cancelled' | 'completed';
  booked_count: number;
  seats_left: number | null;
  registrants: {
    registration_id: string;
    person_id: string;
    person_name: string;
    household_id: string | null;
    registration_status: 'preregistered' | 'scheduled' | 'cancelled' | 'waitlist' | 'attended';
    payment_choice?: string | null;
    attendance_status: 'unknown' | 'attended' | 'cancelled' | 'no_show';
    attendance_marked_at: string | null;
    attendance_marked_by: string | null;
  }[];
};

type ClassSeries = ClassItem & {
  occurrences: ClassItem[];
};

type PartyBookingItem = {
  id: string;
  household_id: string;
  household_name: string;
  household_email: string | null;
  start_time: string;
  end_time: string;
  room: string | null;
  is_private: boolean;
  headcount_expected: number | null;
  price_quote_cents: number | null;
  notes: string | null;
  status: 'pending' | 'confirmed' | 'cancelled' | 'early_access_hold';
  status_updated_at: string | null;
  current_child_count: number;
  current_adult_count: number;
  final_child_count: number | null;
  final_adult_count: number | null;
  final_total_count: number | null;
  attendance_finalized_at: string | null;
  attendance_notes: string | null;
  birthday_child_name: string | null;
  birthday_age: number | null;
  occasion_details: string | null;
};

type StaffDashboardView = 'overview' | 'classes' | 'parties' | 'occupancy';
type ClassRepeatMode = 'weekly' | 'daily' | 'weekdays';

function celebrationLines(item: Pick<PartyBookingItem, 'birthday_child_name' | 'birthday_age' | 'occasion_details'>) {
  const lines: string[] = [];
  if (item.birthday_child_name) {
    lines.push(item.birthday_age ? `Birthday: ${item.birthday_child_name} — turning ${item.birthday_age}` : `Birthday: ${item.birthday_child_name}`);
  }
  if (item.occasion_details) lines.push(`Occasion: ${item.occasion_details}`);
  return lines;
}

function partyStatusLabel(item: PartyBookingItem, now: number) {
  if (hasCancellationRequest(item)) return 'Cancellation requested';
  if (isCompletedParty(item, now)) return 'Completed';
  if (item.status === 'early_access_hold') return 'Confirmed';
  return item.status;
}

const sectionStyle: React.CSSProperties = {
  marginTop: 24,
  border: '1px solid #e8dfef',
  borderRadius: 24,
  background: 'linear-gradient(180deg,#fff,#fbf8f3)',
  padding: 20,
  boxShadow: '0 16px 28px rgba(158,143,191,0.08)',
};

const inputStyle: React.CSSProperties = {
  width: '100%',
  padding: '10px 12px',
  borderRadius: 12,
  border: '1px solid #ddd1ea',
  background: '#fff',
};

const buttonStyle: React.CSSProperties = {
  border: 'none',
  borderRadius: 14,
  padding: '14px 18px',
  fontWeight: 700,
  cursor: 'pointer',
};

const classFormPanelStyle: React.CSSProperties = {
  border: '1px solid #eadfff',
  borderRadius: 18,
  padding: 14,
  background: '#fff',
};

const labelStyle: React.CSSProperties = {
  display: 'grid',
  gap: 6,
  color: '#5f5278',
  fontSize: 13,
  fontWeight: 800,
};

const ownerToolLinkStyle: React.CSSProperties = {
  borderRadius: 12,
  border: '1px solid #ddd1ea',
  padding: '10px 12px',
  color: '#5f3da4',
  fontWeight: 700,
  textDecoration: 'none',
  background: '#fff',
};

function StaffRecordGroup({
  title,
  count,
  empty,
  defaultOpen = true,
  tone = 'active',
  children,
}: {
  title: string;
  count: number;
  empty: string;
  defaultOpen?: boolean;
  tone?: 'active' | 'attention' | 'archive';
  children: React.ReactNode;
}) {
  const background = tone === 'archive' ? '#fff' : tone === 'attention' ? '#fff8fb' : '#fcf9ff';
  const border = tone === 'archive' ? '#eadff3' : tone === 'attention' ? '#f1c3da' : '#efe3ff';

  return (
    <details open={defaultOpen} style={{ border: `1px solid ${border}`, borderRadius: 18, padding: 14, background }}>
      <summary style={{ cursor: 'pointer', listStyle: 'none' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <h3 style={{ margin: 0, color: '#4f3f82' }}>{title}</h3>
          <span style={{ borderRadius: 999, padding: '4px 10px', background: '#fff', border: '1px solid #eadff3', color: '#7a6d97', fontWeight: 800, fontSize: 13 }}>
            {count}
          </span>
        </div>
      </summary>
      <div style={{ marginTop: 12 }}>
        {count === 0 ? (
          <p style={{ margin: 0, color: '#7a6d97' }}>{empty}</p>
        ) : (
          <div style={{ display: 'grid', gap: tone === 'archive' ? 8 : 12 }}>
            {children}
          </div>
        )}
      </div>
    </details>
  );
}

function emptyClassForm() {
  const start = new Date();
  start.setHours(start.getHours() + 1, 0, 0, 0);
  const end = new Date(start);
  end.setHours(end.getHours() + 1);

  return {
    title: '',
    category: '',
    date: localDateInputValue(start),
    start_time: localTimeInputValue(start),
    end_time: localTimeInputValue(end),
    instructor_name: '',
    age_range: '',
    caregiver_participation: '',
    schedule_note: '',
    schedule_label: '',
    capacity: '12',
    price_dollars: '0',
    description: '',
    status: 'scheduled',
  };
}

type ClassForm = ReturnType<typeof emptyClassForm>;

function localDateInputValue(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function localTimeInputValue(date: Date) {
  const hour = String(date.getHours()).padStart(2, '0');
  const minute = String(date.getMinutes()).padStart(2, '0');
  return `${hour}:${minute}`;
}

function toDateTimeISO(date: string, time: string) {
  return new Date(`${date}T${time}:00`).toISOString();
}

function addDaysToDate(date: string, days: number) {
  const next = new Date(`${date}T00:00:00`);
  next.setDate(next.getDate() + days);
  return localDateInputValue(next);
}

function buildRepeatDates(startDate: string, mode: ClassRepeatMode, count: number) {
  const dates: string[] = [];
  const safeCount = Math.min(Math.max(count, 1), 120);
  const cursor = new Date(`${startDate}T00:00:00`);
  let guard = 0;

  while (dates.length < safeCount && guard < 370) {
    const day = cursor.getDay();
    if (mode !== 'weekdays' || (day !== 0 && day !== 6)) {
      dates.push(localDateInputValue(cursor));
    }
    cursor.setDate(cursor.getDate() + (mode === 'weekly' ? 7 : 1));
    guard += 1;
  }

  return dates;
}

function classPayloadFromForm(form: ClassForm, date = form.date, status = form.status) {
  return {
    title: form.title,
    category: form.category,
    start_time: toDateTimeISO(date, form.start_time),
    end_time: toDateTimeISO(date, form.end_time),
    instructor_name: form.instructor_name,
    age_range: form.age_range,
    caregiver_participation: form.caregiver_participation,
    schedule_note: form.schedule_note,
    schedule_label: form.schedule_label,
    capacity: form.capacity,
    price_cents: Math.round(Number(form.price_dollars || '0') * 100),
    description: form.description,
    status,
  };
}

function fromClass(item: ClassItem) {
  const start = new Date(item.start_time);
  const end = new Date(item.end_time);

  return {
    title: item.title,
    category: item.category ?? '',
    date: localDateInputValue(start),
    start_time: localTimeInputValue(start),
    end_time: localTimeInputValue(end),
    instructor_name: item.instructor_name ?? '',
    age_range: item.age_range ?? '',
    caregiver_participation: item.caregiver_participation ?? '',
    schedule_note: item.schedule_note ?? '',
    schedule_label: item.schedule_label ?? '',
    capacity: item.capacity == null ? '' : String(item.capacity),
    price_dollars: (item.price_cents / 100).toFixed(2),
    description: item.description ?? '',
    status: item.status,
  };
}

function classSeriesKey(item: ClassItem) {
  return [
    item.title,
    item.category ?? '',
    item.schedule_label ?? '',
    item.duration_minutes ?? '',
    item.capacity ?? '',
    item.price_cents,
    item.status,
  ].join('::');
}

function firstClassText(occurrences: ClassItem[], key: keyof Pick<ClassItem, 'category' | 'instructor_name' | 'description' | 'age_range' | 'caregiver_participation' | 'schedule_note' | 'schedule_label'>) {
  return occurrences.find((item) => item[key])?.[key] ?? null;
}

function classSeriesBase(occurrences: ClassItem[]) {
  const sorted = [...occurrences].sort((a, b) => new Date(a.start_time).getTime() - new Date(b.start_time).getTime());
  const base = sorted[0];
  return {
    ...base,
    category: firstClassText(sorted, 'category'),
    instructor_name: firstClassText(sorted, 'instructor_name'),
    description: firstClassText(sorted, 'description'),
    age_range: firstClassText(sorted, 'age_range'),
    caregiver_participation: firstClassText(sorted, 'caregiver_participation'),
    schedule_note: firstClassText(sorted, 'schedule_note'),
    schedule_label: firstClassText(sorted, 'schedule_label'),
    duration_minutes: sorted.find((item) => item.duration_minutes)?.duration_minutes ?? base.duration_minutes,
  };
}

function groupClassSeries(items: ClassItem[]) {
  const groups = new Map<string, ClassItem[]>();
  items.forEach((item) => {
    const key = classSeriesKey(item);
    const list = groups.get(key) ?? [];
    list.push(item);
    groups.set(key, list);
  });

  return Array.from(groups.values()).map((occurrences) => {
    const sorted = [...occurrences].sort((a, b) => new Date(a.start_time).getTime() - new Date(b.start_time).getTime());
    return { ...classSeriesBase(sorted), occurrences: sorted } satisfies ClassSeries;
  });
}

function classDateLabel(item: ClassItem) {
  const start = new Date(item.start_time);
  const end = new Date(item.end_time);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return 'Date TBA';
  return `${start.toLocaleDateString()} · ${start.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}-${end.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
}

function startOfWeek(date: Date) {
  const next = new Date(date);
  next.setHours(0, 0, 0, 0);
  const day = next.getDay();
  next.setDate(next.getDate() - day);
  return next;
}

function addCalendarDays(date: Date, days: number) {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

function isSameCalendarDay(a: Date, b: Date) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function weekRangeLabel(weekStart: Date) {
  const weekEnd = addCalendarDays(weekStart, 6);
  const startLabel = weekStart.toLocaleDateString([], { month: 'short', day: 'numeric' });
  const endLabel = weekEnd.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
  return `${startLabel} - ${endLabel}`;
}

function dateInputValue(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function classTimeLabel(item: ClassItem) {
  const start = new Date(item.start_time);
  const end = new Date(item.end_time);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return 'Time TBA';
  return `${start.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}-${end.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
}

function dollars(cents: number | null) {
  if (cents == null) return '-';
  return `$${(cents / 100).toFixed(2)}`;
}

function prettyNote(note: string | null) {
  if (!note) return '-';
  return note.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g, (iso) =>
    new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  );
}

export default function StaffDashboard({ view = 'overview', canManageClasses = false, refreshKey = 0 }: { view?: StaffDashboardView; canManageClasses?: boolean; refreshKey?: number }) {
  const [occupancy, setOccupancy] = useState<OccupancyState | null>(null);
  const [classes, setClasses] = useState<ClassItem[]>([]);
  const [partyBookings, setPartyBookings] = useState<PartyBookingItem[]>([]);
  const [partyDate, setPartyDate] = useState<string | null>(() => currentPartyWeekend());
  const [partyNow, setPartyNow] = useState(() => Date.now());
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [customAdjustment, setCustomAdjustment] = useState('1');
  const [classForm, setClassForm] = useState(emptyClassForm());
  const [editingClassId, setEditingClassId] = useState<string | null>(null);
  const [savingClass, setSavingClass] = useState(false);
  const [repeatMode, setRepeatMode] = useState<ClassRepeatMode>('weekly');
  const [repeatCount, setRepeatCount] = useState('4');
  const [statusNote, setStatusNote] = useState<Record<string, string>>({});
  const [selectedBookingId, setSelectedBookingId] = useState<string | null>(null);
  const [savingAttendanceKey, setSavingAttendanceKey] = useState<string | null>(null);
  const [partyAttendanceNotes, setPartyAttendanceNotes] = useState<Record<string, string>>({});
  const [partyCountDrafts, setPartyCountDrafts] = useState<Record<string, { child: string; adult: string; total: string }>>({});
  const [classWeekStart, setClassWeekStart] = useState(() => startOfWeek(new Date()));
  const [classView, setClassView] = useState<'rosters' | 'sessions'>('rosters');
  const [focusedSessionId, setFocusedSessionId] = useState('');
  useEffect(() => {
    if (view !== 'parties') return;
    const syncSchedule = (event: Event) => {
      const item = (event as CustomEvent<PartySchedule>).detail;
      setPartyBookings(previous => previous.map(party => party.id === item.id ? { ...party, ...item } : party));
    };
    window.addEventListener(PARTY_SCHEDULE_UPDATED_EVENT, syncSchedule);
    window.addEventListener(PARTY_PRIVACY_UPDATED_EVENT, syncSchedule);
    return () => { window.removeEventListener(PARTY_SCHEDULE_UPDATED_EVENT, syncSchedule); window.removeEventListener(PARTY_PRIVACY_UPDATED_EVENT, syncSchedule); };
  }, [view]);
  const rosterSessions = useMemo<RosterSession[]>(() => classes.map(item => ({
    id: item.id, title: item.title, startTime: item.start_time, endTime: item.end_time,
    status: item.status, scheduleLabel: item.schedule_label,
    registrations: item.registrants.map(reg => ({ id: reg.registration_id, personId: reg.person_id, name: reg.person_name, status: reg.registration_status, householdId: reg.household_id, attendanceStatus: reg.attendance_status, paymentChoice: reg.payment_choice })),
  })), [classes]);

  useEffect(() => {
    if (classView === 'sessions' && focusedSessionId && !loading) {
      document.getElementById(`staff-class-session-${focusedSessionId}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [classView, focusedSessionId, loading, classWeekStart]);

  const openRosterSession = (id: string) => {
    if (!canManageClasses) return;
    const session = classes.find(item => item.id === id);
    if (!session) return;
    setClassWeekStart(startOfWeek(new Date(session.start_time)));
    setFocusedSessionId(id);
    setClassView('sessions');
  };

  const visibleParties = useMemo(() => partyDate ? partiesOnDate(partyBookings, partyDate) : partyBookings, [partyBookings, partyDate]);
  const partyGroups = useMemo(() => groupPartyBookings(visibleParties, partyNow), [visibleParties, partyNow]);
  const defaultPartyBooking = partyGroups.cancellationRequests[0] ?? partyGroups.requests[0] ?? partyGroups.confirmed[0]
    ?? partyGroups.completed[0] ?? partyGroups.cancelled[0] ?? null;
  const selectedBooking = visibleParties.find((item) => item.id === selectedBookingId) ?? defaultPartyBooking;

  const scheduledClasses = useMemo(() => classes.filter((item) => item.status !== 'cancelled'), [classes]);
  const cancelledClasses = useMemo(() => classes.filter((item) => item.status === 'cancelled'), [classes]);
  const scheduledClassSeries = useMemo(() => groupClassSeries(scheduledClasses), [scheduledClasses]);
  const cancelledClassSeries = useMemo(() => groupClassSeries(cancelledClasses), [cancelledClasses]);
  const classWeekDays = useMemo(
    () => Array.from({ length: 7 }, (_, index) => addCalendarDays(classWeekStart, index)),
    [classWeekStart]
  );
  const classesThisWeek = useMemo(
    () =>
      scheduledClasses.filter((item) => {
        const startsAt = new Date(item.start_time);
        const weekEnd = addCalendarDays(classWeekStart, 7);
        return startsAt >= classWeekStart && startsAt < weekEnd;
      }),
    [classWeekStart, scheduledClasses]
  );
  const repeatDates = useMemo(
    () => buildRepeatDates(classForm.date, repeatMode, Math.max(Number(repeatCount) || 1, 1)),
    [classForm.date, repeatCount, repeatMode]
  );
  useEffect(() => {
    if (view !== 'parties') return;
    const refreshTime = () => setPartyNow(Date.now());
    refreshTime();
    const timer = window.setInterval(refreshTime, 30000);
    window.addEventListener('focus', refreshTime);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshTime);
    };
  }, [view]);

  useEffect(() => {
    setPartyCountDrafts(() => {
      const next: Record<string, { child: string; adult: string; total: string }> = {};
      partyBookings.forEach((item) => {
        next[item.id] = {
          child: String(item.current_child_count ?? 0),
          adult: String(item.current_adult_count ?? 0),
          total: String((item.current_child_count ?? 0) + (item.current_adult_count ?? 0)),
        };
      });
      return next;
    });
  }, [partyBookings]);

  const [savingPartyStatus, setSavingPartyStatus] = useState<string | null>(null);
  const [partyStatusMessage, setPartyStatusMessage] = useState('');
  const load = useCallback(async (background = false) => {
    if (!background) setLoading(true);
    setMessage(null);

    try {
      const [occupancyRes, classesRes, partyRes] = await Promise.all([
        view === 'overview' || view === 'occupancy' ? fetch('/api/admin/occupancy', { cache: 'no-store' }) : Promise.resolve(Response.json({ ok: true })),
        view === 'classes' ? fetch('/api/admin/classes', { cache: 'no-store' }) : Promise.resolve(Response.json({ ok: true, items: [] })),
        view === 'parties' ? fetch('/api/admin/party-bookings', { cache: 'no-store' }) : Promise.resolve(Response.json({ ok: true, items: [] })),
      ]);

      const [occupancyJson, classesJson, partyJson] = await Promise.all([
        occupancyRes.json(),
        classesRes.json(),
        partyRes.json(),
      ]);

      if (!occupancyRes.ok || !occupancyJson.ok) {
        setMessage(occupancyJson.error ?? 'Failed to load occupancy controls.');
        setLoading(false);
        return;
      }

      if (!classesRes.ok || !classesJson.ok) {
        setMessage(classesJson.error ?? 'Failed to load classes.');
        setLoading(false);
        return;
      }

      if (!partyRes.ok || !partyJson.ok) {
        setMessage(partyJson.error ?? 'Failed to load party bookings.');
        setLoading(false);
        return;
      }

      setOccupancy(occupancyJson as OccupancyState);
      setClasses((classesJson.items ?? []) as ClassItem[]);
      setPartyBookings((partyJson.items ?? []) as PartyBookingItem[]);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to load the dashboard. Please try again.');
    } finally {
      setLoading(false);
    }
  }, [view]);

  useEffect(() => {
    if (view !== 'occupancy' && view !== 'overview') { void load(); return; }
    return startVisiblePolling(() => load(true), 30000);
  }, [load, refreshKey, view]);

  const mutateOccupancy = async (action: 'increment' | 'decrement' | 'reset', amount = 1, notes?: string) => {
    const res = await fetch('/api/admin/occupancy', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, amount, notes }),
    });
    const json = await res.json();

    if (!res.ok || !json.ok) {
      setMessage(json.error ?? 'Could not update occupancy.');
      return;
    }

    setOccupancy(json as OccupancyState);
    setMessage('Occupancy updated.');
  };

  const submitClass = async () => {
    setSavingClass(true);
    setMessage(null);

    const payload = {
      ...classPayloadFromForm(classForm),
      apply_to_series: Boolean(editingClassId),
    };

    const endpoint = editingClassId ? `/api/admin/classes/${editingClassId}` : '/api/admin/classes';
    const method = editingClassId ? 'PATCH' : 'POST';
    const res = await fetch(endpoint, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const json = await res.json();

    if (!res.ok || !json.ok) {
      setMessage(json.error ?? 'Could not save class.');
      setSavingClass(false);
      return;
    }

    setClassForm(emptyClassForm());
    setEditingClassId(null);
    setSavingClass(false);
    setMessage(editingClassId ? 'Class updated.' : 'Class added.');
    await load();
  };

  const createRepeatedClasses = async () => {
    if (editingClassId) return;
    setSavingClass(true);
    setMessage(null);

    const res = await fetch('/api/admin/classes', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ items: repeatDates.map((date) => classPayloadFromForm(classForm, date, 'scheduled')) }),
    });
    const json = await res.json();

    if (!res.ok || !json.ok) {
      setMessage(json.error ?? 'Could not create repeated classes.');
      setSavingClass(false);
      return;
    }

    setClassForm(emptyClassForm());
    setSavingClass(false);
    setMessage(`Created ${json.created_count ?? repeatDates.length} classes.`);
    await load();
  };

  const copyClassToNew = (item: ClassItem) => {
    const next = fromClass(item);
    setEditingClassId(null);
    setClassForm({ ...next, date: addDaysToDate(next.date, 7), status: 'scheduled' });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const updateClassStatus = async (
    item: ClassItem,
    status: 'scheduled' | 'cancelled',
    options?: { applyToSeries?: boolean; occurrenceCount?: number }
  ) => {
    const applyToSeries = Boolean(options?.applyToSeries);
    const scope = applyToSeries && (options?.occurrenceCount ?? 0) > 1
      ? `all ${options?.occurrenceCount} dates for this class`
      : 'this class schedule item';
    if (status === 'cancelled' && !window.confirm(`Cancel ${scope}? Existing registrations will stay in the history.`)) return;

    const form = fromClass(item);
    const res = await fetch(`/api/admin/classes/${item.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ...classPayloadFromForm({ ...form, status }, form.date, status),
        apply_to_series: applyToSeries,
      }),
    });
    const json = await res.json();
    if (!res.ok || !json.ok) {
      setMessage(json.error ?? 'Could not update class status.');
      return;
    }

    setMessage(status === 'cancelled' ? (applyToSeries ? 'Class series cancelled.' : 'Class cancelled.') : 'Class restored.');
    if (editingClassId === item.id) {
      setEditingClassId(null);
      setClassForm(emptyClassForm());
    }
    await load();
  };

  const updateClassAttendance = async (
    classId: string,
    registrationId: string,
    attendanceStatus: 'unknown' | 'attended' | 'cancelled' | 'no_show'
  ) => {
    const key = `${classId}:${registrationId}`;
    setSavingAttendanceKey(key);
    const res = await fetch(`/api/admin/classes/${classId}/attendance`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ registration_id: registrationId, attendance_status: attendanceStatus }),
    });
    const json = await res.json();
    setSavingAttendanceKey(null);
    if (!res.ok || !json.ok) {
      setMessage(json.error ?? 'Could not update class attendance.');
      return;
    }
    setMessage('Class attendance updated.');
    await load();
  };

  const updatePartyAttendance = async (
    bookingId: string,
    action: 'increment_child' | 'decrement_child' | 'increment_adult' | 'decrement_adult' | 'set_counts' | 'finalize' | 'reopen'
  ) => {
    const draft = partyCountDrafts[bookingId];
    const res = await fetch(`/api/admin/party-bookings/${bookingId}/headcount`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        action,
        notes: partyAttendanceNotes[bookingId] ?? '',
        child_count: draft ? Number(draft.child) : undefined,
        adult_count: draft ? Number(draft.adult) : undefined,
        total_count: draft ? Number(draft.total) : undefined,
      }),
    });
    const json = await res.json();
    if (!res.ok || !json.ok) {
      setMessage(json.error ?? 'Could not update party attendance.');
      return;
    }
    setMessage(
      action === 'finalize'
        ? 'Party attendance finalized.'
        : action === 'reopen'
          ? 'Party attendance reopened.'
          : 'Party attendance updated.'
    );
    await load();
  };

  const updatePartyStatus = async (bookingId: string, status: 'confirmed' | 'cancelled') => {
    if (savingPartyStatus) return;
    setSavingPartyStatus(bookingId); setPartyStatusMessage('');
    try {
      const res = await fetch(`/api/admin/party-bookings/${bookingId}/status`, {
        method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ status, notes: statusNote[bookingId] ?? '' }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error ?? 'Could not update booking status.');
      setMessage(`Party booking marked ${status}.`); setPartyStatusMessage(`Party booking marked ${status}.`);
      setStatusNote(prev => ({ ...prev, [bookingId]: '' }));
      await load();
    } catch (cause) {
      const text = cause instanceof Error ? cause.message : 'Unable to update booking. Please try again.';
      setPartyStatusMessage(text); setMessage(text);
    } finally { setSavingPartyStatus(null); }
  };

  const updatePartyDraft = (bookingId: string, next: Partial<{ child: string; adult: string; total: string }>) => {
    setPartyCountDrafts((prev) => {
      const current = prev[bookingId] ?? { child: '0', adult: '0', total: '0' };
      const merged = { ...current, ...next };

      if (next.total != null && next.child == null && next.adult == null) {
        const total = Math.max(Number(merged.total) || 0, 0);
        const child = Math.max(Number(merged.child) || 0, 0);
        merged.adult = String(Math.max(total - child, 0));
        merged.total = String(total);
      } else {
        const child = Math.max(Number(merged.child) || 0, 0);
        const adult = Math.max(Number(merged.adult) || 0, 0);
        merged.total = String(child + adult);
      }

      return { ...prev, [bookingId]: merged };
    });
  };

  if (loading) {
    return <div style={{ marginTop: 24 }}>Loading operator dashboard…</div>;
  }

  const selectedPartyDetails = selectedBooking ? (
    <div id={`party-details-${selectedBooking.id}`} role="region" aria-label="Selected party details" style={{ marginTop: 12, borderRadius: 20, border: '1px solid #eadfff', background: '#fff', padding: 18 }}>
      <h3 style={{ marginTop: 0, color: '#4f3f82' }}>{selectedBooking.household_name}</h3>
      <p style={{ color: '#6d6480', overflowWrap: 'anywhere' }}><strong>Parent email:</strong> {selectedBooking.household_email ? <a href={`mailto:${selectedBooking.household_email}`}>{selectedBooking.household_email}</a> : 'Not provided'}</p>
      <p style={{ color: '#6d6480' }}><strong>When:</strong> {new Date(selectedBooking.start_time).toLocaleString('en-US', { timeZone: PARTY_TIME_ZONE })} → {new Date(selectedBooking.end_time).toLocaleString('en-US', { timeZone: PARTY_TIME_ZONE })} ET</p>
      {selectedBooking.status !== 'cancelled' && Date.parse(selectedBooking.end_time) > partyNow && <PartyScheduleEditor
        key={`${selectedBooking.id}:${selectedBooking.start_time}:${selectedBooking.end_time}`}
        booking={selectedBooking}
        onSaved={() => setMessage('Party date and time saved.')}
      />}
      {selectedBooking.status !== 'cancelled' && Date.parse(selectedBooking.end_time) > partyNow && <PartyPrivacyEditor key={`privacy:${selectedBooking.id}:${selectedBooking.start_time}`} booking={selectedBooking} />}
      <p style={{ color: '#6d6480' }}><strong>Status:</strong> <span style={{ textTransform: 'capitalize' }}>{partyStatusLabel(selectedBooking, partyNow)}</span></p>
      {hasCancellationRequest(selectedBooking) && (
        <p style={{ color: '#8a3f6b', fontWeight: 700 }}>Cancellation requested by family</p>
      )}
      <p style={{ color: '#6d6480' }}><strong>Headcount (requested):</strong> {selectedBooking.headcount_expected ?? '-'}</p>
      <p style={{ color: '#6d6480' }}><strong>Quoted price:</strong> {dollars(selectedBooking.price_quote_cents)}</p>
      {celebrationLines(selectedBooking).map((line) => (
        <p key={`detail-${line}`} style={{ color: '#6d6480' }}><strong>{line.split(':')[0]}:</strong> {line.split(':').slice(1).join(':').trim()}</p>
      ))}
      <p style={{ color: '#6d6480' }}><strong>Notes:</strong> {prettyNote(selectedBooking.notes)}</p>
      <PartyGuestWaivers key={selectedBooking.id} partyId={selectedBooking.id} />
      <div style={{ marginTop: 10, border: '1px solid #eadfff', borderRadius: 12, padding: 10, background: '#fcf9ff' }}>
        <p style={{ margin: '0 0 8px', color: '#5f3da4', fontWeight: 700 }}>Party attendance tracker</p>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontSize: 12, color: '#7a6d97' }}>Children</div>
            <div style={{ fontSize: 24, fontWeight: 800, color: '#4f3f82' }}>{selectedBooking.current_child_count}</div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button style={{ ...buttonStyle, background: '#f3ebff', color: '#5f3da4' }} disabled={Boolean(selectedBooking.attendance_finalized_at)} onClick={() => updatePartyAttendance(selectedBooking.id, 'decrement_child')}>-</button>
              <button style={{ ...buttonStyle, background: '#f3ebff', color: '#5f3da4' }} disabled={Boolean(selectedBooking.attendance_finalized_at)} onClick={() => updatePartyAttendance(selectedBooking.id, 'increment_child')}>+</button>
            </div>
          </div>
          <div>
            <div style={{ fontSize: 12, color: '#7a6d97' }}>Adults</div>
            <div style={{ fontSize: 24, fontWeight: 800, color: '#4f3f82' }}>{selectedBooking.current_adult_count}</div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button style={{ ...buttonStyle, background: '#f3ebff', color: '#5f3da4' }} disabled={Boolean(selectedBooking.attendance_finalized_at)} onClick={() => updatePartyAttendance(selectedBooking.id, 'decrement_adult')}>-</button>
              <button style={{ ...buttonStyle, background: '#f3ebff', color: '#5f3da4' }} disabled={Boolean(selectedBooking.attendance_finalized_at)} onClick={() => updatePartyAttendance(selectedBooking.id, 'increment_adult')}>+</button>
            </div>
          </div>
          <div>
            <div style={{ fontSize: 12, color: '#7a6d97' }}>Current total</div>
            <div style={{ fontSize: 24, fontWeight: 800, color: '#4f3f82' }}>{selectedBooking.current_child_count + selectedBooking.current_adult_count}</div>
          </div>
        </div>
        <div style={{ marginTop: 10, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(90px, 1fr))', gap: 8 }}>
          <label style={{ fontSize: 12, color: '#6d6480' }}>
            Child
            <input
              type="number"
              min={0}
              value={partyCountDrafts[selectedBooking.id]?.child ?? String(selectedBooking.current_child_count)}
              onChange={(e) => updatePartyDraft(selectedBooking.id, { child: e.target.value })}
              disabled={Boolean(selectedBooking.attendance_finalized_at)}
              style={{ ...inputStyle, marginTop: 4 }}
            />
          </label>
          <label style={{ fontSize: 12, color: '#6d6480' }}>
            Adult
            <input
              type="number"
              min={0}
              value={partyCountDrafts[selectedBooking.id]?.adult ?? String(selectedBooking.current_adult_count)}
              onChange={(e) => updatePartyDraft(selectedBooking.id, { adult: e.target.value })}
              disabled={Boolean(selectedBooking.attendance_finalized_at)}
              style={{ ...inputStyle, marginTop: 4 }}
            />
          </label>
          <label style={{ fontSize: 12, color: '#6d6480' }}>
            Total
            <input
              type="number"
              min={0}
              value={partyCountDrafts[selectedBooking.id]?.total ?? String(selectedBooking.current_child_count + selectedBooking.current_adult_count)}
              onChange={(e) => updatePartyDraft(selectedBooking.id, { total: e.target.value })}
              disabled={Boolean(selectedBooking.attendance_finalized_at)}
              style={{ ...inputStyle, marginTop: 4 }}
            />
          </label>
        </div>
        {!selectedBooking.attendance_finalized_at && (
          <button style={{ ...buttonStyle, marginTop: 8, background: '#f3ebff', color: '#5f3da4', width: '100%' }} onClick={() => updatePartyAttendance(selectedBooking.id, 'set_counts')}>
            Update counts
          </button>
        )}
        <textarea rows={2} placeholder="Optional final attendance notes" value={partyAttendanceNotes[selectedBooking.id] ?? selectedBooking.attendance_notes ?? ''} onChange={(e) => setPartyAttendanceNotes((prev) => ({ ...prev, [selectedBooking.id]: e.target.value }))} style={{ ...inputStyle, marginTop: 10 }} />
        {selectedBooking.attendance_finalized_at ? (
          <div style={{ marginTop: 10, padding: 10, borderRadius: 10, background: '#ebf8ef', border: '1px solid #cae9d2' }}>
            <p style={{ margin: '0 0 6px', color: '#2f7a47', fontWeight: 700 }}>Attendance finalized at {new Date(selectedBooking.attendance_finalized_at).toLocaleString()}</p>
            <p style={{ margin: '2px 0' }}>Final children: {selectedBooking.final_child_count ?? 0}</p>
            <p style={{ margin: '2px 0' }}>Final adults: {selectedBooking.final_adult_count ?? 0}</p>
            <p style={{ margin: '2px 0', fontWeight: 700 }}>Final total: {selectedBooking.final_total_count ?? 0}</p>
            <button style={{ ...buttonStyle, marginTop: 8, background: '#fff', color: '#2f7a47', border: '1px solid #8fcea0' }} onClick={() => updatePartyAttendance(selectedBooking.id, 'reopen')}>Reopen attendance (explicit edit)</button>
          </div>
        ) : (
          <button style={{ ...buttonStyle, marginTop: 10, background: '#2f7a47', color: '#fff', width: '100%' }} onClick={() => updatePartyAttendance(selectedBooking.id, 'finalize')}>Finalize attendance</button>
        )}
      </div>
      <p style={{ color: '#6d6480' }}>
        <strong>{selectedBooking.status === 'cancelled' ? 'Cancelled on:' : 'Last status change:'}</strong>{' '}
        {selectedBooking.status_updated_at ? new Date(selectedBooking.status_updated_at).toLocaleString() : '-'}
      </p>
      <p role="status" aria-live="polite">{savingPartyStatus === selectedBooking.id ? 'Updating booking…' : partyStatusMessage}</p>
      <textarea rows={3} placeholder="Optional staff note for this status change" value={statusNote[selectedBooking.id] ?? ''} onChange={(e) => setStatusNote((prev) => ({ ...prev, [selectedBooking.id]: e.target.value }))} style={{ ...inputStyle, marginTop: 12 }} />
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginTop: 12 }}>
        {selectedBooking.status === 'pending' && (
          <button style={{ ...buttonStyle, background: '#2f7a47', color: '#fff', flex: '1 1 180px' }} disabled={Boolean(savingPartyStatus)} onClick={() => void updatePartyStatus(selectedBooking.id, 'confirmed')}>Confirm booking</button>
        )}
        {selectedBooking.status !== 'cancelled' && !isCompletedParty(selectedBooking, partyNow) && (
          <button style={{ ...buttonStyle, background: '#fff0fb', color: '#8a3f6b', flex: '1 1 180px' }} disabled={Boolean(savingPartyStatus)} onClick={() => void updatePartyStatus(selectedBooking.id, 'cancelled')}>Cancel booking</button>
        )}
      </div>
    </div>
  ) : null;

  return (
    <>
      {message && (
        <div style={{ marginTop: 20, padding: '12px 14px', borderRadius: 16, background: '#f4ebff', color: '#5f3da4' }}>
          {message}
        </div>
      )}

      {view === 'overview' && (
        <>
      <section style={{ ...sectionStyle, marginTop: 16 }}>
        <p style={{ margin: 0, color: '#7a63a5', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em' }}>Operator tools</p>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 10 }}>
          <Link href="/staff/checkin" style={ownerToolLinkStyle}>Check-in &amp; payment</Link>
          <a href="#manual-family-registration" style={ownerToolLinkStyle}>Manual family registration</a>
          <Link href="/staff/checkin?view=occupancy" style={ownerToolLinkStyle}>Occupancy management</Link>
        </div>
      </section>

      <div id="manual-family-registration">
        <StaffFamilyRegistration onSaved={() => load()} />
      </div>

        </>
      )}

      {view === 'occupancy' && (
        <>
      <section id="occupancy-management" style={sectionStyle}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
          <div>
            <p style={{ margin: 0, color: '#7a63a5', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em' }}>Occupancy management</p>
            <h2 style={{ margin: '8px 0 4px', color: '#4f3f82' }}>Current crowd level: {occupancy?.label ?? '-'}</h2>
            <p style={{ margin: 0, color: '#6d6480' }}>{occupancy?.description}</p>
          </div>
          <div style={{ minWidth: 220, padding: 18, borderRadius: 20, background: 'rgba(255,255,255,0.9)', border: '1px solid #e2d5f8' }}>
            <div style={{ fontSize: 34, fontWeight: 800, color: '#4f3f82' }}>{occupancy?.occupancy ?? 0}</div>
            <div style={{ color: '#6d6480' }}>Approximate guests in the space now</div>
            <div style={{ marginTop: 12, height: 12, borderRadius: 999, background: '#ebddff', overflow: 'hidden' }}>
              <div style={{ width: `${Math.min((occupancy?.progress ?? 0) * 100, 100)}%`, height: '100%', background: `linear-gradient(90deg, ${occupancy?.accent ?? '#eadcff'}, ${occupancy?.accent_strong ?? '#5f3da4'})` }} />
            </div>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(90px, 1fr))', gap: 12, marginTop: 20 }}>
          {[
            { label: '+2', action: () => mutateOccupancy('increment', 2) },
            { label: '+3', action: () => mutateOccupancy('increment', 3) },
            { label: '-1', action: () => mutateOccupancy('decrement', 1) },
            { label: '-2', action: () => mutateOccupancy('decrement', 2) },
            { label: '-3', action: () => mutateOccupancy('decrement', 3) },
          ].map((item) => (
            <button
              key={item.label}
              onClick={item.action}
              style={{ ...buttonStyle, background: '#f3ebff', color: '#5f3da4', minHeight: 48 }}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center', marginTop: 16 }}>
          <input value={customAdjustment} onChange={(e) => setCustomAdjustment(e.target.value)} inputMode="numeric" style={{ ...inputStyle, maxWidth: 120 }} />
          <button style={{ ...buttonStyle, background: '#e8dcff', color: '#5f3da4' }} onClick={() => mutateOccupancy('increment', Math.max(Number(customAdjustment) || 1, 1), 'Manual increment from dashboard')}>Custom +</button>
          <button style={{ ...buttonStyle, background: '#fff0fb', color: '#8a3f6b' }} onClick={() => mutateOccupancy('decrement', Math.max(Number(customAdjustment) || 1, 1), 'Manual decrement from dashboard')}>Custom -</button>
          <button style={{ ...buttonStyle, background: '#5f3da4', color: '#fff' }} onClick={() => mutateOccupancy('reset', 1, 'Daily reset from staff dashboard')}>Reset Today</button>
        </div>
      </section>
        </>
      )}

      {view === 'classes' && <>
        {canManageClasses && <ClassViewSwitcher value={classView} onChange={setClassView} />}
        {!canManageClasses && <ClassCheckIn sessions={rosterSessions} onRefresh={load} allowManualRegistration canCollectPayment />}
        {canManageClasses && classView === 'rosters' && <ClassPreRegistrationRosters sessions={rosterSessions} onSessionSelect={canManageClasses ? openRosterSession : undefined} onRefresh={load} showFamilyLinks />}
      </>}

      {view === 'classes' && canManageClasses && classView === 'sessions' && (
      <section id="class-management" style={sectionStyle}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
          <div>
            <p style={{ margin: 0, color: '#7a63a5', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em' }}>Class schedule management</p>
            <h2 style={{ margin: '8px 0 4px', color: '#4f3f82' }}>{editingClassId ? 'Edit class schedule' : 'Add a new class'}</h2>
            <p style={{ margin: 0, color: '#6d6480' }}>Create, update, or remove classes while keeping customer-facing capacity counts in sync.</p>
          </div>
          {editingClassId && (
            <button style={{ ...buttonStyle, background: '#f3ebff', color: '#5f3da4' }} onClick={() => {
              setEditingClassId(null);
              setClassForm(emptyClassForm());
            }}>Cancel edit</button>
          )}
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 14, marginTop: 18 }}>
          <div style={classFormPanelStyle}>
            <p style={{ margin: '0 0 12px', color: '#5f3da4', fontWeight: 900 }}>Class details</p>
            <div style={{ display: 'grid', gap: 12 }}>
              <label style={labelStyle}>
                Class name
                <input placeholder="Music & Movement" value={classForm.title} onChange={(e) => setClassForm((prev) => ({ ...prev, title: e.target.value }))} style={inputStyle} />
              </label>
              <label style={labelStyle}>
                Instructor
                <input placeholder="Instructor name" value={classForm.instructor_name} onChange={(e) => setClassForm((prev) => ({ ...prev, instructor_name: e.target.value }))} style={inputStyle} />
              </label>
              <label style={labelStyle}>
                Subject / category optional
                <input placeholder="Music, art, movement..." value={classForm.category} onChange={(e) => setClassForm((prev) => ({ ...prev, category: e.target.value }))} style={inputStyle} />
              </label>
              <label style={labelStyle}>
                Class description
                <textarea rows={5} placeholder="Short parent-facing description" value={classForm.description} onChange={(e) => setClassForm((prev) => ({ ...prev, description: e.target.value }))} style={inputStyle} />
              </label>
            </div>
          </div>

          <div style={classFormPanelStyle}>
            <p style={{ margin: '0 0 12px', color: '#5f3da4', fontWeight: 900 }}>Schedule</p>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 12 }}>
              <label style={labelStyle}>
                Date
                <input type="date" value={classForm.date} onChange={(e) => setClassForm((prev) => ({ ...prev, date: e.target.value }))} style={inputStyle} />
              </label>
              <label style={labelStyle}>
                Start
                <input
                  type="time"
                  value={classForm.start_time}
                  onChange={(e) => {
                    const startValue = e.target.value;
                    const [h, m] = startValue.split(':').map(Number);
                    if (Number.isNaN(h) || Number.isNaN(m)) {
                      setClassForm((prev) => ({ ...prev, start_time: startValue }));
                      return;
                    }
                    const nextEndHour = (h + 1) % 24;
                    const nextEnd = `${String(nextEndHour).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
                    setClassForm((prev) => ({ ...prev, start_time: startValue, end_time: nextEnd }));
                  }}
                  style={inputStyle}
                />
              </label>
              <label style={labelStyle}>
                End
                <input type="time" value={classForm.end_time} onChange={(e) => setClassForm((prev) => ({ ...prev, end_time: e.target.value }))} style={inputStyle} />
              </label>
            </div>
            <p style={{ margin: '10px 0 0', color: '#7a6d97', fontSize: 13, fontWeight: 700 }}>
              Class length is calculated from start and end time.
            </p>
            <label style={{ ...labelStyle, marginTop: 12 }}>
              Public date note
              <input placeholder="Date announced soon or Starts Nov 12" value={classForm.schedule_note} onChange={(e) => setClassForm((prev) => ({ ...prev, schedule_note: e.target.value }))} style={inputStyle} />
            </label>
            <label style={{ ...labelStyle, marginTop: 12 }}>
              Regular schedule
              <input placeholder="Mondays at 10:30 AM" value={classForm.schedule_label} onChange={(e) => setClassForm((prev) => ({ ...prev, schedule_label: e.target.value }))} style={inputStyle} />
            </label>
          </div>

          <div style={classFormPanelStyle}>
            <p style={{ margin: '0 0 12px', color: '#5f3da4', fontWeight: 900 }}>Registration</p>
            <div style={{ display: 'grid', gap: 12 }}>
              <label style={labelStyle}>
                Age group
                <input placeholder="2-4 years" value={classForm.age_range} onChange={(e) => setClassForm((prev) => ({ ...prev, age_range: e.target.value }))} style={inputStyle} />
              </label>
              <label style={labelStyle}>
                Caregiver participation
                <input placeholder="Caregiver required, drop-off, optional..." value={classForm.caregiver_participation} onChange={(e) => setClassForm((prev) => ({ ...prev, caregiver_participation: e.target.value }))} style={inputStyle} />
              </label>
              <label style={labelStyle}>
                Max # of kids
                <input type="number" min={0} placeholder="12" value={classForm.capacity} onChange={(e) => setClassForm((prev) => ({ ...prev, capacity: e.target.value }))} style={inputStyle} />
              </label>
              <label style={labelStyle}>
                Price
                <div style={{ position: 'relative' }}>
                  <span style={{ position: 'absolute', left: 12, top: 11, color: '#6d6480', fontWeight: 700 }}>$</span>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    placeholder="0.00"
                    value={classForm.price_dollars}
                    onChange={(e) => setClassForm((prev) => ({ ...prev, price_dollars: e.target.value }))}
                    style={{ ...inputStyle, paddingLeft: 28 }}
                  />
                </div>
              </label>
              {editingClassId && (
                <label style={labelStyle}>
                  Status
                  <select value={classForm.status} onChange={(e) => setClassForm((prev) => ({ ...prev, status: e.target.value }))} style={inputStyle}>
                    <option value="scheduled">Scheduled</option>
                    <option value="cancelled">Cancelled</option>
                  </select>
                </label>
              )}
            </div>
          </div>
        </div>
        {!editingClassId && (
          <div style={{ marginTop: 12, border: '1px solid #eadfff', borderRadius: 14, padding: 12, background: '#fcf9ff' }}>
            <p style={{ margin: '0 0 10px', color: '#5f3da4', fontWeight: 800 }}>Repeat schedule</p>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
              <select value={repeatMode} onChange={(e) => setRepeatMode(e.target.value as ClassRepeatMode)} style={inputStyle}>
                <option value="weekly">Weekly</option>
                <option value="daily">Daily</option>
                <option value="weekdays">Weekdays only</option>
              </select>
              <input type="number" min={1} max={120} value={repeatCount} onChange={(e) => setRepeatCount(e.target.value)} style={inputStyle} />
            </div>
            <p style={{ margin: '10px 0 0', color: '#6d6480', fontSize: 13 }}>
              Preview: {repeatDates.slice(0, 8).map((date) => new Date(`${date}T00:00:00`).toLocaleDateString()).join(', ')}
              {repeatDates.length > 8 ? `, +${repeatDates.length - 8} more` : ''}
            </p>
          </div>
        )}
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 14 }}>
          <button style={{ ...buttonStyle, background: '#5f3da4', color: '#fff' }} disabled={savingClass} onClick={submitClass}>
            {savingClass ? 'Saving...' : editingClassId ? 'Save Changes' : 'Create Class'}
          </button>
          {!editingClassId && (
            <button style={{ ...buttonStyle, background: '#e8dcff', color: '#5f3da4' }} disabled={savingClass || repeatDates.length <= 1} onClick={createRepeatedClasses}>
              {savingClass ? 'Saving...' : `Create ${repeatDates.length} Classes`}
            </button>
          )}
        </div>

        <div style={{ marginTop: 22, display: 'grid', gap: 14 }}>
          <StaffRecordGroup
            title="Active classes"
            count={scheduledClassSeries.length}
            empty="No active classes yet."
            defaultOpen
            tone="active"
          >
            {scheduledClassSeries.map((series) => (
              <div key={series.id} style={{ border: '1px solid #eadfff', borderRadius: 18, padding: 16, background: '#fff' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                  <div>
                    <h3 style={{ margin: 0, color: '#4f3f82' }}>{series.title}</h3>
                    <p style={{ margin: '6px 0', color: '#6d6480' }}>
                      {series.occurrences.map((item) => new Date(item.start_time).toLocaleDateString()).join(', ')}
                    </p>
                    {(series.instructor_name || series.category) && (
                      <p style={{ margin: '6px 0', color: '#6d6480' }}>Instructor: {series.instructor_name ?? '-'} · Category: {series.category ?? '-'}</p>
                    )}
                    {(series.age_range || series.caregiver_participation) && (
                      <p style={{ margin: '6px 0', color: '#6d6480' }}>Age group: {series.age_range ?? '-'} · Caregiver: {series.caregiver_participation ?? '-'}</p>
                    )}
                    <p style={{ margin: '6px 0', color: '#6d6480' }}>
                      {series.schedule_label ? `${series.schedule_label} · ` : ''}{series.duration_minutes ?? 0} min · {dollars(series.price_cents)}
                    </p>
                  </div>
                  <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start', flexWrap: 'wrap' }}>
                    <button style={{ ...buttonStyle, background: '#f3ebff', color: '#5f3da4' }} onClick={() => {
                      setEditingClassId(series.id);
                      setClassForm(fromClass(series));
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }}>Edit info</button>
                    <button style={{ ...buttonStyle, background: '#f3ebff', color: '#5f3da4' }} onClick={() => copyClassToNew(series)}>Duplicate</button>
                    <button
                      style={{ ...buttonStyle, background: '#fff0fb', color: '#8a3f6b' }}
                      onClick={() => updateClassStatus(series, 'cancelled', { applyToSeries: true, occurrenceCount: series.occurrences.length })}
                    >
                      Cancel class
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </StaffRecordGroup>

          <div style={{ border: '1px solid #eadfff', borderRadius: 18, background: '#fff', padding: 14 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
              <button style={{ ...buttonStyle, background: '#f3ebff', color: '#5f3da4' }} onClick={() => setClassWeekStart((prev) => addCalendarDays(prev, -7))}>
                Previous week
              </button>
              <div style={{ textAlign: 'center' }}>
                <h3 style={{ margin: 0, color: '#4f3f82' }}>{weekRangeLabel(classWeekStart)}</h3>
                <p style={{ margin: '4px 0 0', color: '#7a6d97', fontSize: 13 }}>{classesThisWeek.length} scheduled class{classesThisWeek.length === 1 ? '' : 'es'}</p>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <input
                  type="date"
                  value={dateInputValue(classWeekStart)}
                  onChange={(e) => {
                    const selected = new Date(`${e.target.value}T00:00:00`);
                    if (!Number.isNaN(selected.getTime())) setClassWeekStart(startOfWeek(selected));
                  }}
                  style={{ ...inputStyle, width: 165 }}
                />
                <button style={{ ...buttonStyle, background: '#fff', color: '#5f3da4', border: '1px solid #eadfff' }} onClick={() => setClassWeekStart(startOfWeek(new Date()))}>
                  This week
                </button>
                <button style={{ ...buttonStyle, background: '#f3ebff', color: '#5f3da4' }} onClick={() => setClassWeekStart((prev) => addCalendarDays(prev, 7))}>
                  Next week
                </button>
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(120px, 1fr))', gap: 8, overflowX: 'auto', marginTop: 14, paddingBottom: 4 }}>
              {classWeekDays.map((day) => {
                const dayClasses = classesThisWeek.filter((item) => isSameCalendarDay(new Date(item.start_time), day));
                return (
                  <div key={day.toISOString()} style={{ minWidth: 120, border: '1px solid #efe3ff', borderRadius: 14, background: '#fcf9ff', padding: 10 }}>
                    <div style={{ color: '#5f3da4', fontWeight: 900, fontSize: 13 }}>{day.toLocaleDateString([], { weekday: 'short' })}</div>
                    <div style={{ color: '#4f3f82', fontWeight: 800, marginTop: 2 }}>{day.toLocaleDateString([], { month: 'short', day: 'numeric' })}</div>
                    <div style={{ display: 'grid', gap: 6, marginTop: 10 }}>
                      {dayClasses.length === 0 ? (
                        <span style={{ color: '#9a8eb0', fontSize: 12 }}>No classes</span>
                      ) : (
                        dayClasses.map((item) => (
                          <button
                            key={item.id}
                            onClick={() => {
                              setEditingClassId(item.id);
                              setClassForm(fromClass(item));
                              window.scrollTo({ top: 0, behavior: 'smooth' });
                            }}
                            style={{ textAlign: 'left', border: '1px solid #dfd1ef', borderRadius: 10, background: '#fff', padding: 8, color: '#4f3f82', cursor: 'pointer' }}
                          >
                            <strong style={{ display: 'block', fontSize: 12 }}>{classTimeLabel(item)}</strong>
                            <span style={{ display: 'block', fontSize: 12 }}>{item.title}</span>
                            <span style={{ display: 'block', fontSize: 11, color: '#7a6d97' }}>{item.booked_count}/{item.capacity ?? '∞'} booked</span>
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <StaffRecordGroup
            title="This week's classes"
            count={classesThisWeek.length}
            empty="No scheduled classes this week."
            defaultOpen
            tone="active"
          >
            {classesThisWeek.map((item) => (
              <div id={`staff-class-session-${item.id}`} key={item.id} style={{ border: '1px solid #eadfff', borderRadius: 18, padding: 16, background: '#fff', scrollMarginTop: 100 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                  <div>
                    <h3 style={{ margin: 0, color: '#4f3f82' }}>{item.title}</h3>
                    <p style={{ margin: '6px 0', color: '#6d6480' }}>{classDateLabel(item)} · {item.duration_minutes ?? 0} min</p>
                    {(item.instructor_name || item.category) && <p style={{ margin: '6px 0', color: '#6d6480' }}>Instructor: {item.instructor_name ?? '-'} · Category: {item.category ?? '-'}</p>}
                    {(item.age_range || item.caregiver_participation) && <p style={{ margin: '6px 0', color: '#6d6480' }}>Age group: {item.age_range ?? '-'} · Caregiver: {item.caregiver_participation ?? '-'}</p>}
                    <p style={{ margin: '6px 0', color: '#6d6480' }}>Capacity: {item.capacity == null ? 'Unlimited' : `${item.booked_count}/${item.capacity} booked`} · Seats left: {item.seats_left ?? 'Unlimited'} · Price: {dollars(item.price_cents)}</p>
                    {item.description && <p style={{ margin: '6px 0', color: '#6d6480' }}>{item.description}</p>}
                  </div>
                  <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start', flexWrap: 'wrap' }}>
                    <button style={{ ...buttonStyle, background: '#f3ebff', color: '#5f3da4' }} onClick={() => {
                      setEditingClassId(item.id);
                      setClassForm(fromClass(item));
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }}>Edit</button>
                    <button style={{ ...buttonStyle, background: '#f3ebff', color: '#5f3da4' }} onClick={() => copyClassToNew(item)}>Duplicate</button>
                    <button style={{ ...buttonStyle, background: '#fff0fb', color: '#8a3f6b' }} onClick={() => updateClassStatus(item, 'cancelled')}>Cancel</button>
                  </div>
                </div>

                <div style={{ marginTop: 12, borderTop: '1px dashed #dfd1ef', paddingTop: 10 }}>
                  <p style={{ margin: '0 0 8px', color: '#5f3da4', fontWeight: 700 }}>Confirmed</p>
                  {!item.registrants.some(reg => classRosterPaymentLabel({ status: reg.registration_status, paymentChoice: reg.payment_choice })) ? (
                    <p style={{ margin: 0, color: '#7a6d97' }}>No confirmed attendees yet.</p>
                  ) : (
                    <div style={{ display: 'grid', gap: 8 }}>
                      {item.registrants.filter(reg => classRosterPaymentLabel({ status: reg.registration_status, paymentChoice: reg.payment_choice })).map((reg) => {
                        const key = `${item.id}:${reg.registration_id}`;
                        return (
                          <div key={reg.registration_id} style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr)', gap: 8, alignItems: 'center' }}>
                            <div>
                              <div style={{ fontWeight: 600, color: '#4f3f82' }}>{reg.person_name}</div>
                              <div style={{ color: '#7a6d97', fontSize: 12 }}>{classRosterPaymentLabel({ status: reg.registration_status, paymentChoice: reg.payment_choice }) === 'Pay at counter' ? <ClassCounterPayment classId={item.id} registrationId={reg.registration_id} onPaid={load} /> : 'Paid'}</div>
                            </div>
                            <select
                              value={reg.attendance_status}
                              disabled={savingAttendanceKey === key || reg.registration_status === 'preregistered'}
                              onChange={(e) => updateClassAttendance(item.id, reg.registration_id, e.target.value as 'unknown' | 'attended' | 'cancelled' | 'no_show')}
                              style={{ ...inputStyle, width: '100%' }}
                            >
                              <option value="unknown">Unknown / not marked</option>
                              <option value="attended">Attended</option>
                              <option value="cancelled">Cancelled</option>
                              <option value="no_show">Not attended / no-show</option>
                            </select>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </StaffRecordGroup>

          <StaffRecordGroup
            title="Cancelled classes"
            count={cancelledClassSeries.length}
            empty="No cancelled classes."
            defaultOpen={false}
            tone="archive"
          >
            {cancelledClassSeries.map((series) => (
              <div key={series.id} style={{ border: '1px solid #eadfff', borderRadius: 18, padding: 12, background: '#fff' }}>
                <h3 style={{ margin: 0, color: '#4f3f82' }}>{series.title}</h3>
                <p style={{ margin: '6px 0', color: '#6d6480' }}>{series.occurrences.length} cancelled date{series.occurrences.length === 1 ? '' : 's'}</p>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {series.occurrences.map((item) => (
                    <button key={item.id} style={{ ...buttonStyle, background: '#e8f6ee', color: '#2f7a47', padding: '10px 12px' }} onClick={() => updateClassStatus(item, 'scheduled')}>
                      Restore {new Date(item.start_time).toLocaleDateString()}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </StaffRecordGroup>
        </div>
      </section>
      )}

      {view === 'parties' && (
      <section id="party-management" style={sectionStyle}>
        <p style={{ margin: 0, color: '#7a63a5', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em' }}>Party booking management</p>
        <h2 style={{ margin: '8px 0 4px', color: '#4f3f82' }}>Birthday party calendar</h2>
        <p style={{ margin: 0, color: '#6d6480' }}>Parties move to Completed parties after their scheduled end time. Booking details and attendance stay available.</p>
        <PartyBookingCalendar items={partyBookings} date={partyDate} onDateChange={date => { setPartyDate(date); setSelectedBookingId(null); }} onPartySelect={(id, date) => { setPartyDate(date); setSelectedBookingId(id); }} />
        {!loading && visibleParties.length === 0 && <p role="status">No parties on this date. Choose another date or view All bookings.</p>}
        {partyGroups.cancellationRequests.length > 0 && <p role="status" style={{ padding: 14, borderRadius: 12, background: '#fff0fb', color: '#8a3f6b', fontWeight: 700 }}>
          {partyGroups.cancellationRequests.length} cancellation request{partyGroups.cancellationRequests.length === 1 ? '' : 's'} awaiting review. These times remain booked on the public calendar until you cancel the booking.
        </p>}

        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 16, marginTop: 18 }}>
          <div style={{ display: 'grid', gap: 14 }}>
            {[
              { title: 'Cancellation requests', items: partyGroups.cancellationRequests, empty: 'No cancellation requests.', defaultOpen: true, tone: 'attention' as const },
              { title: 'Party requests', items: partyGroups.requests, empty: 'No new party requests.', defaultOpen: true, tone: 'active' as const },
              { title: 'Confirmed parties', items: partyGroups.confirmed, empty: 'No confirmed parties yet.', defaultOpen: true, tone: 'active' as const },
              { title: 'Completed parties', items: partyGroups.completed, empty: 'No completed parties yet.', defaultOpen: false, tone: 'archive' as const },
              { title: 'Cancelled parties', items: partyGroups.cancelled, empty: 'No cancelled parties.', defaultOpen: false, tone: 'archive' as const },
            ].map((group) => (
              <StaffRecordGroup
                key={group.title}
                title={group.title}
                count={group.items.length}
                empty={group.empty}
                defaultOpen={partyDate !== null || group.defaultOpen}
                tone={group.tone}
              >
            {group.items.map((item) => (
              <div key={item.id}>
              <button
                type="button"
                aria-expanded={selectedBooking?.id === item.id}
                aria-controls={`party-details-${item.id}`}
                onClick={() => setSelectedBookingId(item.id)}
                style={{
                  textAlign: 'left',
                  borderRadius: 18,
                  padding: group.tone === 'archive' ? 12 : 16,
                  width: '100%',
                  border: selectedBooking?.id === item.id ? '2px solid #8a63d2' : '1px solid #eadfff',
                  background: '#fff',
                  cursor: 'pointer',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <strong style={{ color: '#4f3f82' }}>{item.household_name}</strong>
                    {item.is_private && <span style={{ padding: '3px 9px', border: '1px solid #d9c8f7', borderRadius: 999, background: '#f3ebff', color: '#5f3da4', fontSize: 12, lineHeight: 1.4, fontWeight: 800 }}>Private</span>}
                  </span>
                  <span style={{ color: item.status === 'confirmed' ? '#2f7a47' : item.status === 'cancelled' ? '#8a3f6b' : '#87631d', fontWeight: 700, textTransform: 'capitalize' }}>{partyStatusLabel(item, partyNow)}</span>
                </div>
                {hasCancellationRequest(item) && <div style={{ marginTop: 6, color: '#8a3f6b', fontWeight: 700 }}>Cancellation requested</div>}
                <div style={{ marginTop: 6, color: '#6d6480' }}>{new Date(item.start_time).toLocaleString('en-US', { timeZone: PARTY_TIME_ZONE })} → {new Date(item.end_time).toLocaleString('en-US', { timeZone: PARTY_TIME_ZONE })} ET</div>
                <div style={{ marginTop: 6, color: '#6d6480' }}>Guests: {item.headcount_expected ?? '-'} · Quote: {dollars(item.price_quote_cents)}</div>
                {celebrationLines(item).map((line) => (
                  <div key={`${item.id}-${line}`} style={{ marginTop: 6, color: '#6d6480' }}>{line}</div>
                ))}
              </button>
              {selectedBooking?.id === item.id && selectedPartyDetails}
              </div>
            ))}
              </StaffRecordGroup>
            ))}
          </div>


        </div>
      </section>
      )}
    </>
  );
}
