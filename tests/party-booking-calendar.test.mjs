import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadModule } from './helpers/class-preregistration-harness.mjs';
const config = loadModule('src/lib/party-config.ts');
const calendar = loadModule('src/lib/party-calendar.ts', { '@/lib/party-config': config });

test('month grid stays Sunday through Saturday across leap years and year changes', () => {
  const days = calendar.partyCalendarDays('2028-02');
  assert.equal(days.length % 7, 0); assert.ok(days.includes('2028-02-29'));
  assert.equal(new Date(days[0]).getUTCDay(), 0); assert.equal(new Date(days.at(-1)).getUTCDay(), 6);
  assert.equal(calendar.shiftPartyMonth('2026-12', 1), '2027-01');
  assert.equal(calendar.shiftPartyMonth('2027-01', -1), '2026-12');
});

test('selected date uses Eastern party dates and orders parties by time', () => {
  const items = [{ start_time: '2027-01-24T01:00:00Z' }, { start_time: '2027-01-23T15:00:00Z' }, { start_time: '2027-01-23T01:00:00Z' }];
  assert.deepEqual(Array.from(calendar.partiesOnDate(items, '2027-01-23')), [items[1], items[0]]);
});

test('calendar labels distinguish cancelled duplicates from active parties and render navigation and date selection', () => {
  const Calendar = loadModule('src/components/staff/PartyBookingCalendar.tsx', {
    react: React, '@/lib/party-config': config, '@/lib/party-calendar': calendar, './party-booking-calendar.module.css': {},
  }, { React }).default;
  const html = renderToStaticMarkup(React.createElement(Calendar, { date: '2027-01-23', onDateChange() {}, items: [
    { id: 'paid', start_time: '2027-01-23T15:00:00Z', status: 'confirmed', birthday_child_name: 'Syrus', household_name: 'Leon' },
    { id: 'empty', start_time: '2027-01-23T15:00:00Z', status: 'cancelled', birthday_child_name: 'Syrus', household_name: 'Leon' },
  ] }));
  assert.match(html, /Saturday, January 23, 2027, 1 party, 1 cancelled/);
  assert.match(html, /aria-pressed="true"/); assert.match(html, /10:00 AM/); assert.match(html, /Syrus/);
  assert.match(html, /Previous month/); assert.match(html, /Next month/); assert.match(html, /All bookings/);
});
