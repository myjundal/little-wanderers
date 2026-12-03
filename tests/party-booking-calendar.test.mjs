import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadModule } from './helpers/class-preregistration-harness.mjs';
const config = loadModule('src/lib/party-config.ts');
const calendar = loadModule('src/lib/party-calendar.ts', { '@/lib/party-config': config });

test('month grid contains Friday–Sunday weekends across leap years and year changes', () => {
  const days = calendar.partyCalendarDays('2020-02');
  assert.equal(days.length % 3, 0); assert.ok(days.includes('2020-02-29'));
  assert.ok(days.every(day => [5, 6, 0].includes(new Date(day).getUTCDay())));
  assert.equal(new Date(days[0]).getUTCDay(), 5); assert.equal(new Date(days.at(-1)).getUTCDay(), 0);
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

 test('weekend shortcut uses Eastern dates and advances weekdays to Friday', () => {
  for (const [now, expected] of [
    ['2026-12-03T18:00:00Z', '2026-12-04'],
    ['2026-12-05T02:00:00Z', '2026-12-04'],
    ['2026-12-05T18:00:00Z', '2026-12-05'],
    ['2026-12-06T18:00:00Z', '2026-12-06'],
    ['2026-12-07T18:00:00Z', '2026-12-11'],
    ['2026-12-31T18:00:00Z', '2027-01-01'],
  ]) assert.equal(calendar.currentPartyWeekend(new Date(now)), expected);
  assert.equal(calendar.partyCalendarDays('2026-12')[0], '2026-12-04');
  const november = calendar.partyCalendarDays('2026-11');
  assert.deepEqual(Array.from(november.slice(0, 3)), ['2026-10-30', '2026-10-31', '2026-11-01']);
});
