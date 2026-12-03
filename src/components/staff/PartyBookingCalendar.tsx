'use client';

import { useState } from 'react';
import { getPartyDateKey, PARTY_TIME_ZONE } from '@/lib/party-config';
import { currentPartyWeekend, partiesOnDate, partyCalendarDays, shiftPartyMonth } from '@/lib/party-calendar';
import styles from './party-booking-calendar.module.css';

type CalendarParty = { id: string; start_time: string; status: string; birthday_child_name: string | null; household_name: string };
const weekdays = ['Fri', 'Sat', 'Sun'];
const dateLabel = (date: string, options: Intl.DateTimeFormatOptions) => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: PARTY_TIME_ZONE, ...options });

export default function PartyBookingCalendar({ items, date, onDateChange }: { items: CalendarParty[]; date: string | null; onDateChange: (date: string | null) => void }) {
  const today = getPartyDateKey(new Date());
  const weekend = currentPartyWeekend();
  const [month, setMonth] = useState(() => (date ?? weekend).slice(0, 7));
  return <section className={styles.calendar} aria-label="Party booking calendar">
    <div className={styles.toolbar}>
      <div><h2>{dateLabel(`${month}-01`, { month: 'long', year: 'numeric' })}</h2><p>Friday–Sunday · Choose a date to see its parties · Eastern Time</p></div>
      <div className={styles.controls}>
        <button type="button" aria-label="Previous month" onClick={() => setMonth(shiftPartyMonth(month, -1))}>‹</button>
        <button type="button" onClick={() => { setMonth(weekend.slice(0, 7)); onDateChange(weekend); }}>This weekend</button>
        <button type="button" aria-label="Next month" onClick={() => setMonth(shiftPartyMonth(month, 1))}>›</button>
        <button type="button" aria-pressed={date === null} onClick={() => onDateChange(null)}>All bookings</button>
      </div>
    </div>
    <div className={styles.grid}>
      {weekdays.map(day => <div className={styles.weekday} key={day}>{day}</div>)}
      {partyCalendarDays(month).map(day => {
        const parties = partiesOnDate(items, day);
        const active = parties.filter(item => item.status !== 'cancelled');
        const cancelled = parties.length - active.length;
        const label = `${dateLabel(day, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}, ${active.length} ${active.length === 1 ? 'party' : 'parties'}${cancelled ? `, ${cancelled} cancelled` : ''}`;
        return <button key={day} type="button" className={`${styles.day} ${day.slice(0, 7) !== month ? styles.outside : ''}`} aria-label={label} aria-pressed={date === day} aria-current={day === today ? 'date' : undefined} onClick={() => { setMonth(day.slice(0, 7)); onDateChange(day); }}>
          <span className={styles.number}>{Number(day.slice(-2))}</span>
          {active.length > 0 && <span className={styles.count}>{active.length} {active.length === 1 ? 'party' : 'parties'}</span>}
          {active.slice(0, 2).map(item => <span className={styles.preview} key={item.id}>{new Date(item.start_time).toLocaleTimeString('en-US', { timeZone: PARTY_TIME_ZONE, hour: 'numeric', minute: '2-digit' })} · {item.birthday_child_name || item.household_name}</span>)}
          {active.length > 2 && <span className={styles.preview}>+{active.length - 2} more</span>}
          {cancelled > 0 && <span className={styles.cancelled}>{cancelled} cancelled</span>}
        </button>;
      })}
    </div>
    <p className={styles.selection} role="status">{date ? `Parties for ${dateLabel(date, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}` : 'Showing all bookings'} — confirmed parties and requests are listed below.</p>
  </section>;
}
