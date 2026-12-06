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
    { id: 'paid', start_time: '2027-01-23T15:00:00Z', end_time: '2027-01-23T18:00:00Z', is_private: false, status: 'confirmed', birthday_child_name: 'Syrus', household_name: 'Leon' },
    { id: 'empty', start_time: '2027-01-23T15:00:00Z', end_time: '2027-01-23T18:00:00Z', is_private: false, status: 'cancelled', birthday_child_name: 'Syrus', household_name: 'Leon' },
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

 test('owner calendar includes booked weekdays, keeps both party pill types visible and selects the exact booking', () => {
  const selected = [], dates = [];
  const styles = { pill: 'party-pill', privatePill: 'private-pill' };
  const react = { ...React, useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}] };
  const Calendar = loadModule('src/components/staff/PartyBookingCalendar.tsx', {
    react, '@/lib/party-config': config, '@/lib/party-calendar': calendar, './party-booking-calendar.module.css': styles,
  }, { React: react }).default;
  const items = [
    { id: 'regular', start_time: '2027-01-23T15:00:00Z', end_time: '2027-01-23T18:00:00Z', is_private: false, status: 'confirmed', birthday_child_name: 'Morning child', household_name: 'Morning family' },
    { id: 'private', start_time: '2027-01-23T20:00:00Z', end_time: '2027-01-23T23:00:00Z', is_private: true, status: 'confirmed', birthday_child_name: 'Private child', household_name: 'Private family' },
    { id: 'request', start_time: '2027-01-24T20:00:00Z', end_time: '2027-01-24T23:00:00Z', is_private: false, status: 'pending', birthday_child_name: null, household_name: 'Request family' },
    { id: 'weekday', start_time: '2027-01-25T20:00:00Z', end_time: '2027-01-25T23:00:00Z', is_private: true, status: 'confirmed', birthday_child_name: 'Weekday', household_name: 'Weekday family' },
  ];
  const tree = Calendar({ items, date: '2027-01-23', onDateChange: date => dates.push(date), onPartySelect: (id, date) => selected.push([id, date]) });
  const nodes = []; const visit = node => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!React.isValidElement(node)) return;
    nodes.push(node); visit(node.props.children);
  }; visit(tree);
  const dayNodes = nodes.filter(n => n.props['data-party-date']);
  assert.ok(dayNodes.some(n => n.props['data-party-date'] === '2027-01-25'));
  assert.equal(dayNodes.filter(n => ![5,6,0].includes(new Date(n.props['data-party-date']).getUTCDay())).length, 1);
  const pills = nodes.filter(n => n.props['data-party-id']);
  assert.deepEqual(pills.map(n => n.props['data-party-id']), ['regular', 'private', 'request', 'weekday']);
  assert.equal(pills[0].props.className.trim(), 'party-pill');
  assert.match(pills[1].props.className, /private-pill/);
  assert.match(pills[1].props['aria-label'], /3:00 PM.*Private child.*Private/);
  assert.match(pills[2].props['aria-label'], /Request/);
  pills[1].props.onClick(); assert.deepEqual(selected, [['private', '2027-01-23']]); assert.deepEqual(dates, []);
  nodes.find(n => n.props['aria-label']?.startsWith('Sunday, January 24')).props.onClick();
  assert.deepEqual(dates, ['2027-01-24']);
  const html = renderToStaticMarkup(tree);
  assert.match(html, /Friday through Sunday/); assert.match(html, /Weekday party bookings/); assert.match(html, /data-party-id="weekday"/);
  pills[3].props.onClick(); assert.deepEqual(selected.at(-1), ['weekday', '2027-01-25']);
  const containsButton = node => Array.isArray(node) ? node.some(containsButton)
    : React.isValidElement(node) && (node.type === 'button' || containsButton(node.props.children));
  for (const button of nodes.filter(n => n.type === 'button')) assert.equal(containsButton(button.props.children), false);
});


test('MLK Day booking appears on its Eastern date and does not add unbooked weekdays', () => {
  const Calendar = loadModule('src/components/staff/PartyBookingCalendar.tsx', {
    react: React, '@/lib/party-config': config, '@/lib/party-calendar': calendar, './party-booking-calendar.module.css': {},
  }, { React }).default;
  const html = renderToStaticMarkup(React.createElement(Calendar, { date: '2027-01-18', onDateChange() {}, items: [
    { id: 'holiday', start_time: '2027-01-18T20:00:00Z', end_time: '2027-01-18T23:00:00Z', is_private: false, status: 'confirmed', birthday_child_name: 'Holiday child', household_name: 'Holiday family' },
    { id: 'late', start_time: '2027-01-19T01:00:00Z', end_time: '2027-01-19T02:00:00Z', is_private: false, status: 'confirmed', birthday_child_name: 'Late child', household_name: 'Late family' },
    { id: 'other-month', start_time: '2027-02-01T20:00:00Z', end_time: '2027-02-01T23:00:00Z', is_private: false, status: 'confirmed', birthday_child_name: 'Other month', household_name: 'Other family' },
  ] }));
  assert.match(html, /Monday, January 18, 2027, 2 parties/);
  assert.match(html, /3:00 PM.*Holiday child/);
  assert.match(html, /data-party-id="holiday"/);
  assert.match(html, /data-party-date="2027-01-18" data-selected="true"/);
  assert.doesNotMatch(html, /data-party-date="2027-01-19"/);
  assert.doesNotMatch(html, /data-party-id="other-month"/);
});
