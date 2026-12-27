import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {loadModule} from './helpers/class-preregistration-harness.mjs';

test('an entire year is indexed once per calendar render instead of reformatted for every day cell', () => {
  let formats = 0;
  class CountingDate extends Date {
    toLocaleDateString(...args) { formats++; return super.toLocaleDateString(...args); }
  }
  const countingIntl = { DateTimeFormat: function(...args) {
    const formatter = new Intl.DateTimeFormat(...args);
    return { format(date) { formats++; return formatter.format(date); } };
  } };
  const slots = [];
  for (let day = new Date('2027-01-01T12:00:00Z'); day.getUTCFullYear() === 2027; day.setUTCDate(day.getUTCDate()+1)) {
    for (let hour = 14; hour < 22; hour++) {
      const date = day.toISOString().slice(0,10);
      slots.push({ id: `${date}-${hour}`, starts_at: `${date}T${hour}:00:00Z`, ends_at: `${date}T${hour+1}:00:00Z`, remaining_children: 6, capacity_children: 6, is_closed: false, is_full: false });
    }
  }
  const policy = loadModule('src/lib/open-play-reservations.ts');
  const Calendar = loadModule('src/components/soft-opening/PublicOpenPlayCalendar.tsx', {
    '@/lib/open-play-reservations': policy, react: React, 'next/link': 'a', './public-open-play.module.css': {},
  }, { React, Date: CountingDate, Intl: countingIntl }).default;
  const html = renderToStaticMarkup(React.createElement(Calendar, { slots }));
  assert.match(html, /January 2027/);
  assert.match(html, /9 AM/);
  assert(formats < slots.length + 80, `Expected one date conversion per arrival, observed ${formats} for ${slots.length} arrivals`);
});
