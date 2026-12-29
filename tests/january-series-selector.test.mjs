import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadModule, classConfig } from './helpers/class-preregistration-harness.mjs';

const { JANUARY_CLASS_PROGRAMS: programs } = loadModule('src/lib/january-class-programs.ts');
const { default: Booking } = loadModule('src/components/classes/ClassDateBooking.tsx', {
  react: React,
  '@/lib/class-config': classConfig,
  '@/lib/january-class-programs': { JANUARY_CLASS_PROGRAMS: programs },
  '@/lib/january-ballet': loadModule('src/lib/january-ballet.ts'),
  '@/lib/public-classes': { classSessionTheme: () => null },
  '@/components/waivers/BookingWaiverNextStep': () => null,
  './class-registration.module.css': {},
}, { React });

function render(fullId = '') {
  const classes = programs.flatMap(program => program.sessions.map(row => ({
    ...row, title: program.title, end_time: new Date(Date.parse(row.start_time) + 30*60000).toISOString(),
    price_cents: program.series_cents / program.sessions.length, seats_left: row.id === fullId ? 0 : 8, schedule_label: null,
  })));
  return renderToStaticMarkup(React.createElement(Booking, {
    classes, registrations: [], selectedChildId: 'selected-child', authenticated: false,
    resolveChild: async () => ({id:'selected-child'}), onPaid() {}, onRestoreChild() {},
  }));
}

test('all four released programs show a full-series option alongside individual drop-in dates', () => {
  const html = render();
  assert.equal((html.match(/Select 4-class series/g) ?? []).length, 3);
  assert.match(html, /Select 3-class series · \$75\.00/);
  assert.match(html, /Select 4-class series · \$100\.00/);
  assert.equal((html.match(/Or choose individual drop-in dates below/g) ?? []).length, 4);
});

test('one full Spanish occurrence disables the series option rather than silently selecting a partial series', () => {
  const spanish = programs.find(program => program.sessions.length === 3);
  const html = render(spanish.sessions[0].id);
  assert.match(html, /<button[^>]*disabled=""[^>]*>Select 3-class series · \$75\.00<\/button>/);
  assert.match(html, /Full series unavailable for this child; choose available drop-in dates below/);
});
