'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import AvailabilityCalendar, { type CalendarSlot } from '@/components/calendar/AvailabilityCalendar';
import ActionToast from '@/components/ui/ActionToast';
import {
  getDefaultPartyBookingSlot,
  getPartyDateKey,
  getPartyBookingSlotOptionsForDate,
  getPartyBookingStartDate,
  getPartySlotFromStart,
  isPartyBookingDate,
  isPartyRangeAvailable,
  PARTY_BOOKING_START_DATE,
  PARTY_BOOKING_START_LABEL,
  PARTY_BOOKING_SLOTS,
  PARTY_TIME_ZONE,
  toPartyDateTimeIso,
  type PartyBookingSlot,
} from '@/lib/party-config';
import { PARTY_FINAL_DETAILS, PARTY_TIME_POLICY, PARTY_WHAT_WE_PROVIDE } from '@/lib/party-info';
import { createBrowserSupabaseClient } from '@/lib/supabase/browser';
import { startReturnRefresh } from '@/lib/return-refresh';

type PartyBooking = {
  id: string;
  start_time: string;
  end_time: string;
  headcount_expected: number | null;
  price_quote_cents: number | null;
  deposit_paid_cents?: number;
  balance_paid_cents?: number;
  square_invoice_url?: string | null;
  notes: string | null;
  status: 'pending' | 'confirmed' | 'cancelled' | 'early_access_hold';
  status_updated_at: string | null;
  created_at: string;
  final_child_count: number | null;
  final_adult_count: number | null;
  final_total_count: number | null;
  attendance_finalized_at: string | null;
  birthday_child_name: string | null;
  birthday_age: number | null;
  occasion_details: string | null;
};

type PartyForm = {
  party_date: string;
  slot: PartyBookingSlot;
  headcount_expected: string;
  notes: string;
  birthday_child_name: string;
  birthday_age: string;
  occasion_details: string;
};

const PARTY_SLOT_LOOKAHEAD_DAYS = 370;
const PARTY_BRING_GROUPS = [
  {
    title: 'Food & beverage',
    detail: 'Please be allergy mindful. Ready-to-serve food only; no onsite cooking or heating, no Sterno, and no open flame.',
  },
  {
    title: 'Cake or cookies',
    detail: 'Please be allergy mindful.',
  },
  {
    title: 'Decorations',
    detail: 'No confetti, glitter, silly string, nails, staples, or anything that may damage walls. Banners and balloon decor are welcome, and we provide wall-safe adhesive.',
  },
];

function getDefaultPartyDate() {
  const tomorrow = new Date();
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  const d = tomorrow.getTime() > getPartyBookingStartDate().getTime() ? tomorrow : getPartyBookingStartDate();
  for (let i = 0; i < 14; i += 1) {
    const day = d.getUTCDay();
    if (day === 5 || day === 6 || day === 0) return d.toISOString().slice(0, 10);
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return new Date().toISOString().slice(0, 10);
}

function getPartyBlackoutSlots(): CalendarSlot[] {
  const start = getPartyBookingStartDate();
  const monthStart = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1));
  const slots: CalendarSlot[] = [];

  for (let d = new Date(monthStart); d.getTime() < start.getTime(); d.setUTCDate(d.getUTCDate() + 1)) {
    const day = d.getUTCDay();
    if (day !== 5 && day !== 6 && day !== 0) continue;
    const dayStr = d.toISOString().slice(0, 10);
    slots.push({
      id: `blackout-${dayStr}`,
      start: toPartyDateTimeIso(dayStr, 10),
      end: toPartyDateTimeIso(dayStr, 18),
      label: 'Unavailable before opening',
      status: 'full',
    });
  }

  return slots;
}

function prettyNote(note: string | null) {
  if (!note) return '-';
  return note.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g, (iso) =>
    new Date(iso).toLocaleTimeString([], { timeZone: PARTY_TIME_ZONE, hour: '2-digit', minute: '2-digit' })
  );
}

function getDefaultPartyForm(): PartyForm {
  const partyDate = getDefaultPartyDate();
  return {
    party_date: partyDate,
    slot: getDefaultPartyBookingSlot(partyDate),
    headcount_expected: '',
    notes: '',
    birthday_child_name: '',
    birthday_age: '',
    occasion_details: '',
  };
}

function formatPartySummary(startIso: string, endIso: string) {
  const start = new Date(startIso);
  const end = new Date(endIso);
  return `${start.toLocaleDateString('en-US', { timeZone: PARTY_TIME_ZONE, month: 'long', day: 'numeric', year: 'numeric' })}, ${start.toLocaleTimeString('en-US', { timeZone: PARTY_TIME_ZONE, hour: 'numeric', minute: '2-digit' }).toLowerCase()}-${end.toLocaleTimeString('en-US', { timeZone: PARTY_TIME_ZONE, hour: 'numeric', minute: '2-digit' }).toLowerCase()}`;
}

