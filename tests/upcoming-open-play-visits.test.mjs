import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadModule } from './helpers/class-preregistration-harness.mjs';
const policy = loadModule('src/lib/open-play-reservations.ts');
const privateParty = loadModule('src/lib/private-party-open-play.ts', { '@/lib/party-config': loadModule('src/lib/party-config.ts') });
const slot = (id, start, patch = {}) => ({ id, starts_at: start, ends_at: new Date(Date.parse(start) + 3600000).toISOString(), remaining_children: 6, capacity_children: 6, is_closed: false, is_full: false, ...patch });
const original = slot('original', '2026-12-26T14:00:00Z');
const target = slot('target', '2026-12-27T15:00:00Z');
function harness() {
  const data = { ok: true, contact_email: '', slots: [original, target, slot('full', target.starts_at, { is_full: true }), slot('closed', target.starts_at, { is_closed: true }), slot('small', target.starts_at, { remaining_children: 0 }), slot('adults-full', target.starts_at, { remaining_total: 1 })], reservations: [{ id: 'visit', slot_id: original.id, slot: original, status: 'reserved', contact_email: '', child_count: 1, adult_count: 2, payment_status: 'paid', payment_choice: 'now', amount_cents: 1600 }] };
  const state = [null, 'visit', '2026-12-27', '', false, false, '', '', {}, false]; let index = 0;
  const Clock = class extends Date { constructor(...args) { super(...(args.length ? args : ['2026-12-05T14:00:00Z'])); } static now() { return Date.parse('2026-12-05T14:00:00Z'); } };
  const Component = loadModule('src/components/soft-opening/UpcomingOpenPlayVisits.tsx', { react: { ...React, useCallback: fn => fn, useEffect() {}, useState(initial) { const i = index++; if (!(i in state)) state[i] = initial; return [state[i], value => { state[i] = typeof value === 'function' ? value(state[i]) : value; }]; } }, 'next/link': 'a', './soft-opening.module.css': {}, '@/lib/open-play-reservations': policy, '@/lib/private-party-open-play': privateParty }, { React, Intl, Date: Clock }).default;
  return { data, state, render: () => { index = 0; return Component({ data, preview: true }); } };
}
function nodes(tree) { const all = []; function walk(n) { if (Array.isArray(n)) return n.forEach(walk); if (!React.isValidElement(n)) return; all.push(n); walk(n.props.children); } walk(tree); return all; }

test('dashboard paid reservation can change without cancellation and missing reminder contact is editable', () => {
  const h = harness(); const tree = h.render(); const html = renderToStaticMarkup(tree);
  assert.match(html, /Saturday, December 26/); assert.match(html, /9:00 AM–10:00 AM/);
  assert.match(html, /Paid online/); assert.match(html, /Change reservation/); assert.match(html, /keeps your payment/);
  assert.doesNotMatch(html, /Cancel reservation/); assert.match(html, /No reminder email is saved/);
  assert.equal(nodes(tree).filter(n => n.type === 'input' && n.props.type === 'email').length, 1);
  const options = nodes(tree).find(n => n.props.id === 'visit-time-visit').props.children.flat().filter(n => React.isValidElement(n)).map(n => n.props.value);
  assert.deepEqual(options, ['', 'target']);
});

test('rescheduling uses explicit save, date changes reset selected time, and early closing needs acknowledgment', () => {
  const h = harness(); let tree = h.render();
  assert.equal(nodes(tree).find(n => n.type === 'button' && n.props.children === 'Save new date & time').props.disabled, true);
  nodes(tree).find(n => n.props.id === 'visit-time-visit').props.onChange({ target: { value: 'target' } });
  tree = h.render(); assert.equal(nodes(tree).find(n => n.type === 'button' && n.props.children === 'Save new date & time').props.disabled, false);
  nodes(tree).find(n => n.props.id === 'visit-date-visit').props.onChange({ target: { value: '2026-12-28' } });
  assert.equal(h.state[3], '');
  h.data.slots = [original, slot('target', '2026-12-27T19:00:00Z')];
  h.data.private_party_days = [{ date: '2026-12-27', starts_at: '2026-12-27T21:00:00Z', ends_at: '2026-12-27T23:00:00Z' }];
  h.state[2] = '2026-12-27'; h.state[3] = 'target'; tree = h.render();
  assert.match(renderToStaticMarkup(tree), /finishing our visit by 4:00 PM works for us/);
  assert.equal(nodes(tree).find(n => n.type === 'button' && n.props.children === 'Save new date & time').props.disabled, true);
  nodes(tree).find(n => n.type === 'input' && n.props.type === 'checkbox').props.onChange({ target: { checked: true } });
  tree = h.render(); assert.equal(nodes(tree).find(n => n.type === 'button' && n.props.children === 'Save new date & time').props.disabled, false);
});
