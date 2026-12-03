'use client';

import { useState } from 'react';
import { getPartyDateKey, PARTY_TIME_ZONE } from '@/lib/party-config';
import { currentPartyWeekend, partiesOnDate, partyCalendarDays, shiftPartyMonth } from '@/lib/party-calendar';
import styles from './party-booking-calendar.module.css';

type CalendarParty = { id: string; start_time: string; end_time: string; status: string; is_private: boolean; birthday_child_name: string | null; household_name: string };
const weekdays = ['Fri', 'Sat', 'Sun'];
const dateLabel = (date: string, options: Intl.DateTimeFormatOptions) => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: PARTY_TIME_ZONE, ...options });
const partyTime = (value: string) => new Date(value).toLocaleTimeString('en-US', { timeZone: PARTY_TIME_ZONE, hour: 'numeric', minute: '2-digit' });

export default function PartyBookingCalendar({ items, date, onDateChange, onPartySelect }: {
  items: CalendarParty[]; date: string | null; onDateChange: (date: string | null) => void;
  onPartySelect?: (id: string, date: string) => void;
}) {
  const today = getPartyDateKey(new Date());
  const weekend = currentPartyWeekend();
  const [month, setMonth] = useState(() => (date ?? weekend).slice(0, 7));
  const chooseDate = (day: string) => { setMonth(day.slice(0, 7)); onDateChange(day); };
  return <section className={styles.calendar} aria-label="Party booking calendar">
    <div className={styles.toolbar}>
      <div><h2>{dateLabel(`${month}-01`, { month: 'long', year: 'numeric' })}</h2><p>Friday–Sunday · Choose a date or party · Eastern Time</p></div>
      <div className={styles.controls}>
        <button type="button" aria-label="Previous month" onClick={() => setMonth(shiftPartyMonth(month, -1))}>‹</button>
        <button type="button" onClick={() => { setMonth(weekend.slice(0, 7)); onDateChange(weekend); }}>This weekend</button>
        <button type="button" aria-label="Next month" onClick={() => setMonth(shiftPartyMonth(month, 1))}>›</button>
        <button type="button" aria-pressed={date === null} onClick={() => onDateChange(null)}>All bookings</button>
      </div>
    </div>
    <div className={styles.legend} aria-label="Party types"><span className={styles.pill}>Party</span><span className={`${styles.pill} ${styles.privatePill}`}>Private</span><span>Requests are marked “Request”.</span></div>
    <div className={styles.grid} aria-label="Friday through Sunday">
      {weekdays.map(day => <div className={styles.weekday} key={day}>{day}</div>)}
      {partyCalendarDays(month).map(day => {
        const parties = partiesOnDate(items, day);
        const active = parties.filter(item => item.status !== 'cancelled');
        const cancelled = parties.length - active.length;
        const label = `${dateLabel(day, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}, ${active.length} ${active.length === 1 ? 'party' : 'parties'}${cancelled ? `, ${cancelled} cancelled` : ''}`;
        return <div key={day} data-party-date={day} data-selected={date === day} className={`${styles.day} ${day.slice(0, 7) !== month ? styles.outside : ''}`}>
          <button type="button" className={styles.dayButton} aria-label={label} aria-pressed={date === day} aria-current={day === today ? 'date' : undefined} onClick={() => chooseDate(day)}>
            <span className={styles.number}>{Number(day.slice(-2))}</span>
            {active.length > 0 && <span className={styles.count}>{active.length} {active.length === 1 ? 'party' : 'parties'}</span>}
          </button>
          <div className={styles.pills}>
            {active.map(item => {
              const name = item.birthday_child_name || item.household_name;
              const type = item.is_private ? 'Private' : 'Party';
              const request = item.status === 'pending' ? ' · Request' : '';
              return <button type="button" key={item.id} data-party-id={item.id} data-private={item.is_private} className={`${styles.pill} ${item.is_private ? styles.privatePill : ''}`} title={`${partyTime(item.start_time)}–${partyTime(item.end_time)} · ${name} · ${type}${request}`} aria-label={`${partyTime(item.start_time)} · ${name} · ${type}${request}`} onClick={() => {
                setMonth(day.slice(0, 7));
                if (onPartySelect) onPartySelect(item.id, day); else onDateChange(day);
              }}><span className={styles.pillTime}>{partyTime(item.start_time)} · {type}{request}</span><span className={styles.pillName}>{name}</span></button>;
            })}
          </div>
          {cancelled > 0 && <span className={styles.cancelled}>{cancelled} cancelled</span>}
        </div>;
      })}
    </div>
    <p className={styles.selection} role="status">{date ? `Parties for ${dateLabel(date, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}` : 'Showing all bookings'} — confirmed parties and requests are listed below.</p>
  </section>;
}
