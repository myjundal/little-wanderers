'use client';
import { SHARED_PARTY_NOTICE } from '@/lib/open-play-reservations';
import Link from 'next/link';
import { isLastOpenPlayArrival, lastOpenPlayArrivalNotice, specialOpenPlayClosing, openPlayClosingLabel } from '@/lib/open-play-reservations';
import { useState } from 'react';
import type { PublicOpenPlaySlot } from '@/lib/public-open-play';
import styles from './public-open-play.module.css';
const dayFormatter = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
const dayKey = (iso: string) => dayFormatter.format(new Date(iso));
const dateLabel = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' });
const timeLabel = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: new Date(iso).getUTCMinutes() === 0 ? undefined : '2-digit' });
export default function PublicOpenPlayCalendar({ slots, unavailable = false, onRetry }: { slots: PublicOpenPlaySlot[]; unavailable?: boolean; onRetry?: () => void }) {
  const first = slots.find(slot => !slot.is_closed && !slot.is_full) ?? slots[0];
  const [date, setDate] = useState(first ? dayKey(first.starts_at) : '');
  const [month, setMonth] = useState(first ? dayKey(first.starts_at).slice(0, 7) : '2026-11');
  const [selectedId, setSelectedId] = useState('');
  const start = new Date(`${month}-01T12:00:00Z`);
  const days = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)).getUTCDate();
  const label = start.toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', year: 'numeric' });
  const slotsByDay = new Map<string, PublicOpenPlaySlot[]>();
  for (const slot of slots) {
    const key = dayKey(slot.starts_at);
    const windows = slotsByDay.get(key);
    if (windows) windows.push(slot); else slotsByDay.set(key, [slot]);
  }
  const currentSlots = slotsByDay.get(date) ?? [];
  const specialClosing = currentSlots[0] && specialOpenPlayClosing(currentSlots[0].starts_at);
  const selected = currentSlots.find(slot => slot.id === selectedId && !slot.is_closed && !slot.is_full);
  const morningPause = currentSlots.find(slot => slot.reopens_at);
  const privateClosing = selected?.closing_at ?? currentSlots.find(slot => slot.closing_at && !slot.reopens_at)?.closing_at;
  const lastArrival = currentSlots.filter(slot => !slot.is_closed && (!privateClosing || Date.parse(slot.ends_at) <= Date.parse(privateClosing))).at(-1);
  function moveMonth(amount: number) {
    const next = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + amount, 1, 12));
    setMonth(next.toISOString().slice(0, 7));
  }
  if (unavailable) return <section className={styles.card} role="status"><h2>Arrival calendar</h2><p>We couldn’t load current availability. Please refresh to try again.</p><button onClick={onRetry ?? (() => window.location.reload())}>Refresh availability</button></section>;
  if (!slots.length) return <section className={styles.card}><h2>Arrival calendar</h2><p>No arrival windows are currently listed. Please check back soon.</p></section>;
  return <section className={styles.calendarLayout} aria-label="Open Play availability">
    <div className={styles.card}><div className={styles.monthHeader}><button type="button" aria-label="Previous month" disabled={month <= dayKey(slots[0].starts_at).slice(0, 7)} onClick={() => moveMonth(-1)}>←</button><h2>{label}</h2><button type="button" aria-label="Next month" disabled={month >= dayKey(slots[slots.length - 1].starts_at).slice(0, 7)} onClick={() => moveMonth(1)}>→</button></div>
      <div className={styles.weekdays} aria-hidden="true">{['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map(day => <span key={day}>{day}</span>)}</div>
      <div className={styles.days}>{Array.from({ length: start.getUTCDay() }, (_, i) => <span key={`blank-${i}`} />)}{Array.from({ length: days }, (_, i) => {
        const key = `${month}-${String(i + 1).padStart(2, '0')}`;
        const windows = (slotsByDay.get(key) ?? []).filter(slot => !slot.is_closed && !slot.is_full);
        return <button type="button" key={key} disabled={!windows.length} className={date === key ? styles.selected : ''} aria-pressed={date === key} aria-label={`${dateLabel(key)}, ${windows.length ? 'arrival windows available' : 'no availability'}`} onClick={() => { setDate(key); setSelectedId(''); }}>{i + 1}<span aria-hidden="true">{windows.length ? '•' : ''}</span></button>;
      })}</div><p className={styles.small}>Choose an available date. All times are Eastern.</p>
    </div>
    <div className={styles.card} aria-live="polite"><span className={styles.eyebrow}>ARRIVAL WINDOW</span><h2>{dateLabel(date)}</h2>{morningPause && <p role="status">Morning private party: Open Play arrivals are 9–10 AM only, up to 10 children. Please leave by {timeLabel(morningPause.closing_at!)}. Open Play resumes at {timeLabel(morningPause.reopens_at!)}.</p>}{privateClosing && <p role="status">Open Play ends at {timeLabel(privateClosing)} on this date for a private party. Please finish your visit by then.</p>}<div className={styles.times}>{currentSlots.map(slot => <button type="button" key={slot.id} disabled={slot.is_closed || slot.is_full} aria-pressed={selectedId === slot.id} className={selectedId === slot.id ? styles.selected : ''} onClick={() => setSelectedId(slot.id)}><strong>{timeLabel(slot.starts_at)}–{timeLabel(slot.ends_at)}</strong><small>{slot.is_private_party_blocked ? 'Private party' : slot.is_closed ? 'Closed' : `(${slot.remaining_children}/${slot.capacity_children}) spots left${slot.is_full ? ' · Full' : ''}`}</small>{slot.booking_notice && <small>{slot.booking_notice}</small>}</button>)}</div>
      <p className={styles.small}><strong>ARRIVAL WINDOW · UNLIMITED STAY until closing.</strong> Once you arrive, enjoy unlimited play until closing. {privateClosing ? <>The last arrival window on this date is {lastArrival ? `${timeLabel(lastArrival.starts_at)}–${timeLabel(lastArrival.ends_at)}` : 'unavailable'}; Open Play closes at {timeLabel(privateClosing)}.</> : specialClosing ? <>The last arrival window on this date is {lastArrival ? `${timeLabel(lastArrival.starts_at)}–${timeLabel(lastArrival.ends_at)}` : 'unavailable'}; Open Play closes at {openPlayClosingLabel(currentSlots[0].starts_at)}.</> : <>The last arrival window is 4–5 PM; we close at 6 PM.</>} Reservations are highly recommended on weekends because capacity is limited; walk-ins are welcome when space allows.</p>
      {selected?.booking_notice && <p className={styles.notice} role="status"><strong>{selected.booking_notice}</strong></p>}
      {selected && privateClosing && Date.parse(selected.ends_at) > Date.parse(privateClosing) - 7200000 && <p className={styles.notice} role="status"><strong>A private party starts at {timeLabel(privateClosing)}, so Open Play ends then. Does this shorter visit work for your family? You’ll confirm before reserving.</strong></p>}
      {selected && !privateClosing && isLastOpenPlayArrival(selected) && <p className={styles.notice} role="status"><strong>{lastOpenPlayArrivalNotice(selected)}</strong></p>}
      {selected?.has_shared_party && <p className={styles.notice} role="status"><strong>{SHARED_PARTY_NOTICE}</strong> You’ll confirm before reserving.</p>}
      {selected ? <><Link className={styles.primary} href={`/login?next=${encodeURIComponent(`/landing/open-play?slot=${selected.id}`)}`}>Continue to reserve →</Link><p className={styles.small}>Sign in or create a free account to save this arrival window. No membership needed. Your spot is confirmed after you finish reserving.</p></> : <p className={styles.small}>Browse freely, then choose an arrival time. You’ll sign in or create a free account when you’re ready to reserve.</p>}
    </div>
  </section>;
}
