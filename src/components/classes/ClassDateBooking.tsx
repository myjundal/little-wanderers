'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import BookingWaiverNextStep from '@/components/waivers/BookingWaiverNextStep';
import { isClassDateOpen } from '@/lib/class-config';
import { JANUARY_CLASS_PROGRAMS } from '@/lib/january-class-programs';
import { isJanuaryBalletSession } from '@/lib/january-ballet';
import { classSessionTheme } from '@/lib/public-classes';
import styles from './class-registration.module.css';
import type { ClassDateQuote } from '@/lib/class-date-pricing';

type Session = { id: string; title: string; start_time: string; end_time: string; price_cents: number; seats_left: number | null; schedule_label: string | null; schedule_note?: string | null; age_range?: string | null; instructor_name?: string | null };
type Registration = { person_id: string; status: string; class: { id: string } | null };
type Checkout = { id: string; status: string; payment_url: string | null; total_price_cents: number; person_id: string; class_ids: string[]; expires_at: string; summary?: { registration_count: number } | null };
const STORAGE_KEY = 'lw-class-date-selection-v1';
const money = (amount: number) => `$${(amount / 100).toFixed(2)}`;
const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric' });
const time = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' });
export default function ClassDateBooking({ classes, registrations, selectedChildId, authenticated, resolveChild, onPaid, onRestoreChild, registrationRequest }: {
  registrationRequest?: { classId: string; requestId: number } | null;
  classes: Session[]; registrations: Registration[]; selectedChildId: string; authenticated: boolean;
  resolveChild: () => Promise<{ id: string; guardian_first_name: string; guardian_last_name: string }>;
  onPaid: () => void; onRestoreChild: (id: string) => void;
}) {
  const [selected, setSelected] = useState<{ personId: string; ids: string[] }>({ personId: '', ids: [] });
  const [checkout, setCheckout] = useState<Checkout | null>(null);
  const [restoring, setRestoring] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [quote, setQuote] = useState<{ key: string; value: ClassDateQuote } | null>(null);
  const mounted = useRef(false);
  const confirmed = useRef('');
  const handledRegistrationRequest = useRef<number | null>(null);
  const callbacks = useRef({ onPaid, onRestoreChild });
  callbacks.current = { onPaid, onRestoreChild };
  const sessions = useMemo(() => classes.filter(row => row.price_cents > 0 && isClassDateOpen(row)), [classes]);
  const groups = useMemo(() => {
    const result = new Map<string, Session[]>();
    for (const row of sessions) result.set(row.title, [...(result.get(row.title) ?? []), row]);
    return [...result].map(([title, dates]) => ({ title, dates: dates.sort((a,b) => Date.parse(a.start_time) - Date.parse(b.start_time)) }));
  }, [sessions]);
  const locked = Boolean(checkout && !['completed', 'cancelled'].includes(checkout.status));
  const ids = selected.personId === selectedChildId || !selected.personId ? selected.ids : [];
  const selectedSessions = sessions.filter(row => ids.includes(row.id));
  const quoteKey = `${selectedChildId}:${[...ids].sort().join(',')}`;
  const currentQuote = quote?.key === quoteKey ? quote.value : null;
  const total = currentQuote?.total_cents ?? selectedSessions.reduce((sum, row) => sum + row.price_cents, 0);
  useEffect(() => {
    if (!authenticated || !selectedChildId || quoteKey.endsWith(':') || locked) return;
    let active = true;
    fetch('/api/classes/checkout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'quote', person_id: selectedChildId, items: quoteKey.slice(quoteKey.indexOf(':') + 1).split(',').map(class_id => ({ class_id })) }) })
      .then(async response => { const data = await response.json(); if (!response.ok || !data.ok) throw new Error(data.error || 'Unable to check the family price.'); return data.quote as ClassDateQuote; })
      .then(value => { if (active) setQuote({ key: quoteKey, value }); })
      .catch(reason => { if (active) setError(reason.message); });
    return () => { active = false; };
  }, [authenticated, selectedChildId, quoteKey, locked]);
  const changeSelection = (nextIds: string[]) => {
    const next = { personId: selectedChildId, ids: nextIds };
    setSelected(next); setError(''); setNotice('');
    if (checkout?.status === 'completed') setCheckout(null);
    try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch {}
  };
  useEffect(() => {
    if (!registrationRequest || handledRegistrationRequest.current === registrationRequest.requestId) return;
    handledRegistrationRequest.current = registrationRequest.requestId;
    if (!locked && sessions.some(row => row.id === registrationRequest.classId)) {
      setSelected(current => ({ personId: selectedChildId, ids: [...new Set([...(current.personId === selectedChildId ? current.ids : []), registrationRequest.classId])] }));
      setError('');
      setNotice('Review your selected date below, then choose Pay now to confirm seat or Pay at counter.');
      if (checkout?.status === 'completed') setCheckout(null);
    } else if (locked) {
      setNotice('Complete or close your pending checkout before selecting another date.');
    }
    document.getElementById('class-date-booking')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [registrationRequest, locked, sessions, selectedChildId, checkout?.status]);
  const applyCheckout = useCallback((current: Checkout | null) => {
    setCheckout(current);
    if (!current) return;
    if (current.status === 'completed') {
      if (confirmed.current === current.id) return;
      confirmed.current = current.id;
      setSelected({ personId: '', ids: [] });
      try { sessionStorage.removeItem(STORAGE_KEY); } catch {}
      setNotice(`Payment confirmed — ${current.summary?.registration_count ?? current.class_ids.length} class date(s) reserved.`);
      callbacks.current.onPaid();
      const url = new URL(window.location.href); url.searchParams.delete('checkout_id'); window.history.replaceState({}, '', url);
    } else if (current.status === 'cancelled') {
      setCheckout(null); setNotice('Unpaid checkout closed. You can choose your dates again.');
    } else {
      setSelected({ personId: current.person_id, ids: current.class_ids });
      callbacks.current.onRestoreChild(current.person_id);
      if (current.status === 'needs_review') setError('Payment received and awaiting staff review. Please contact us before paying again.');
    }
  }, []);
  const request = useCallback(async (body: Record<string, unknown>) => {
    const response = await fetch('/api/classes/checkout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store' });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error || 'Unable to check payment. Please refresh before paying again.');
    return data.checkout as Checkout | null;
  }, []);
  useEffect(() => {
    if (mounted.current) return;
    mounted.current = true;
    const params = new URLSearchParams(window.location.search);
    const child = params.get('child_id'); const dates = (params.get('class_ids') ?? '').split(',').filter(id => /^[a-f0-9-]{36}$/i.test(id));
    if (child && /^[a-f0-9-]{36}$/i.test(child) && dates.length) {
      setSelected({ personId: child, ids: dates }); callbacks.current.onRestoreChild(child);
      if (params.get('payment') === 'arrival') setNotice('To save your choice, select “Pay at counter” below. Payment is required before class and places are subject to availability.');
      return;
    }
    try { const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || 'null'); if (saved && Array.isArray(saved.ids) && saved.ids.every((id: unknown) => typeof id === 'string')) setSelected({ personId: saved.personId || '', ids: saved.ids }); } catch {}
  }, []);
  useEffect(() => {
    if (!authenticated) { setRestoring(false); return; }
    let active = true;
    setRestoring(true);
    const id = new URLSearchParams(window.location.search).get('checkout_id');
    request(id ? { mode: 'finalize', checkout_id: id } : { mode: 'current' }).then(current => { if (active) applyCheckout(current); })
      .catch(reason => { if (active) setError(reason instanceof Error ? reason.message : 'Unable to check your pending payment.'); })
      .finally(() => { if (active) setRestoring(false); });
    return () => { active = false; };
  }, [authenticated, request, applyCheckout]);
  useEffect(() => {
    if (!checkout || !['creating', 'open'].includes(checkout.status)) return;
    let active = true;
    const verify = () => request({ mode: 'finalize', checkout_id: checkout.id }).then(current => { if (active) applyCheckout(current); }).catch(() => {});
    const interval = window.setInterval(verify, 8000);
    window.addEventListener('focus', verify);
    return () => { active = false; window.clearInterval(interval); window.removeEventListener('focus', verify); };
  }, [checkout, request, applyCheckout]);
  const start = async (payOnArrival = false) => {
    if (busy || locked || restoring || !selectedSessions.length) return;
    if (!authenticated) {
      const next = '/landing/classschedule';
      sessionStorage.setItem('post_login_redirect', next);
      window.location.assign(`/login?mode=new&next=${encodeURIComponent(next)}`); return;
    }
    setBusy(true); setError('');
    try {
      const child = await resolveChild();
      const body = { person_id: child.id, items: selectedSessions.map(row => ({ class_id: row.id, quantity: 1 })), guardian_first_name: child.guardian_first_name, guardian_last_name: child.guardian_last_name };
      if (payOnArrival) {
        const response = await fetch('/api/classes/checkout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, mode: 'pay_on_arrival' }) });
        const data = await response.json(); if (!response.ok || !data.ok) throw new Error(data.error || 'Unable to save your payment choice.');
        setNotice(data.message); callbacks.current.onPaid(); return;
      }
      const current = await request(body);
      applyCheckout(current);
      if (current?.payment_url && current.status === 'open') window.location.assign(current.payment_url);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Unable to open checkout.'); }
    finally { setBusy(false); }
  };
  const close = async () => {
    if (!checkout || busy) return;
    setBusy(true); setError('');
    try { applyCheckout(await request({ mode: 'cancel', checkout_id: checkout.id })); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Unable to close checkout. Please refresh.'); }
    finally { setBusy(false); }
  };
  if (!sessions.length) return null;
  return <section id="class-date-booking" className={styles.booking} aria-label="Choose class dates and pay">
    <header><p className={styles.eyebrow}>January 2027 · Registration open</p><h2>Choose your dates & pay</h2><p>Choose a four-date series in one program or individual drop-in dates. Pay once for the child selected above.</p><p>Music &amp; Theatre: ages 0–2 with caregivers, 45 minutes · Ballet: ages 3–5, drop-off, 45 minutes · Spanish: ages 2–4, drop-off, 30 minutes. Each class has space for 8 children.</p><p>Music &amp; Theatre: $120 series / $30 drop-in / $100 additional sibling series. Ballet: $100 series / $25 drop-in / $90 additional sibling series. Spanish: $75 for three classes / $25 drop-in.</p><p>For the sibling series price, complete the first child’s four-date payment in the same program, then select the next child and all four dates in that program. The family price is checked before payment.</p></header>
    <div className={styles.dateGroups}>{groups.map(group => {
      const program = JANUARY_CLASS_PROGRAMS.find(item => group.dates.some(item.matches));
      const seriesIds = program?.sessions.map(row => row.id) ?? [];
      const canSelectSeries = Boolean(program && seriesIds.every(id => group.dates.some(row => row.id === id && row.seats_left !== 0
        && !registrations.some(reg => reg.person_id === selectedChildId && reg.class?.id === id && ['scheduled', 'attended'].includes(reg.status)))));
      return <fieldset key={group.title} disabled={locked || busy || restoring} className={styles.dateGroup}>
      <legend>{group.title} <span>{money(group.dates[0].price_cents)} / class</span></legend>
      <p>{time(group.dates[0].start_time)}–{time(group.dates[0].end_time)} · Eastern{group.dates[0].age_range ? ` · Ages ${group.dates[0].age_range}` : ''}{group.dates[0].instructor_name ? ` · ${group.dates[0].instructor_name}` : ''}</p>
      {program && <><button type="button" disabled={!canSelectSeries} onClick={() => changeSelection([...new Set([...ids, ...seriesIds])])}>Select {seriesIds.length}-class series · {money(program.series_cents)}</button><p>{!canSelectSeries ? 'Full series unavailable for this child; choose available drop-in dates below.' : 'Or choose individual drop-in dates below.'}{program.sibling_cents !== null ? ` Additional sibling series: ${money(program.sibling_cents)} after the first child’s full-series payment in the same program.` : ''}</p></>}

      {/\bballet\b/i.test(group.title) && !group.dates.some(isJanuaryBalletSession) && <p>20% off the second and each additional child in the same family and class date. Pay for the first child, then select the next child above.</p>}
      {group.dates.some(isJanuaryBalletSession) && <p>$100 for all four dates · $90 additional sibling series after the first child’s four-date payment. Individual drop-in dates are $25 per child.</p>}
      {group.title === 'Baby Music' && <p>30 minutes of guided music + 15 minutes of free play with instruments.</p>}
      <div className={styles.dateChoices}>{group.dates.map(row => {
        const booked = registrations.some(reg => reg.person_id === selectedChildId && reg.class?.id === row.id && ['scheduled', 'attended'].includes(reg.status));
        const full = row.seats_left === 0;
        const interested = registrations.some(reg => reg.person_id === selectedChildId && reg.class?.id === row.id && reg.status === 'preregistered');
        return <label key={row.id} className={`${styles.dateChoice} ${ids.includes(row.id) ? styles.dateChosen : ''}`}><input type="checkbox" checked={ids.includes(row.id)} disabled={booked || full} onChange={event => changeSelection(event.target.checked ? [...ids, row.id] : ids.filter(id => id !== row.id))} /><span>{day(row.start_time)}{classSessionTheme(row) && <small className={styles.theme}>{classSessionTheme(row)}</small>}{booked ? <small>Confirmed</small> : full ? <small>Full</small> : interested ? <small>Payment pending</small> : null}</span></label>;
      })}</div>
    </fieldset>; })}</div>
    <div className={styles.cart} aria-label="Class cart">
      <h3>Your class dates</h3>
      {selectedSessions.length ? <ul>{selectedSessions.map(row => <li key={row.id}><span>{row.title}<small>{day(row.start_time)} · {time(row.start_time)} Eastern{classSessionTheme(row) ? ` · ${classSessionTheme(row)}` : ''}</small></span><strong>{money(currentQuote?.lines.find(line => line.class_id === row.id)?.amount_cents ?? row.price_cents)}</strong>{!locked && <button type="button" onClick={() => changeSelection(ids.filter(id => id !== row.id))} aria-label={`Remove ${row.title}, ${day(row.start_time)}`}>×</button>}</li>)}</ul> : <p>Select the dates you would like to attend.</p>}
      {locked ? <><p><strong>Checkout total: {money(checkout!.total_price_cents)}</strong></p>{checkout?.payment_url && checkout.status === 'open' && <a href={checkout.payment_url} className={styles.payButton}>Continue to secure payment</a>}<p>Your place is confirmed after payment. Complete this checkout or close it before choosing different dates.</p>{checkout?.status !== 'needs_review' && <div className={styles.cartActions}><button type="button" disabled={busy} onClick={() => { void request({ mode: 'finalize', checkout_id: checkout!.id }).then(applyCheckout).catch(reason => setError(reason.message)); }}>Check payment</button><button type="button" disabled={busy} onClick={() => void close()}>Close unpaid checkout & change dates</button></div>}</>
        : <>{Boolean(currentQuote?.discount_cents) && <p>{currentQuote!.policy !== 'ballet-sibling-20-v1' ? 'Additional sibling series discount' : '20% ballet sibling discount'}: −{money(currentQuote!.discount_cents)}</p>}<div className={styles.cartTotal}><span>{selectedSessions.length} date(s)</span><strong>Total {money(total)}</strong></div><button type="button" className={styles.payButton} disabled={busy || restoring || !selectedSessions.length} onClick={() => void start()}>{busy ? 'Preparing secure payment…' : restoring ? 'Checking pending payment…' : authenticated ? `Pay now to confirm your seat · ${money(total)}` : 'Sign in / create account to pay'}</button><button type="button" disabled={busy || restoring || !selectedSessions.length} onClick={() => void start(true)}>Pay at counter</button><p>Only completed payment confirms your place. You may pay at the studio before class, subject to availability; choosing pay at counter does not reserve a seat.</p></>}
      {notice && <p role="status" className={styles.confirmation}>{notice}</p>}
      {authenticated && (checkout?.status === 'completed' || registrations.some(reg => ['scheduled', 'attended'].includes(reg.status) && sessions.some(row => row.id === reg.class?.id && Date.parse(row.end_time) > Date.now()))) && <BookingWaiverNextStep key={checkout?.status === 'completed' ? checkout.id : 'existing'}
        returnTo="/landing/classschedule"
        promptKey={checkout?.status === 'completed' ? checkout.id : undefined}
      />}
      {error && <p role="alert" className={styles.error}>{error}</p>}
    </div>
  </section>;
}