export default function PartyPage() {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [items, setItems] = useState<PartyBooking[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ message: string; tone?: 'success' | 'warning' | 'error' } | null>(null);
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const [bookedSlots, setBookedSlots] = useState<{ id: string; start_time: string; end_time: string }[]>([]);
  const [calendarReady, setCalendarReady] = useState(false);
  const [requestingCancelId, setRequestingCancelId] = useState<string | null>(null);
  const finalizingPaymentRef = useRef(false);
  const loadRevision = useRef(0);
  const calendarRevision = useRef(0);
  const [checkout, setCheckout] = useState<{ id: string; status: string; payment_url: string | null; start_time: string; end_time: string } | null>(null);
  const [rescheduleBookingId, setRescheduleBookingId] = useState<string | null>(null);
  const [rescheduleDate, setRescheduleDate] = useState(getDefaultPartyDate());
  const [rescheduleSlot, setRescheduleSlot] = useState<PartyBookingSlot>(() => getDefaultPartyBookingSlot(getDefaultPartyDate()));
  const [guardianFirstName, setGuardianFirstName] = useState('');
  const [guardianLastName, setGuardianLastName] = useState('');

  const [form, setForm] = useState<PartyForm>(() => getDefaultPartyForm());

  const selectedSlotOption = PARTY_BOOKING_SLOTS.find((slot) => slot.value === form.slot) ?? PARTY_BOOKING_SLOTS[1];
  const partySlotOptions = getPartyBookingSlotOptionsForDate(form.party_date);
  const rescheduleSlotOptions = getPartyBookingSlotOptionsForDate(rescheduleDate);
  const startIso = useMemo(() => toPartyDateTimeIso(form.party_date, selectedSlotOption.startHour), [form.party_date, selectedSlotOption.startHour]);
  const endIso = useMemo(() => toPartyDateTimeIso(form.party_date, selectedSlotOption.endHour), [form.party_date, selectedSlotOption.endHour]);

  const refreshCalendar = useCallback(async () => {
    const revision = ++calendarRevision.current;
    try {
      const response = await fetch('/api/party-bookings/calendar', { cache: 'no-store' });
      const result = await response.json();
      if (revision !== calendarRevision.current) return;
      if (!response.ok || !result.ok) throw new Error('Calendar unavailable');
      setBookedSlots(result.items ?? []);
      setCalendarReady(true);
      setLoadError(null);
    } catch {
      if (revision !== calendarRevision.current) return;
      setCalendarReady(false);
      setLoadError('Could not refresh the party calendar. Please reload before choosing a time.');
    }
  }, []);

  const load = useCallback(async () => {
    const revision = ++loadRevision.current;
    setLoading(true);
    setCalendarReady(false);
    const requestKey = Date.now();
    const supabase = createBrowserSupabaseClient();
    try {
      const authPromise = supabase.auth.getUser();
      // A public calendar read can start before account-specific requests finish.
      const calendarPromise = refreshCalendar();
      const profilePromise = authPromise.then(async ({ data }) => {
        if (!data.user?.id) return null;
        return fetch(`/api/family/profile?ts=${requestKey}`, { cache: 'no-store' })
          .then((res) => res.json()).catch(() => null);
      }).catch(() => null);
      const [bookingsRes, authRes] = await Promise.all([
        fetch(`/api/party-bookings?ts=${requestKey}`, { cache: 'no-store' }),
        authPromise,
        calendarPromise,
      ]);
      const bookingsJson = await bookingsRes.json();
      if (revision !== loadRevision.current) return;
      setIsAuthenticated(Boolean(authRes.data.user?.id));
      if (!bookingsRes.ok || !bookingsJson.ok) {
        if (bookingsRes.status === 401) setItems([]);
        else throw new Error(bookingsJson.error ?? 'Could not load party bookings.');
      } else {
        setItems((bookingsJson.items ?? []) as PartyBooking[]);
        setCheckout(bookingsJson.checkout ?? null);
      }
      // Prefilling names must not hold up the calendar or booking form.
      void profilePromise.then((profileJson) => {
        if (revision !== loadRevision.current) return;
        if (profileJson?.ok && profileJson.guardian) {
          setGuardianFirstName((prev) => prev || profileJson.guardian.first_name || '');
          setGuardianLastName((prev) => prev || profileJson.guardian.last_name || '');
        }
      });
    } catch {
      if (revision === loadRevision.current) {
        setCalendarReady(false);
        setLoadError('Could not load party bookings. Please reload and try again.');
      }
    } finally {
      if (revision === loadRevision.current) setLoading(false);
    }
  }, [refreshCalendar]);

  useEffect(() => {
    const activeLoads = loadRevision;
    const activeCalendars = calendarRevision;
    void load();
    // Returning from the dashboard must pick up cancellations and schedule edits.
    const stop = startReturnRefresh(refreshCalendar);
    return () => { stop(); ++activeLoads.current; ++activeCalendars.current; };
  }, [load, refreshCalendar]);

  const checkDeposit = useCallback(async (id: string, cancel = false) => {
    if (finalizingPaymentRef.current) return;
    finalizingPaymentRef.current = true;
    setSubmitting(true);
    try {
      const response = await fetch('/api/party-bookings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode: cancel ? 'cancel_checkout' : 'finalize', checkout_id: id }) });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || 'Unable to verify your party payment.');
      setCheckout(data.checkout);
      if (data.checkout?.status === 'completed') {
        setConfirmation(formatPartySummary(data.checkout.start_time, data.checkout.end_time));
        setMessage('Your $150 deposit is paid and your party is confirmed.');
        window.history.replaceState({}, '', '/landing/party');
      } else setMessage(data.checkout?.status === 'cancelled' ? 'Unpaid checkout closed. You can choose a party date again.' : 'Your deposit is not confirmed yet. Continue payment or check again.');
      await load();
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Please refresh to check your deposit.'); }
    finally { setSubmitting(false); finalizingPaymentRef.current = false; }
  }, [load]);
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('party_checkout_id');
    if (id) void checkDeposit(id);
  }, [checkDeposit]);

  const submit = async () => {
    if (!calendarReady) {
      setMessage('Please wait for the party calendar to load before booking.');
      return;
    }
    if (!isAuthenticated) {
      sessionStorage.setItem('post_login_redirect', '/landing/party');
      window.location.assign(`/login?mode=new&next=${encodeURIComponent('/landing/party')}`);
      return;
    }
    setSubmitting(true);
    setMessage(null);

    const guardianFirst = guardianFirstName.trim();
    const guardianLast = guardianLastName.trim();
    if (!guardianFirst || !guardianLast) {
      setMessage('Please enter the parent/guardian first and last name.');
      setSubmitting(false);
      return;
    }

    if (!isPartyBookingDate(form.party_date) || !partySlotOptions.some((slot) => slot.value === form.slot)) {
      setMessage(`Please choose an available Friday afternoon, Saturday, or Sunday on or after ${PARTY_BOOKING_START_LABEL}.`);
      setSubmitting(false);
      return;
    }
    const birthdayAgeValue = form.birthday_age.trim();
    if (birthdayAgeValue) {
      const parsedAge = Number(birthdayAgeValue);
      if (!Number.isInteger(parsedAge) || parsedAge <= 0 || parsedAge > 21) {
        setMessage('Please enter a valid birthday age (1-21).');
        setSubmitting(false);
        return;
      }
    }
    if (form.occasion_details.length > 120) {
      setMessage('Occasion details can be up to 120 characters.');
      setSubmitting(false);
      return;
    }

    const res = await fetch('/api/party-bookings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        mode: 'create_payment_link',
        start_time: startIso,
        end_time: endIso,
        headcount_expected: form.headcount_expected ? Number(form.headcount_expected) : null,
        notes: form.notes || null,
        birthday_child_name: form.birthday_child_name.trim() || null,
        birthday_age: birthdayAgeValue ? Number(birthdayAgeValue) : null,
        occasion_details: form.occasion_details.trim() || null,
        guardian_first_name: guardianFirst,
        guardian_last_name: guardianLast,
        slot: form.slot,
      }),
    });

    const json = await res.json();
    if (!res.ok || !json.ok) {
      setMessage(json.error ?? 'Request failed. Please try again.');
      setSubmitting(false);
      return;
    }

    setCheckout(json.checkout ?? null);
    setSubmitting(false);
    if (json.payment_url) window.location.assign(json.payment_url);
    else setMessage('Your party payment is being prepared. Refresh to resume checkout.');
  };

  const requestCancel = async (bookingId: string) => {
    setRequestingCancelId(bookingId);
    setMessage(null);

    const res = await fetch('/api/party-bookings/request-cancel', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ booking_id: bookingId }),
    });

    const json = await res.json();
    if (!res.ok || !json.ok) {
      setMessage(json.error ?? 'Failed to request cancellation.');
      setRequestingCancelId(null);
      return;
    }

    if (json.email_sent === false) {
      setMessage('Cancellation requested. Your request is saved, but we could not email the team yet. Please contact us if you need urgent help.');
      setToast({ message: 'Cancellation requested.', tone: 'warning' });
    } else {
      setMessage('Cancellation requested. We sent a cancellation request email to the admin.');
      setToast({ message: 'Cancellation requested.' });
    }

    setRequestingCancelId(null);
    await load();
  };

  const slots: CalendarSlot[] = [
    ...getPartyBlackoutSlots(),
    ...(() => {
      const generated: CalendarSlot[] = [];
      if (!calendarReady) return generated;
      const now = new Date();
      const firstAvailableDate = now.getTime() > getPartyBookingStartDate().getTime() ? now : getPartyBookingStartDate();
      for (let i = 0; i < PARTY_SLOT_LOOKAHEAD_DAYS; i += 1) {
        const d = new Date(Date.UTC(firstAvailableDate.getUTCFullYear(), firstAvailableDate.getUTCMonth(), firstAvailableDate.getUTCDate() + i));
        const day = d.getUTCDay();
        if (day !== 5 && day !== 6 && day !== 0) continue;
        const dayStr = d.toISOString().slice(0, 10);
        for (const slot of getPartyBookingSlotOptionsForDate(dayStr)) {
          const start = toPartyDateTimeIso(dayStr, slot.startHour);
          const end = toPartyDateTimeIso(dayStr, slot.endHour);
          if (!isPartyRangeAvailable(start, end, bookedSlots)) continue;
          generated.push({
            id: `avail-${dayStr}-${slot.value}`,
            start,
            end,
            label: 'Available party slot',
            status: 'available',
          });
        }
      }
      return generated;
    })(),
    ...bookedSlots.map((slot): CalendarSlot => {
      const mine = items.some(item => item.id === slot.id);
      return {
        id: `${mine ? 'mine' : 'booked'}-${slot.id}`,
        start: slot.start_time,
        end: slot.end_time,
        label: mine ? 'My party' : 'Reserved slot',
        status: mine ? 'mine' : 'booked',
      };
    }),
  ];

  const selectSlot = (slot: CalendarSlot) => {
    if (slot.status !== 'available') return;
    const selectedSlot = getPartySlotFromStart(slot.start) ?? '15:00';
    setForm((prev) => ({
      ...prev,
      party_date: getPartyDateKey(slot.start),
      slot: selectedSlot,
    }));
    setMessage(null);
  };

  const reschedule = async (bookingId: string) => {
    const nextSlotOption = PARTY_BOOKING_SLOTS.find((slot) => slot.value === rescheduleSlot) ?? PARTY_BOOKING_SLOTS[1];
    const nextStart = toPartyDateTimeIso(rescheduleDate, nextSlotOption.startHour);
    const nextEnd = toPartyDateTimeIso(rescheduleDate, nextSlotOption.endHour);
    if (!isPartyBookingDate(rescheduleDate) || !rescheduleSlotOptions.some((slot) => slot.value === rescheduleSlot)) {
      setMessage(`Please choose an available Friday afternoon, Saturday, or Sunday on or after ${PARTY_BOOKING_START_LABEL}.`);
      return;
    }
    const res = await fetch('/api/party-bookings/reschedule', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ booking_id: bookingId, start_time: nextStart, end_time: nextEnd, slot: rescheduleSlot }),
    });
    const json = await res.json();
    if (!res.ok || !json.ok) {
      setMessage(json.error ?? 'Could not reschedule.');
      return;
    }
    setMessage('Party booking rescheduled.');
    setToast({ message: 'Party booking rescheduled.' });
    setRescheduleBookingId(null);
    await load();
  };

  return (
    <main style={{ padding: '16px clamp(12px, 4vw, 24px)', maxWidth: 1160, margin: '0 auto', boxSizing: 'border-box', background: 'linear-gradient(180deg,#fff,#f7efff)', border: '1px solid #e3d0fb', borderRadius: 28, boxShadow: '0 18px 30px rgba(120,87,177,0.12)' }}>
      <ActionToast message={toast?.message ?? null} tone={toast?.tone} onDone={() => setToast(null)} />
      <h1 style={{ fontSize: 28, fontWeight: 800, color: '#4f3f82' }}>Birthday Parties at Little Wanderers</h1>
      <p style={{ color: '#6f628d', marginTop: 8 }}>Celebrate your little one with a calm, playful, space-inspired birthday experience designed for young children and their caregivers.</p>

      {(loadError || message) && <p role="status" style={{ marginTop: 12 }}>{loadError || message}</p>}
      {checkout && ['creating', 'open', 'needs_review'].includes(checkout.status) && <section style={{ margin: '16px 0', padding: 20, border: '2px solid #bda1db', borderRadius: 16, background: '#fff' }} aria-label="Pending party deposit">
        <h2>Your party deposit</h2><p>{formatPartySummary(checkout.start_time, checkout.end_time)}</p>
        <p>{checkout.status === 'needs_review' ? 'Payment needs staff review. Please contact us before paying again.' : 'Complete your $150 deposit to confirm this party date. Checkout holds last 30 minutes.'}</p>
        {checkout.payment_url && checkout.status === 'open' && <a href={checkout.payment_url}>Continue secure payment →</a>}
        {checkout.status !== 'needs_review' && <div style={{ display: 'flex', gap: 12, marginTop: 12 }}><button disabled={submitting} onClick={() => void checkDeposit(checkout.id)}>Check payment</button><button disabled={submitting} onClick={() => void checkDeposit(checkout.id, true)}>Close unpaid checkout</button></div>}
      </section>}
      {confirmation && (
        <div role="dialog" aria-modal="true" aria-labelledby="party-confirmation-title" style={{ position: 'fixed', inset: 0, zIndex: 50, display: 'grid', placeItems: 'center', padding: 18, background: 'rgba(54, 42, 77, 0.32)' }}>
          <div style={{ width: 'min(460px, 100%)', borderRadius: 18, border: '1px solid #d6f0dc', background: '#fff', boxShadow: '0 18px 48px rgba(54, 42, 77, 0.2)', padding: 20 }}>
            <p id="party-confirmation-title" style={{ margin: 0, color: '#2f7a47', fontWeight: 800, fontSize: 18 }}>Party booking confirmed</p>
            <p style={{ margin: '10px 0 0', color: '#4f3f82', lineHeight: 1.55 }}>
              Your $150 deposit is paid. Your party is confirmed for <strong>{confirmation}</strong>. The remaining balance is due 1 day before your party.
            </p>
            <button type="button" onClick={() => setConfirmation(null)} style={{ marginTop: 16, width: '100%', border: 'none', borderRadius: 12, padding: '12px 16px', background: '#5f3da4', color: '#fff', fontWeight: 800 }}>
              Done
            </button>
          </div>
        </div>
      )}

      <section className="partyRenderingCard">
        <div>
          <p style={{ margin: 0, color: '#7a63a5', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.04em', fontSize: 12 }}>Our party room</p>
          <h2 style={{ margin: '8px 0 0', color: '#4f3f82', fontSize: 22 }}>Make the celebration your own.</h2>
          <p style={{ color: '#6f628d', lineHeight: 1.55, margin: '10px 0 0' }}>
            A real celebration in our party room, with space to gather, share a meal, and make memories with your favorite people.
          </p>
          <p style={{ color: '#6f628d', lineHeight: 1.5, margin: '8px 0 0' }}>
            Bring your food, cake, and personal touches, and enjoy the party at your own pace. We will take care of cleanup afterward.
          </p>
        </div>
        <figure style={{ margin: 0 }}>
          <div className="partyRenderingImage">
            <Image
              src="/party-room-original.jpg"
              alt="Little Wanderers party room decorated with pastel balloons, flowers, and celebration tables"
              width={1280}
              height={960}
              unoptimized
              priority
              sizes="(max-width: 900px) 100vw, 380px"
              style={{ display: 'block', width: '100%', height: '100%', objectFit: 'cover' }}
            />
          </div>
          <figcaption style={{ marginTop: 8, color: '#6f628d', fontSize: 12, lineHeight: 1.5 }}>
            Decorations shown are an example only. Please bring and set up your own party decorations.
          </figcaption>
        </figure>
      </section>

      <div className="partyIntroGrid">
        <section style={{ border: '1px solid #dfccfb', borderRadius: 16, background: '#fff', padding: 16 }}>
          <p style={{ margin: 0, color: '#7a63a5', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.04em', fontSize: 12 }}>Birthday Party Package</p>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'baseline', marginTop: 8 }}>
            <h2 style={{ margin: 0, color: '#4f3f82', fontSize: 24 }}>$300</h2>
            <span style={{ color: '#6f628d', fontWeight: 700 }}>3 hours semi-private party time</span>
          </div>
          <p style={{ color: '#6f628d', lineHeight: 1.55, margin: '10px 0 0' }}>
            {PARTY_TIME_POLICY} Our semi-private party area is separated from the main play space by barn doors, with play area access during your booking. The package includes <strong>up to 30 guests total, including all adults and children.</strong>
          </p>
          <h3 style={{ margin: '14px 0 8px', color: '#4f3f82', fontSize: 18 }}>Late-afternoon private parties</h3>
          <p style={{ color: '#6f628d', lineHeight: 1.55, margin: 0 }}>
            For parties from January 1, 2027, morning private parties are also available in the 10 AM–1 PM slot: 10–11 AM is for setup and guest arrivals while Open Play guests finish their visit; 11 AM–1 PM is exclusive private party time. Contact us to arrange this option. Afternoon private parties are available in the 3 PM–6 PM slot. The first hour, 3 PM–4 PM, is for your setup while Open Play guests finish their visit and leave. Your private party time is 4 PM–6 PM, with exclusive use of the space during those two hours. Private parties have an additional fee for exclusive use of the space. Additional guests are welcome, though pricing may vary for larger groups.
          </p>
          <h3 style={{ margin: '14px 0 8px', color: '#4f3f82', fontSize: 18 }}>What is included</h3>
          <ul style={{ margin: '0 0 0 20px', display: 'grid', gap: 6, color: '#4f3f82', lineHeight: 1.45 }}>
            {PARTY_WHAT_WE_PROVIDE.map((item) => <li key={item}>{item}</li>)}
          </ul>
          <h3 style={{ margin: '14px 0 8px', color: '#4f3f82', fontSize: 18 }}>What to bring</h3>
          <ul style={{ margin: '0 0 0 20px', display: 'grid', gap: 6, color: '#4f3f82', lineHeight: 1.45 }}>
            {PARTY_BRING_GROUPS.map((item) => (
              <li key={item.title}>
                <strong>{item.title}:</strong> {item.detail}
              </li>
            ))}
          </ul>
          <h3 style={{ margin: '14px 0 8px', color: '#4f3f82', fontSize: 18 }}>Final details</h3>
          <ul style={{ margin: '0 0 0 20px', display: 'grid', gap: 6, color: '#4f3f82', lineHeight: 1.45 }}>
            {PARTY_FINAL_DETAILS.map((item) => <li key={item}>{item}</li>)}
          </ul>
          <p style={{ color: '#6f628d', lineHeight: 1.5, margin: '12px 0 0' }}>
            Parties are available on Friday afternoons, Saturdays, and Sundays. Suggested weekend party times are 10 AM-1 PM or 3 PM-6 PM, with flexible timing available when possible.
          </p>
          <p style={{ color: '#6f628d', lineHeight: 1.5, margin: '8px 0 0' }}>
            <strong>Private parties are also available.</strong> For private party options, non-birthday events, larger gatherings, or special requests, please contact us at{' '}
            <a href="mailto:hello@thelittlewanderers.com" style={{ color: '#5f3da4', fontWeight: 800 }}>hello@thelittlewanderers.com</a>{' '}
            or on Instagram at{' '}
            <a href="https://www.instagram.com/littlewanderers.weha" target="_blank" rel="noreferrer" style={{ color: '#5f3da4', fontWeight: 800 }}>@littlewanderers.weha</a>.
          </p>
        </section>

        <div>
          <AvailabilityCalendar
            title="Party booking calendar"
            showMonthPicker
            subtitle="Choose an available Friday afternoon, Saturday, or Sunday to start planning your party."
            slots={slots}
            onSlotSelect={selectSlot}
            visibleWeekdays={[5, 6, 0]}
            timeZone={PARTY_TIME_ZONE}
          />
        </div>
      </div>

      <section style={{ marginTop: 16, border: '1px solid #dfccfb', borderRadius: 14, background: '#fff', padding: 14 }}>
        <h3 style={{ marginTop: 0, color: '#4f3f82' }}>New party booking</h3>

        <div style={{ marginBottom: 14, padding: 12, borderRadius: 10, border: '1px solid #eadfff', background: '#faf5ff' }}>
          <strong>Confirm your party with a $150 deposit.</strong>
          <p style={{ lineHeight: 1.6 }}>The deposit is applied toward your $300 party package. Your date is confirmed after payment is completed. The remaining balance is due 1 day before your party.</p>
          <p style={{ lineHeight: 1.6 }}>Want to visit the space before booking? <Link href="/contact">Contact us to arrange a visit.</Link></p>
        </div>

        {loading ? (
          <div style={{ color: '#6f628d', lineHeight: 1.5 }}>
            Checking your My Little Wanderers sign-in…
          </div>
        ) : isAuthenticated ? (
        <div style={{ display: 'grid', gap: 10 }}>
          <p style={{ margin: 0, color: '#6f628d', fontSize: 14 }}>
            Most parties are birthdays, but you can also use this for baby showers, baby namings, family celebrations, or other special occasions.
          </p>
          {isAuthenticated && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 10 }}>
              <label>
                Parent first name
                <br />
                <input
                  style={{ width: '100%', minWidth: 0, boxSizing: 'border-box' }}
                  value={guardianFirstName}
                  placeholder="First name"
                  onChange={(e) => setGuardianFirstName(e.target.value)}
                />
              </label>
              <label>
                Parent last name
                <br />
                <input
                  style={{ width: '100%', minWidth: 0, boxSizing: 'border-box' }}
                  value={guardianLastName}
                  placeholder="Last name"
                  onChange={(e) => setGuardianLastName(e.target.value)}
                />
              </label>
            </div>
          )}
          <label>
            Party date
            <br />
            <input style={{ width: '100%', minWidth: 0, boxSizing: 'border-box' }} type="date" min={PARTY_BOOKING_START_DATE} value={form.party_date} onChange={(e) => {
              const partyDate = e.target.value;
              setForm((prev) => ({
                ...prev,
                party_date: partyDate,
                slot: getPartyBookingSlotOptionsForDate(partyDate).some((slot) => slot.value === prev.slot)
                  ? prev.slot
                  : getDefaultPartyBookingSlot(partyDate),
              }));
            }} />
          </label>

          <label>
            Time
            <br />
            <select style={{ width: '100%', minWidth: 0, boxSizing: 'border-box' }} value={form.slot} onChange={(e) => setForm((prev) => ({ ...prev, slot: e.target.value as PartyBookingSlot }))}>
              {partySlotOptions.map((slot) => (
                <option key={slot.value} value={slot.value}>{slot.label}</option>
              ))}
            </select>
            <span style={{ display: 'block', marginTop: 6, color: '#6f628d', fontSize: 13 }}>Times are flexible. Tell us what you have in mind in the notes.</span>
          </label>

          <label>
            Birthday child&apos;s name (optional)
            <br />
            <input style={{ width: '100%', minWidth: 0, boxSizing: 'border-box' }} value={form.birthday_child_name} maxLength={80} onChange={(e) => setForm((prev) => ({ ...prev, birthday_child_name: e.target.value }))} />
          </label>

          <label>
            Age they are turning (optional)
            <br />
            <input style={{ width: '100%', minWidth: 0, boxSizing: 'border-box' }} type="number" min={1} max={21} value={form.birthday_age} onChange={(e) => setForm((prev) => ({ ...prev, birthday_age: e.target.value }))} />
          </label>

          <label>
            If this is not a birthday party, what is this for and who is this for? (optional, i.e. Baby naming for Maya)
            <br />
            <input style={{ width: '100%', minWidth: 0, boxSizing: 'border-box' }}
              value={form.occasion_details}
              maxLength={120}
              onChange={(e) => setForm((prev) => ({ ...prev, occasion_details: e.target.value }))}
            />
          </label>

          <label>
            Total guests, including adults and children (optional)
            <br />
            <input style={{ width: '100%', minWidth: 0, boxSizing: 'border-box' }}
              type="number"
              min={1}
              value={form.headcount_expected}
              onChange={(e) => setForm((prev) => ({ ...prev, headcount_expected: e.target.value }))}
            />
          </label>

          <label>
            Notes (optional)
            <br />
            <textarea style={{ width: '100%', minWidth: 0, boxSizing: 'border-box' }} rows={3} value={form.notes} onChange={(e) => setForm((prev) => ({ ...prev, notes: e.target.value }))} />
          </label>

          <button style={{ width: '100%' }} onClick={submit} disabled={submitting || !calendarReady}>
            {submitting ? 'Preparing secure payment…' : 'Pay $150 deposit & confirm party'}
          </button>
        </div>
        ) : (
          <div style={{ display: 'grid', gap: 12 }}>
            <p style={{ margin: 0, color: '#6f628d', lineHeight: 1.5 }}>
              Login/join My Little Wanderers to request early party booking.
            </p>
            <Link
              href={`/login?mode=new&next=${encodeURIComponent('/landing/party')}`}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                minHeight: 44,
                borderRadius: 12,
                background: '#5f3da4',
                color: '#fff',
                fontWeight: 800,
                textDecoration: 'none',
                padding: '0 16px',
              }}
            >
              Join/Login to My Little Wanderers
            </Link>
          </div>
        )}
      </section>

      {isAuthenticated && (
        <section style={{ marginTop: 22 }}>
          <details>
            <summary style={{ color: '#4f3f82', cursor: 'pointer', fontWeight: 700 }}>▸ 📒 My current booking/history</summary>
          {loading ? (
            <p>Loading…</p>
          ) : items.length === 0 ? (
            <p>You do not have any party bookings yet.</p>
          ) : (
            <div style={{ display: 'grid', gap: 12 }}>
              {items.map((item) => {
                const isUpcoming = new Date(item.start_time).getTime() > Date.now();
                const cancellationRequested = (item.notes ?? '').includes('[Cancellation requested');

                return (
                  <div key={item.id} style={{ border: '1px solid #e3d4fa', borderRadius: 14, padding: 12, background: '#fff', boxShadow: '0 6px 16px rgba(138, 103, 193, 0.08)' }}>
                  <p style={{ margin: 0, fontWeight: 600 }}>
                    {new Date(item.start_time).toLocaleString('en-US', { timeZone: PARTY_TIME_ZONE, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).toLowerCase()} ~ {new Date(item.end_time).toLocaleTimeString('en-US', { timeZone: PARTY_TIME_ZONE, hour: 'numeric', minute: '2-digit' }).toLowerCase()}
                  </p>
                  {item.birthday_child_name && (
                    <p style={{ margin: '6px 0' }}>
                      Birthday: {item.birthday_child_name}
                      {item.birthday_age ? ` — turning ${item.birthday_age}` : ''}
                    </p>
                  )}
                  {item.occasion_details && (
                    <p style={{ margin: '6px 0' }}>Occasion: {item.occasion_details}</p>
                  )}
                  <p style={{ margin: '6px 0' }}>Total guests (adults and children): {item.headcount_expected ?? '-'}</p>
                  <p style={{ margin: '6px 0' }}>
                    Party fee:{' '}
                    {item.price_quote_cents == null ? '-' : `$${(item.price_quote_cents / 100).toFixed(2)}`}
                  </p>
                  {item.status === 'confirmed' && item.square_invoice_url && (
                    <p style={{ margin: '8px 0' }}>
                      Deposit paid: ${((item.deposit_paid_cents ?? 0) / 100).toFixed(2)} · Remaining balance: ${((Math.max(0, 15000 - (item.balance_paid_cents ?? 0))) / 100).toFixed(2)}
                      <br /><a href={item.square_invoice_url} target="_blank" rel="noopener noreferrer">View invoice / pay remaining balance →</a>
                    </p>
                  )}
                  <p style={{ margin: '6px 0', color: '#555' }}>Notes: {prettyNote(item.notes)}</p>
                  <p style={{ margin: '6px 0', color: '#6a6082' }}>Last updated: {item.status_updated_at ? new Date(item.status_updated_at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).toLowerCase() : '-'}</p>
                  {item.attendance_finalized_at && (
                    <div style={{ margin: '8px 0', padding: 10, borderRadius: 10, border: '1px solid #d6f0dc', background: '#f2fbf4' }}>
                      <p style={{ margin: '2px 0', color: '#2f7a47', fontWeight: 700 }}>Final attendance submitted</p>
                      <p style={{ margin: '2px 0' }}>Children: {item.final_child_count ?? 0}</p>
                      <p style={{ margin: '2px 0' }}>Adults: {item.final_adult_count ?? 0}</p>
                      <p style={{ margin: '2px 0', fontWeight: 700 }}>Total: {item.final_total_count ?? ((item.final_child_count ?? 0) + (item.final_adult_count ?? 0))}</p>
                    </div>
                  )}
                  <p style={{ margin: '6px 0', color: item.status === 'confirmed' ? '#2f7a47' : item.status === 'cancelled' ? '#8a3f6b' : '#87631d', fontWeight: 600 }}>
                    Status: {item.status === 'confirmed' || item.status === 'early_access_hold' ? 'Party scheduled' : item.status === 'cancelled' ? 'Cancelled' : cancellationRequested ? 'Pending cancel' : isUpcoming ? 'Pending confirmation' : 'Pending (past date)'}
                  </p>
                  {(item.status === 'confirmed' || item.status === 'early_access_hold') && <p style={{ margin: '6px 0', color: '#2f7a47', fontWeight: 700 }}>Confirmed booking</p>}
                  {item.status !== 'cancelled' && item.status !== 'pending' && isUpcoming && !cancellationRequested && (
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <button onClick={() => requestCancel(item.id)} disabled={requestingCancelId === item.id}>
                        {requestingCancelId === item.id ? 'Requesting...' : 'Request to cancel'}
                      </button>
                      {(() => {
                        if (item.square_invoice_url) return <Link href="/contact">Contact us to reschedule and update your invoice</Link>;
                        const daysLeft = (new Date(item.start_time).getTime() - Date.now()) / 86_400_000;
                        const alreadyRescheduled = (item.notes ?? '').includes('[Rescheduled once');
                        const unavailable = alreadyRescheduled || daysLeft < 7;
                        if (unavailable) return <button disabled>Reschedule unavailable</button>;
                        return (
                          <button onClick={() => setRescheduleBookingId(item.id)}>
                            Reschedule (available once)
                          </button>
                        );
                      })()}
                    </div>
                  )}
                  {rescheduleBookingId === item.id && (
                    <div style={{ marginTop: 10, border: '1px solid #eadfff', borderRadius: 10, padding: 10 }}>
                      <label>
                        New date
                        <br />
                        <input style={{ width: '100%' }} type="date" min={PARTY_BOOKING_START_DATE} value={rescheduleDate} onChange={(e) => {
                          const partyDate = e.target.value;
                          setRescheduleDate(partyDate);
                          setRescheduleSlot((prev) => (
                            getPartyBookingSlotOptionsForDate(partyDate).some((slot) => slot.value === prev)
                              ? prev
                              : getDefaultPartyBookingSlot(partyDate)
                          ));
                        }} />
                      </label>
                      <label style={{ marginLeft: 10 }}>
                        New time
                        <br />
                        <select style={{ width: '100%' }} value={rescheduleSlot} onChange={(e) => setRescheduleSlot(e.target.value as PartyBookingSlot)}>
                          {rescheduleSlotOptions.map((slot) => (
                            <option key={slot.value} value={slot.value}>{slot.label}</option>
                          ))}
                        </select>
                      </label>
                      <div style={{ marginTop: 8 }}>
                        <button onClick={() => reschedule(item.id)}>Confirm reschedule</button>{' '}
                        <button onClick={() => setRescheduleBookingId(null)}>Cancel</button>
                      </div>
                    </div>
                  )}
                  </div>
                );
              })}
            </div>
          )}
          </details>
        </section>
      )}

      {isAuthenticated && (
        <p style={{ marginTop: 20 }}>
          <Link href="/landing" style={{ display: 'inline-flex', border: '1px solid #d9c8f7', borderRadius: 12, padding: '10px 14px', color: '#5f3da4', textDecoration: 'none', fontWeight: 700 }}>
            ← Back to my dashboard
          </Link>
        </p>
      )}
    <style jsx>{`
  .partyRenderingCard { display:grid; grid-template-columns:minmax(0, 1fr) minmax(240px, 380px); gap:16px; align-items:center; margin-top:16px; padding:16px; overflow:hidden; border:1px solid #dfccfb; border-radius:18px; background:#fff; box-shadow:0 12px 26px rgba(120,87,177,0.1); }
  .partyRenderingImage { overflow:hidden; height:240px; border:1px solid #eadfff; border-radius:14px; background:#faf5ff; }
  .partyIntroGrid { display:grid; grid-template-columns:minmax(280px, 0.82fr) minmax(420px, 1.18fr); gap:16px; align-items:start; margin-top:16px; }
  .partyIntroGrid > * { min-width:0; }
  .partyIntroGrid a { overflow-wrap:anywhere; }
  @media (max-width: 900px) {
    .partyRenderingCard { grid-template-columns:1fr; }
    .partyRenderingImage { height:220px; }
    .partyIntroGrid { grid-template-columns:minmax(0, 1fr); }
  }
`}</style>
    </main>
  );
}
