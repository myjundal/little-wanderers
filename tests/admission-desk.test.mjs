import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { loadModule } from './helpers/class-preregistration-harness.mjs';
import { loadSquareModules } from './helpers/admission-pos-harness.mjs';

const family = { id: '10000000-0000-4000-8000-000000000001', name: 'Older Family', email: 'parent@example.test', phone: '5551234567' };
const people = [{ id: 'child', household_id: family.id, first_name: 'Sam', last_name: 'Family', role: 'child' }, { id: 'parent', household_id: family.id, first_name: 'Alex', last_name: 'Family', role: 'adult' }];
const deskFamily = { ...family, people, waiver_status: 'completed', reservations: [] };
const booking = { id: 'booking', household_id: family.id, status: 'reserved', child_count: 1, adult_count: 1, slot: [{ label: 'Open Play', starts_at: '2026-10-29T14:00:00Z', ends_at: '2026-10-29T16:00:00Z' }] };

function apiHarness({ allowed = true, failTable = '', many = false, aliases = [], householdRows = [family], peopleRows = people, reservationRows = [booking], arrivalRows = [] } = {}) {
  const calls = [];
  const admin = { from(table) {
    const filters = [];
    let fields;
    const q = {
      select(value) { fields = value; return q; },
      then(resolve) {
        calls.push({ table, fields, filters });
        let data = table === 'staff_family_search_aliases' ? aliases : table === 'households' ? householdRows : table === 'people' ? peopleRows : table === 'checkins' ? arrivalRows : table === 'waivers' ? [] : reservationRows;
        for (const [op, key, values] of filters) if (op === 'in') data = data.filter(row => values.includes(row[key]));
        for (const [op, key, value] of filters) if (op === 'neq') data = data.filter(row => row[key] !== value);
        if (many && table === 'households' && fields === 'id') data = Array.from({ length: 101 }, () => family);
        resolve({ data, error: table === failTable ? { message: 'Database offline' } : table === 'checkins' && fields.includes('people') ? { code: 'PGRST201', message: 'Ambiguous people relationships: person_id and child_id' } : null });
      },
    };
    for (const method of ['eq', 'neq', 'gte', 'lt', 'or', 'order', 'in', 'limit']) q[method] = (...args) => { filters.push([method, ...args]); return q; };
    return q;
  } };
  const modules = loadSquareModules({ mocks: { '@/lib/authz': { requireStaffContext: async () => allowed ? { ok: true, admin } : { ok: false, response: Response.json({ ok: false }, { status: 403 }) } } } });
  const api = modules.load('src/app/api/admin/admission/desk/route.ts');
  return { calls, get: query => api.GET(new Request(`https://example.test/api/admin/admission/desk${query || ''}`)) };
}

test('desk authenticates staff before any family lookup', async () => {
  const h = apiHarness({ allowed: false });
  assert.equal((await h.get('?q=Sam')).status, 403);
  assert.equal(h.calls.length, 0);
});

test('today list uses Eastern midnight boundaries, excludes cancelled bookings and normalizes joined slots', async () => {
  const h = apiHarness();
  const data = await (await h.get()).json();
  const query = h.calls.find(call => call.table === 'open_play_reservations');
  assert.ok(query.filters.some(([op, key, value]) => op === 'neq' && key === 'status' && value === 'cancelled'));
  const start = query.filters.find(([op]) => op === 'gte')[2];
  const end = query.filters.find(([op]) => op === 'lt')[2];
  assert.equal(new Date(start).toLocaleTimeString('en-US', { timeZone: 'America/New_York' }), '12:00:00 AM');
  assert.equal(new Date(end).toLocaleTimeString('en-US', { timeZone: 'America/New_York' }), '12:00:00 AM');
  const tomorrow = new Date(Date.parse(`${data.date}T12:00:00Z`) + 86400000).toISOString().slice(0, 10);
  assert.equal(new Date(end).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }), tomorrow);
  assert.equal(data.items[0].reservations[0].slot.label, 'Open Play');
  assert.equal(data.items[0].people.length, 2);
});

test('today list also includes walk-in families without a reservation and a search keeps them in the same results', async () => {
  const h = apiHarness({ reservationRows: [], arrivalRows: [{ person_id: 'child' }] });
  assert.equal((await (await h.get()).json()).items[0].id, family.id);
  assert.equal((await (await h.get('?q=Sam')).json()).items[0].id, family.id);
  assert.equal((await (await h.get()).json()).items[0].reservations.length, 0);
  assert.equal(h.calls.find(call => call.table === 'checkins').fields, 'person_id');
  assert.ok(h.calls.some(call => call.table === 'people' && call.filters.some(([op, key, ids]) => op === 'in' && key === 'id' && ids.includes('child'))));
});

test('empty signup placeholders sharing a populated family contact do not duplicate search cards, and remain directly accessible', async () => {
  const placeholder = { ...family, id: '10000000-0000-4000-8000-000000000002', name: 'My Household' };
  const h = apiHarness({ householdRows: [family, placeholder] });
  assert.equal((await (await h.get('?q=parent@example.test')).json()).items.length, 1);
  assert.equal((await (await h.get(`?family=${placeholder.id}`)).json()).items[0].id, placeholder.id);
  const populated = apiHarness({ householdRows: [family, placeholder], peopleRows: [...people, { ...people[1], household_id: placeholder.id }] });
  assert.equal((await (await populated.get('?q=parent@example.test')).json()).items.length, 2);
});

test('search looks up people in database, supports full child/parent names, and does not restrict to recent families', async () => {
  const h = apiHarness();
  assert.equal((await (await h.get('?q=Sam%20Family')).json()).items[0].id, family.id);
  const search = h.calls.find(call => call.table === 'people' && call.fields === 'household_id');
  assert.ok(search.filters.some(([op, value]) => op === 'or' && value.includes('first_name.ilike.*sam*')));
  assert.ok(!search.filters.some(([op]) => op === 'gte'));
  assert.equal((await (await h.get('?q=nonexistent')).json()).items.length, 0);
  assert.equal((await (await apiHarness({ many: true }).get('?q=Sam')).json()).truncated, true);
});

test('desk rejects invalid family ids, strips filter operators, and reports failed reads', async () => {
  const h = apiHarness();
  assert.equal((await h.get('?family=not-a-uuid')).status, 400);
  assert.equal(h.calls.length, 0);
  await h.get('?q=Sam%2Cname.eq.hacked%25*');
  const search = h.calls.find(call => call.table === 'people' && call.fields === 'household_id');
  assert.equal(search.filters.find(([op]) => op === 'or')[1], 'first_name.ilike.*sam*,last_name.ilike.*sam*');
  assert.equal((await apiHarness({ failTable: 'waivers' }).get(`?family=${family.id}`)).status, 503);
});

test('surname search attaches dated bookings only to the booked family, across dates and excluding cancellations', async () => {
  const alondra = { ...family, name: 'Alondra Gardner' };
  const other = { ...family, id: '10000000-0000-4000-8000-000000000002', name: 'Other Gardner' };
  const future = { ...booking, id: 'future', slot: { label: 'Open Play', starts_at: '2026-11-12T00:30:00Z', ends_at: '2026-11-12T02:00:00Z' } };
  const h = apiHarness({ householdRows: [alondra, other], peopleRows: [], reservationRows: [future, { ...booking, id: 'cancelled', household_id: other.id, status: 'cancelled' }, booking] });
  const data = await (await h.get('?q=Gardner')).json();
  assert.equal(data.items.length, 2);
  assert.deepEqual(data.items.find(item => item.id === family.id).reservations.map(row => row.id), ['booking', 'future']);
  assert.deepEqual(data.items.find(item => item.id === other.id).reservations, []);
  const query = h.calls.find(call => call.table === 'open_play_reservations');
  assert.ok(query.filters.some(([op, key, value]) => op === 'neq' && key === 'status' && value === 'cancelled'));
  assert.ok(!query.filters.some(([op]) => op === 'gte' || op === 'lt'));
  assert.equal(data.items[0].reservations[0].slot.starts_at, booking.slot[0].starts_at);
});

test('search and direct family lookup include confirmed alternate-profile bookings once and surface read failures', async () => {
  const alternate = { ...family, id: '10000000-0000-4000-8000-000000000002' };
  const options = { householdRows: [family, alternate], aliases: [{ alias_household_id: alternate.id, canonical_household_id: family.id }], reservationRows: [{ ...booking, household_id: alternate.id }] };
  for (const query of ['?q=Family', `?family=${alternate.id}`]) {
    const data = await (await apiHarness(options).get(query)).json();
    assert.equal(data.items.length, 1);
    assert.equal(data.items[0].id, family.id);
    assert.equal(data.items[0].reservations.length, 1);
  }
  assert.equal((await apiHarness({ failTable: 'open_play_reservations' }).get('?q=Family')).status, 503);
  assert.equal((await apiHarness({ reservationRows: Array.from({ length: 501 }, () => booking) }).get('?q=Family')).status, 503);
});

function uiHarness({ waiver = 'completed', failPerson = '', failRefresh = false, pending = false, pendingCash = false, squareEnabled = true, checkinCode = '', covered = false, initialSearch = '', role = 'owner', verifyFailure = false, deskItems, failCheckout = false, syncStatus = 'pending', holdDesk = false, prepaid = false, homeScreen = false, initialVisits = [], cashFailures = 0, recoverStatus = 'cancelled', recoverFailure = false, confirmationResult = { status: 'confirmed', family_link: 'linked', household_id: family.id } } = {}) {
  const hooks = [], effects = [], requests = [], navigations = [], listeners = {};
  let cursor = 0, tree, visits = initialVisits, timers = [], refreshes = 0, saleOpen = false, holdRead = false, holdSync = false;
  const storage = new Map(), intervals = [], heldReads = [];
  const memo = (factory, deps) => {
    const i = cursor++;
    if (!hooks[i] || !deps || deps.some((value, n) => !Object.is(value, hooks[i].deps?.[n]))) hooks[i] = { value: factory(), deps };
    return hooks[i].value;
  };
  const react = { ...React,
    useState(initial) { const i = cursor++; if (!hooks[i]) hooks[i] = { value: initial }; return [hooks[i].value, value => { hooks[i].value = typeof value === 'function' ? value(hooks[i].value) : value; }]; },
    useRef: value => memo(() => ({ current: value }), []),
    useEffect: (fn, deps) => memo(() => { effects.push(fn); }, deps),
  };
  const fetch = async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : undefined;
    requests.push({ url, body });
    if (url.includes('/desk') && holdDesk) { holdDesk = false; await new Promise(resolve => heldReads.push(resolve)); }
    if (url.includes('/desk')) return Response.json({ ok: true, date: '2026-11-11', items: deskItems ?? [{ ...deskFamily, waiver_status: waiver }] });
    if (url === '/api/admin/admission/confirm') return Response.json({ ok: true, ...confirmationResult });
    if (url === '/api/admin/admission/checkout') {
      if (failCheckout) return Response.json({ ok: false, error: 'Unable to record checkout' }, { status: 409 });
      const checkouts = body.checkin_ids.map(id => ({ id, checked_out: true, checked_out_at: body.checkout_time_unknown ? null : '2026-11-11T17:00:00Z' }));
      visits = visits.map(visit => checkouts.some(row => row.id === visit.id) ? { ...visit, checked_out: true, checked_out_at: checkouts.find(row => row.id === visit.id).checked_out_at } : visit);
      return Response.json({ ok: true, checkouts });
    }
    if (url === '/api/checkin') {
      if (checkinCode) return Response.json({ ok: false, code: checkinCode, error: 'The family waiver must be renewed.' }, { status: 409 });
      const results = [];
      for (const id of body.person_ids ?? [body.person_id]) {
        if (id === failPerson) return Response.json({ ok: false, results, error: 'Birthday required' }, { status: 409 });
        visits.push({ id: `visit-${id}`, person_id: id, household_id: family.id, household_name: family.name, name: id, checked_in_at: '2026-11-11T15:00:00Z', checked_out_at: null, price_cents: !covered && !prepaid && id === 'child' ? 1600 : 0, payment_status: prepaid && id === 'child' ? 'prepaid' : !covered && id === 'child' ? 'due' : 'covered' });
        results.push({ ok: true, person_id: id });
      }
      return Response.json({ ok: true, results });
    }
    if (body?.mode === 'recover') {
      if (recoverFailure) return Response.json({ ok: false, error: 'Square still has a pending payment.' }, { status: 409 });
      saleOpen = false; pending = false;
      visits = visits.map(visit => ['due', 'pending', 'review'].includes(visit.payment_status) ? { ...visit, payment_status: recoverStatus === 'paid' ? 'paid' : 'due' } : visit);
      return Response.json({ ok: true, status: recoverStatus });
    }
    if (body?.mode === 'cash') {
      if (cashFailures-- > 0) return Response.json({ ok: false, error: 'Cash receipt could not be confirmed. Refresh before retrying.' }, { status: 409 });
      visits = visits.map(visit => body.checkin_ids.includes(visit.id) ? { ...visit, payment_status: 'paid', payment_method: 'cash' } : visit);
      saleOpen = false; pendingCash = false; pending = false;
      return Response.json({ ok: true, status: 'paid', payment_method: 'cash' });
    }
    if (body?.mode === 'verify') return Response.json({ ok: !verifyFailure, error: verifyFailure ? 'Receipt pending' : undefined }, { status: verifyFailure ? 409 : 200 });
    if (body?.mode === 'sync') {
      if (holdSync) { holdSync = false; await new Promise(resolve => heldReads.push(resolve)); }
      if (syncStatus === 'paid') { visits = visits.map(visit => ({ ...visit, payment_status: visit.price_cents > 0 ? 'paid' : visit.payment_status })); saleOpen = false; }
      return Response.json({ ok: true, status: syncStatus });
    }
    if (body) { saleOpen = true; return Response.json({ ok: true, id: 'sale', url: 'square-commerce-v1://payment/create?fixture' }); }
    refreshes++;
    if (failRefresh && refreshes > 2) return Response.json({ ok: false, error: 'Connection lost' }, { status: 503 });
    const snapshot = JSON.parse(JSON.stringify({ ok: true, visits, enabled: squareEnabled, pending_sales: (pending || saleOpen || pendingCash) && visits.some(visit => ['due', 'pending', 'review'].includes(visit.payment_status)) ? [{ id: 'sale', cash: pendingCash, checkin_ids: visits.map(visit => visit.id), launched_at: new Date().toISOString() }] : [] }));
    if (holdRead) { holdRead = false; await new Promise(resolve => heldReads.push(resolve)); }
    return Response.json(snapshot);
  };
  const logic = loadModule('src/lib/admission-pos-ui.ts');
  const page = loadModule('src/app/staff/checkin/page.tsx', { react, 'next/link': 'a', '@/components/staff/FamilyWaiverLink': 'family-waiver-link', '@/components/staff/MembershipBadge': 'membership-badge', '@/components/staff/FamilyStaffNotes': 'family-staff-notes', '@/components/staff/FamilyStaffFlags': { default: 'family-flags', useFamilyStaffFlags: () => ({ flags: {}, error: '' }) }, '@/components/staff/FamilyStaffNotesQuickEdit': 'family-card-menu', '@/components/staff/AdmissionVisits': 'admission-visits', '@/components/staff/AdmissionStayStatistics': 'admission-statistics', '@/components/staff/AdmissionHelp': 'admission-help', '@/components/staff/AdmissionEmailInvoice': 'admission-email-invoice', '@/components/staff/StaffToolNav': 'nav', '@/components/staff/StaffDashboard': 'occupancy-controls', '@/components/staff/OpenPlayReservationsAdmin': 'reservations-admin', '@/lib/use-owner-dashboard-access': { useOperatorAccess: () => ({ role }) }, './checkin.module.css': { default: {} }, '@/lib/admission-stays': loadModule('src/lib/admission-stays.ts', { '@/lib/admission-pos-ui': logic }), '@/lib/admission-payment-status': loadModule('src/lib/admission-payment-status.ts'), '@/lib/admission-pos-ui': logic, '@/lib/admission-arrivals': loadSquareModules().load('src/lib/admission-arrivals.ts') }, {
    React, fetch, AbortController, Date: class extends Date { constructor(value) { super(value ?? '2026-11-11T15:00:00Z'); } static now() { return Date.parse('2026-11-11T15:00:00Z'); } },
    document: { visibilityState: 'visible', addEventListener(name, fn) { listeners[name] = fn; }, removeEventListener(name) { delete listeners[name]; } },
    navigator: { userAgent: 'iPad', standalone: homeScreen },
    window: { addEventListener(name, fn) { listeners[name] = fn; }, removeEventListener(name) { delete listeners[name]; }, location: { search: initialSearch, href: `https://example.test/staff/checkin${initialSearch}`, assign(url) { navigations.push(url); }, replace(url) { navigations.push(url); } }, history: { replaceState() {} }, setTimeout(fn) { timers.push(fn); return timers.length; }, clearTimeout() {}, setInterval(fn, ms) { intervals.push({ fn, ms }); return intervals.length; }, clearInterval() {}, sessionStorage: { setItem(key, value) { storage.set(key, value); }, getItem(key) { return storage.get(key) ?? (key === 'admission-family' ? family.id : null); }, removeItem(key) { storage.delete(key); } } },
  }).default;
  const render = () => { cursor = 0; tree = page(); return tree; };
  async function flush() {
    for (let i = 0; i < 8; i++) {
      render();
      for (const effect of effects.splice(0)) effect();
      for (const fn of timers.splice(0)) await fn();
      await new Promise(resolve => setImmediate(resolve));
    }
    render();
  }
  const nodes = () => { const all = []; const walk = node => { if (Array.isArray(node)) return node.forEach(walk); if (!node || typeof node !== 'object') return; all.push(node); walk(node.props?.children); }; walk(tree); return all; };
  const label = node => { if (Array.isArray(node)) return node.map(label).join(''); if (node == null || typeof node === 'boolean') return ''; if (typeof node !== 'object') return String(node); return label(node.props?.children); };
  const button = text => nodes().find(node => node.type === 'button' && (node.props['aria-label'] ?? label(node)).includes(text));
  return { render, flush, nodes, button, requests, text: () => label(tree), visits: () => visits, navigations, intervals, resume: () => listeners.focus(), visible: () => listeners.visibilitychange(), poll: () => intervals.find(timer => timer.ms === 15000)?.fn(), holdNextDesk: () => { holdDesk = true; }, holdNextSync: () => { holdSync = true; }, holdNextRead: () => { holdRead = true; }, releaseReads: () => { for (const resolve of heldReads.splice(0)) resolve(); }, setSyncStatus: value => { syncStatus = value; }, setWaiver: value => { waiver = value; } };
}

async function choose(h) { await h.flush(); await h.button('Choose family').props.onClick(); await h.flush(); }

test('child names include completed ages and follow the selected visit date across a birthday', async () => {
  const h = uiHarness({ deskItems: [{ ...deskFamily, people: [
    { ...people[0], birthdate: '2024-11-11' },
    { ...people[0], id: 'baby', first_name: 'Baby', birthdate: '2026-05-01' },
    { ...people[0], id: 'unknown', first_name: 'Unknown', birthdate: null },
    { ...people[1], birthdate: '1990-01-01' },
  ] }] });
  await h.flush();
  assert.ok(h.text().includes('Sam Family(2), Baby Family(0), Unknown Family, Alex Family'));
  h.button('Previous day').props.onClick(); await h.flush();
  assert.ok(h.text().includes('Sam Family(1), Baby Family(0), Unknown Family, Alex Family'));
  h.button('Next day').props.onClick(); await h.flush();
  assert.ok(h.text().includes('Sam Family(2), Baby Family(0), Unknown Family, Alex Family'));
});

test('family search cards show reservation date and time in Eastern time and identify families without bookings', async () => {
  const h = uiHarness({ deskItems: [
    { ...deskFamily, name: 'Alondra Gardner', reservations: [{ ...booking, slot: { label: 'Open Play', starts_at: '2026-11-12T00:30:00Z', ends_at: '2026-11-12T02:00:00Z' } }] },
    { ...deskFamily, id: 'other', name: 'Other Gardner' },
  ] });
  await h.flush();
  h.nodes().find(node => node.props?.id === 'family-search').props.onChange({ target: { value: 'Gardner' } });
  await h.flush();
  assert.ok(h.text().includes('Open Play reservation · Wed, Nov 11, 2026'));
  assert.ok(h.text().includes('7:30 PM–9:00 PM ET'));
  assert.equal(h.text().split('Open Play reservation ·').length - 1, 1);
  assert.ok(h.text().includes('No Open Play reservations'));
  assert.equal(h.requests.filter(request => request.url === '/api/checkin').length, 0);
});

test('live occupancy stays beside check-in and payment without losing selected visitors', async () => {
  const h = uiHarness(); await choose(h);
  h.button('Select everyone remaining').props.onClick(); await h.flush();
  assert.equal(h.nodes().find(node => node.type === 'occupancy-controls').props.view, 'occupancy');
  assert.equal(h.button('Occupancy management'), undefined);
  assert.equal(h.requests.filter(request => request.url === '/api/checkin').length, 0);
  assert.equal(h.button('Check in 2').props.disabled, false);
  const before = h.nodes().find(node => node.type === 'occupancy-controls').props.refreshKey;
  await h.button('Check in 2').props.onClick(); await h.flush();
  assert.ok(h.nodes().find(node => node.type === 'occupancy-controls').props.refreshKey > before);
});

test('occupancy links open the integrated workspace directly', async () => {
  const h = uiHarness({ initialSearch: '?view=occupancy' }); await h.flush();
  assert.equal(h.nodes().find(node => node.type === 'occupancy-controls').props.view, 'occupancy');
});

test('name-based UI checks in selected visitors manually, skips covered charges and sends one server-total family payment', async () => {
  const h = uiHarness(); await h.flush();
  h.nodes().find(node => node.props?.id === 'family-search').props.onChange({ target: { value: 'Family' } });
  await choose(h);
  h.button('Select everyone remaining').props.onClick(); await h.flush();
  assert.equal(h.button('Check in 2').props.disabled, false);
  await h.button('Check in 2').props.onClick(); await h.flush();
  const entries = h.requests.filter(request => request.url === '/api/checkin');
  assert.deepEqual(entries.map(request => request.body), [{ person_ids: ['child', 'parent'], source: 'staff_manual' }]);
  assert.ok(h.text().includes('Total due: $16.00'));
  assert.equal(h.nodes().find(node => node.props?.id === 'family-search').props.value, '');
  assert.ok(h.text().includes('Today’s reservations & visitors'));
  assert.ok(h.requests.some(request => request.url === '/api/admin/admission/desk?q=&date=2026-11-11'));
  assert.equal(h.nodes().filter(node => node.type === 'input' && node.props.type === 'checkbox' && node.props.disabled).length, 2);
  assert.ok(h.nodes().some(node => node.type === 'dialog'));
  assert.equal(h.navigations.length, 0);
  await h.button('Continue to Square').props.onClick(); await h.flush();
  assert.equal(h.navigations.length, 1);
  assert.ok(!h.nodes().some(node => node.type === 'dialog'));
  assert.deepEqual(h.requests.find(request => request.body?.checkin_ids).body.checkin_ids, ['visit-child']);
});

test('waiver blocks entry and partial check-in failure keeps successful records visible for retry', async () => {
  const unsigned = uiHarness({ waiver: 'required' }); await choose(unsigned);
  unsigned.button('Select everyone remaining').props.onClick(); await unsigned.flush();
  const blocked = unsigned.button('Waiver required before check-in');
  assert.equal(blocked.props.disabled, true);
  assert.equal(blocked.props.style.cursor, 'not-allowed');
  assert.equal(blocked.props['aria-describedby'], 'checkin-block-reason');
  assert.ok(unsigned.text().includes('Check-in blocked — family waiver needed'));
  assert.equal(unsigned.requests.filter(request => request.url === '/api/checkin').length, 0);
  const h = uiHarness({ failPerson: 'parent' }); await choose(h);
  h.button('Select everyone remaining').props.onClick(); await h.flush();
  await h.button('Check in 2').props.onClick(); await h.flush();
  assert.equal(h.visits().length, 1);
  assert.ok(h.text().includes('Birthday required'));
  assert.ok(!h.button('Continue to Square') || h.button('Continue to Square').props.disabled);
});

test('failed payment-status refresh and pending Square checkout disable further entry/payment', async () => {
  for (const options of [{ failRefresh: true }, { pending: true }]) {
    const h = uiHarness(options); await choose(h);
    h.button('Select everyone remaining').props.onClick(); await h.flush();
    await h.button('Check in 2').props.onClick(); await h.flush();
    assert.ok(!h.button('Pay $16.00') || h.button('Pay $16.00').props.disabled);
    assert.equal(h.button('Select everyone remaining').props.disabled, true);
  }
});


test('confirmed alternate profiles produce one family with its children, including alternate email searches and direct links', async () => {
  const alternate = { ...family, id: '10000000-0000-4000-8000-000000000002', email: 'alternate@example.test' };
  const alternateAdult = { ...people[1], id: 'other-parent', household_id: alternate.id };
  const h = apiHarness({ aliases: [{ alias_household_id: alternate.id, canonical_household_id: family.id }], householdRows: [family, alternate], peopleRows: [...people, alternateAdult] });
  for (const query of ['?q=Family', '?q=alternate@example.test', `?family=${alternate.id}`]) {
    const data = await (await h.get(query)).json();
    assert.equal(data.items.length, 1);
    assert.equal(data.items[0].id, family.id);
    assert.deepEqual(data.items[0].people.map(person => person.id), ['child', 'parent']);
  }
});

test('families with identical names remain separate without an explicit confirmed directory link', async () => {
  const unrelated = { ...family, id: '10000000-0000-4000-8000-000000000002', email: 'someone-else@example.test' };
  const h = apiHarness({ householdRows: [family, unrelated], peopleRows: [...people, { ...people[1], id: 'unrelated', household_id: unrelated.id }] });
  const data = await (await h.get('?q=Family')).json();
  assert.equal(data.items.length, 2);
});

test('directory aliases fail visibly on database errors or ambiguous chains', async () => {
  assert.equal((await apiHarness({ failTable: 'staff_family_search_aliases' }).get('?q=Sam')).status, 503);
  const h = apiHarness({ aliases: [{ alias_household_id: family.id, canonical_household_id: 'other' }, { alias_household_id: 'other', canonical_household_id: 'third' }] });
  assert.equal((await h.get('?q=Sam')).status, 503);
});

test('directory link configuration is service-only and preserves both source households', async t => {
  const db = new PGlite(); t.after(() => db.close());
  await db.exec('create role anon; create role authenticated; create role service_role bypassrls; create table households(id uuid primary key);');
  await db.exec(fs.readFileSync('db/migrations/20261029_staff_family_search_aliases.sql', 'utf8'));
  const alternate = '10000000-0000-4000-8000-000000000002';
  await db.query('insert into households values($1),($2)', [family.id, alternate]);
  await db.exec('set role authenticated');
  await assert.rejects(db.query('select * from staff_family_search_aliases'), /permission denied/);
  await assert.rejects(db.query('insert into staff_family_search_aliases values($1,$2,$3,now())', [alternate, family.id, 'Confirmed by family']), /permission denied/);
  await db.exec('reset role; set role service_role');
  await db.query('insert into staff_family_search_aliases(alias_household_id,canonical_household_id,reason) values($1,$2,$3)', [alternate, family.id, 'Confirmed by family']);
  assert.equal((await db.query('select * from staff_family_search_aliases')).rows.length, 1);
  await assert.rejects(db.query('insert into staff_family_search_aliases(alias_household_id,canonical_household_id,reason) values($1,$1,$2)', [family.id, 'Self']), /check constraint/);
  await db.exec('reset role');
  assert.equal((await db.query('select * from households')).rows.length, 2);
});


test('waiver recheck retains selected visitors and enables entry only after a completed waiver is returned', async () => {
  const h = uiHarness({ waiver: 'required' }); await choose(h);
  h.button('Select everyone remaining').props.onClick(); await h.flush();
  await h.button('Recheck waiver').props.onClick(); await h.flush();
  assert.equal(h.button('Waiver required before check-in').props.disabled, true);
  assert.equal(h.nodes().filter(node => node.type === 'input' && node.props.type === 'checkbox' && node.props.checked).length, 2);
  h.setWaiver('completed');
  await h.button('Recheck waiver').props.onClick(); await h.flush();
  assert.equal(h.button('Check in 2').props.disabled, false);
  assert.ok(h.text().includes('Your visitor selection is saved'));
  await h.button('Check in 2').props.onClick(); await h.flush();
  assert.equal(h.visits().length, 2);
});

test('check-in records visitors independently of Square handoff being enabled', async () => {
  const h = uiHarness({ squareEnabled: false }); await choose(h);
  h.button('Select everyone remaining').props.onClick(); await h.flush();
  assert.equal(h.button('Check in 2').props.disabled, false);
  await h.button('Check in 2').props.onClick(); await h.flush();
  assert.equal(h.visits().length, 2);
  assert.equal(h.button('Continue to Square').props.disabled, true);
});

test('a waiver rejected by the server updates the local block and keeps feedback beside the check-in controls', async () => {
  const h = uiHarness({ checkinCode: 'waiver_required' }); await choose(h);
  h.button('Select everyone remaining').props.onClick(); await h.flush();
  await h.button('Check in 2').props.onClick(); await h.flush();
  assert.equal(h.button('Waiver required before check-in').props.disabled, true);
  const feedback = h.nodes().find(node => node.props?.role === 'status' && node.type === 'p' && node.props.children.includes('waiver must be renewed'));
  assert.ok(feedback);
  assert.equal(h.visits().length, 0);
});

test('covered visits show a completion dialog without creating or opening a Square payment', async () => {
  const h = uiHarness({ covered: true }); await choose(h);
  h.button('Select everyone remaining').props.onClick(); await h.flush();
  await h.button('Check in 2').props.onClick(); await h.flush();
  assert.ok(h.nodes().some(node => node.type === 'dialog'));
  assert.ok(h.text().includes('No admission payment due.'));
  assert.equal(h.button('Continue to Square'), undefined);
  assert.equal(h.requests.filter(request => request.body?.checkin_ids).length, 0);
  await h.button('Done').props.onClick(); await h.flush();
  assert.ok(!h.nodes().some(node => node.type === 'dialog'));
  assert.equal(h.visits().length, 2);
});

test('partial or unconfirmed check-ins never show a completion dialog or launch Square', async () => {
  for (const options of [{ failPerson: 'parent' }, { failRefresh: true }]) {
    const h = uiHarness(options); await h.flush();
    h.nodes().find(node => node.props?.id === 'family-search').props.onChange({ target: { value: 'Family' } });
    await choose(h);
    h.button('Select everyone remaining').props.onClick(); await h.flush();
    await h.button('Check in 2').props.onClick(); await h.flush();
    assert.equal(h.nodes().find(node => node.props?.id === 'family-search').props.value, 'Family');
    assert.ok(!h.nodes().some(node => node.type === 'dialog'));
    assert.equal(h.navigations.length, 0);
    assert.equal(h.requests.filter(request => request.body?.checkin_ids).length, 0);
  }
});

test('dismissing confirmation retains check-ins and the unpaid total; rapid Square clicks prepare only once', async () => {
  const h = uiHarness(); await choose(h);
  h.button('Select everyone remaining').props.onClick(); await h.flush();
  await h.button('Check in 2').props.onClick(); await h.flush();
  const continueAction = h.button('Continue to Square').props.onClick;
  await continueAction(); await continueAction(); await h.flush();
  assert.equal(h.requests.filter(request => request.body?.checkin_ids).length, 1);
  const other = uiHarness(); await choose(other);
  other.button('Select everyone remaining').props.onClick(); await other.flush();
  await other.button('Check in 2').props.onClick(); await other.flush();
  await other.button('Back to desk').props.onClick(); await other.flush();
  assert.equal(other.visits().length, 2);
  assert.ok(other.text().includes('$16.00 due'));
  assert.equal(other.button('Pay $16.00'), undefined);
});

test('legacy calendar deep links open the separate Open Play page', async () => {
  const h = uiHarness({ initialSearch: '?view=reservations', role: 'staff' }); await h.flush();
  assert.deepEqual(h.navigations, ['/staff/open-play-reservations']);
  assert.ok(!h.nodes().some(node => node.type === 'reservations-admin'));
});


test('Square return keeps occupancy available, refreshes its count and never records duplicate visits or charges', async () => {
  const data = encodeURIComponent(JSON.stringify({ status: 'ok', transaction_id: 'receipt', state: 'sale' }));
  for (const verifyFailure of [false, true]) {
    const h = uiHarness({ initialSearch: `?data=${data}`, verifyFailure });
    await h.flush();
    assert.ok(h.nodes().some(node => node.type === 'occupancy-controls'));
    assert.equal(h.requests.filter(request => request.body?.mode === 'verify').length, 1);
    assert.equal(h.requests.filter(request => request.url === '/api/checkin').length, 0);
    assert.equal(h.requests.filter(request => request.body?.checkin_ids).length, 0);
    assert.equal(h.navigations.length, 0);
    if (verifyFailure) assert.ok(h.text().includes('Do not charge again'));
    else assert.ok(h.text().includes('Payment verified'));
    const before = h.nodes().find(node => node.type === 'occupancy-controls').props.refreshKey;
    h.resume(); await h.flush();
    assert.ok(h.nodes().find(node => node.type === 'occupancy-controls').props.refreshKey > before);
  }
});

test('checked-out families keep the recorded balance and direct staff to verify a Square receipt', async () => {
  const h = uiHarness(); await choose(h);
  h.button('Select everyone remaining').props.onClick(); await h.flush();
  await h.button('Check in 2').props.onClick(); await h.flush();
  await h.button('Back to desk').props.onClick(); await h.flush();
  assert.equal(h.button('Choose family'), undefined);
  assert.ok(h.button('Open family / payment'));
  assert.ok(h.text().includes('Checked in · 2 guests here'));
  const familyCard = () => h.nodes().find(node => node.type === 'article' && node.props['data-family-id'] === family.id);
  assert.equal(familyCard().props['data-arrival-state'], 'checked-in');
  assert.ok(!h.nodes().some(node => node.type === 'admission-visits'));
  const checkout = h.button('Check out family (2)').props.onClick;
  checkout();
  checkout();
  await h.flush();
  assert.ok(h.visits().every(visit => visit.checked_out_at));
  assert.ok(h.text().includes('Checked out'));
  assert.equal(familyCard().props['data-arrival-state'], 'checked-out');
  assert.equal(h.button('Check out family'), undefined);
  assert.ok(h.text().includes('Verify receipt · $16.00'));
  assert.ok(h.nodes().some(node => node.type === 'admission-help'));
  assert.equal(h.visits().find(visit => visit.person_id === 'child').payment_status, 'due');
  assert.equal(h.requests.filter(request => request.body?.checkin_ids && request.url === '/api/admin/admission/pos').length, 0);
  assert.equal(h.requests.filter(request => request.url === '/api/admin/admission/checkout').length, 1);
  assert.equal(h.requests.filter(request => request.url === '/api/checkin').length, 1);
  assert.ok(h.text().includes('Family checked out.'));
});

test('failed checkout keeps the active visitors and displays an actionable error', async () => {
  const h = uiHarness({ failCheckout: true }); await choose(h);
  h.button('Select everyone remaining').props.onClick(); await h.flush();
  await h.button('Check in 2').props.onClick(); await h.flush();
  await h.button('Back to desk').props.onClick(); await h.flush();
  h.button('Check out family (2)').props.onClick();
  await h.flush();
  assert.ok(h.visits().every(visit => !visit.checked_out_at));
  assert.ok(h.text().includes('Unable to record checkout'));
});

test('ordinary desk refreshes on return and preserves the selected visitors', async () => {
  const h = uiHarness(); await choose(h);
  h.button('Select everyone remaining').props.onClick(); await h.flush();
  const before = h.requests.length;
  h.resume(); h.visible(); await h.flush();
  assert.ok(h.requests.length > before);
  assert.ok(h.intervals.some(timer => timer.ms === 60000));
  assert.equal(h.button('Check in 2').props.disabled, false);
});

test('pending Square polling waits 15 seconds and leaves checkout enabled during a slow receipt check', async () => {
  const initialVisits = people.map(person => ({ id: `visit-${person.id}`, person_id: person.id, household_id: family.id, name: person.first_name, checked_in_at: '2026-11-11T15:00:00Z', checked_out_at: null, price_cents: person.role === 'child' ? 1600 : 0, payment_status: person.role === 'child' ? 'due' : 'covered' }));
  const h = uiHarness({ pending: true, initialVisits }); await h.flush();
  assert.equal(h.button('Check out family (2)').props.disabled, false);
  assert.ok(h.intervals.some(timer => timer.ms === 15000));
  assert.ok(!h.intervals.some(timer => timer.ms === 5000));
  const before = h.requests.filter(request => !request.body).length;
  h.holdNextSync(); h.poll(); await h.flush();
  assert.equal(h.requests.filter(request => !request.body).length, before);
  assert.equal(h.button('Check out family (2)').props.disabled, false);
  assert.ok(!h.text().includes('Loading families'));
  h.releaseReads(); await h.flush();
  assert.equal(h.button('Check out family (2)').props.disabled, false);
});

test('Home Screen app verifies a payment without a callback, refreshes on visibility and releases the payment lock', async () => {
  const h = uiHarness(); await choose(h);
  h.button('Select everyone remaining').props.onClick(); await h.flush();
  await h.button('Check in 2').props.onClick(); await h.flush();
  await h.button('Continue to Square').props.onClick(); await h.flush();
  assert.equal(h.navigations.length, 1);
  h.setSyncStatus('paid');
  h.visible(); await h.flush();
  assert.ok(h.requests.some(request => request.body?.mode === 'sync' && request.body.state === 'sale'));
  assert.ok(h.text().includes('Payment verified'));
  assert.ok(!h.button('Pay $16.00'));
  assert.equal(h.nodes().find(node => node.props?.id === 'family-search').props.disabled, false);
  assert.equal(h.requests.filter(request => request.body?.checkin_ids).length, 1);
  assert.equal(h.requests.filter(request => request.url === '/api/checkin').length, 1);
});

test('pending receipt is retried and an older read cannot restore the unpaid state after verification', async () => {
  const h = uiHarness(); await choose(h);
  h.button('Select everyone remaining').props.onClick(); await h.flush();
  await h.button('Check in 2').props.onClick(); await h.flush();
  await h.button('Continue to Square').props.onClick(); await h.flush();
  h.visible(); await h.flush();
  assert.ok(!h.text().includes('Payment verified'));
  h.holdNextRead();
  h.button('Show / refresh today').props.onClick();
  await h.flush();
  h.setSyncStatus('paid'); h.poll(); await h.flush();
  assert.ok(h.text().includes('Payment verified'));
  h.releaseReads(); await h.flush();
  assert.ok(!h.button('Pay $16.00'));
  assert.equal(h.nodes().find(node => node.props?.id === 'family-search').props.disabled, false);
  assert.equal(h.requests.filter(request => request.body?.checkin_ids).length, 1);
});


test('prepaid visitors display Paid and arrival time immediately, with duration only after explicit checkout', async () => {
  const h = uiHarness({ prepaid: true }); await choose(h);
  h.button('Select everyone remaining').props.onClick(); await h.flush();
  await h.button('Check in 2').props.onClick(); await h.flush();
  assert.ok(h.text().includes('Paid'));
  assert.equal(h.button('Pay $16.00'), undefined);
  assert.ok(h.text().includes(' · In 10:00 AM ET'));
  await h.button('Done').props.onClick(); await h.flush();
  await h.button('Check out family (2)').props.onClick(); await h.flush();
  assert.ok(h.text().includes(' · In 10:00 AM'));
  assert.ok(h.text().includes('Out 12:00 PM'));
  assert.ok(h.text().includes('2 hrs'));
});

test('check-in desk omits standalone family payment controls in both iPad modes', async () => {
  for (const homeScreen of [true, false]) {
    const h = uiHarness({ homeScreen }); await h.flush();
    assert.ok(!h.nodes().some(node => node.props?.['aria-label'] === 'Family payment'));
    assert.ok(!h.text().includes('Choose an unpaid family'));
    assert.ok(!h.text().includes('Staff screen:'));
  }
});

test('today families sort by reservation time rather than surname, with walk-ins following reservations',async()=>{
 const early={...family,id:'10000000-0000-4000-8000-000000000002',name:'Zeta Family'};
 const late={...family,name:'Alpha Family'};
 const walkin={...family,id:'10000000-0000-4000-8000-000000000003',name:'A Walk-in'};
 const h=apiHarness({householdRows:[walkin,late,early],peopleRows:[...people,{...people[0],id:'walkin-child',household_id:walkin.id}],arrivalRows:[{person_id:'walkin-child'}],reservationRows:[{...booking,household_id:late.id,slot:{...booking.slot[0],starts_at:'2026-11-11T17:00:00Z'}},{...booking,id:'early',household_id:early.id,slot:{...booking.slot[0],starts_at:'2026-11-11T14:00:00Z'}}]});
 const result=await(await h.get()).json();assert.deepEqual(result.items.map(row=>row.name),['Zeta Family','Alpha Family','A Walk-in']);
});

test('compact family rows keep contact and full visit history collapsed and retain accessible checkout',async()=>{
 const h=uiHarness();await choose(h);h.button('Select everyone remaining').props.onClick();await h.flush();await h.button('Check in 2').props.onClick();await h.flush();
 const row=h.nodes().find(node=>node.type==='article'&&node.props['data-family-id']===family.id);
 assert.ok(row);const details=h.nodes().find(node=>node.type==='details'&&node.props.children?.[0]?.type==='summary');
 assert.ok(details);assert.equal(details.props.open,undefined);
 assert.ok(h.button('Check out family (2)'));assert.ok(h.button('Open family / payment'));
});

test('family arrival time is visible outside collapsed details for reservations, walk-ins and departed families', async () => {
 for (const reserved of [false, true]) for (const departed of [false, true]) {
  const h = uiHarness({ deskItems: [{ ...deskFamily, reservations: reserved ? [{ ...booking, slot: { starts_at: '2026-11-11T14:00:00Z', ends_at: '2026-11-11T16:00:00Z' } }] : [] }],
   initialVisits: people.map((person, index) => ({ id: `visit-${person.id}`, person_id: person.id, household_id: family.id, name: person.first_name,
    checked_in_at: index === 0 ? '2026-11-11T15:05:00Z' : '2026-11-11T15:00:00Z', checked_out_at: departed ? '2026-11-11T16:00:00Z' : null,
    payment_status: 'covered', price_cents: 0 })) });
  await h.flush();
  const card = h.nodes().find(node => node.type === 'article' && node.props['data-family-id'] === family.id);
  const visibleText = node => Array.isArray(node) ? node.map(visibleText).join('') : node == null || typeof node === 'boolean' ? ''
   : typeof node !== 'object' ? String(node) : node.type === 'details' ? '' : visibleText(node.props?.children);
  assert.match(visibleText(card), /Checked in 10:00 AM ET/);
  const visibleTimes = [];
  const walk = node => { if (Array.isArray(node)) return node.forEach(walk); if (!node || typeof node !== 'object' || node.type === 'details') return;
   if (node.type === 'time') visibleTimes.push(node); walk(node.props?.children); };
  walk(card);
  assert.equal(visibleTimes[0].props.dateTime, '2026-11-11T15:00:00Z');
 }
});

test('unverified Square receipts are not shown as unpaid or as settled in the compact desk',async()=>{
 for(const payment_status of ['pending','review']) {
  const h=uiHarness({initialVisits:[{id:'visit-child',person_id:'child',household_id:family.id,household_name:family.name,name:'Sam',price_cents:1600,payment_status,checked_in_at:'2026-11-11T15:00:00Z'}]});
  await h.flush();await h.button('Open family / payment').props.onClick();await h.flush();
  assert.ok(!h.text().includes('$16.00 due'));assert.ok(!h.button('Pay $16.00'));assert.ok(!h.text().includes('No admission payment due for this family'));
  assert.ok(h.text().includes('Do not collect again'));
 }
});
test('arrival cards show per-window ages and a newly checked-in family turns green at the end',async()=>{
 const reserved={...booking,child_ids:['child'],slot:{label:'Open Play',starts_at:'2026-11-11T15:00:00Z',ends_at:'2026-11-11T16:00:00Z'}};
 const first={...deskFamily,people:people.map(p=>({...p,birthdate:p.role==='child'?'2026-05-01':null})),reservations:[reserved]};
 const already={...deskFamily,id:'another',name:'Already Here',people:[{...people[0],id:'another-child',birthdate:'2024-05-01'}],reservations:[{...reserved,id:'other-booking',child_ids:['another-child']}]};
 const h=uiHarness({deskItems:[first,already],initialVisits:[{id:'already-visit',person_id:'another-child',household_id:'another',name:'Other',household_name:'Already Here',checked_in_at:'2026-11-11T14:00:00Z',payment_status:'covered',price_cents:0}]});
 await h.flush();assert.ok(h.text().includes('0yr old: 1'));assert.ok(h.text().includes('2yr old: 1'));
 const cards=()=>h.nodes().filter(n=>n.type==='article'&&n.props['data-family-id']);
 assert.deepEqual(cards().map(n=>n.props['data-family-id']),[family.id,'another']);
 await h.button('Choose family').props.onClick();await h.flush();h.button('Select everyone remaining').props.onClick();await h.flush();await h.button('Check in 2').props.onClick();await h.flush();
 assert.deepEqual(cards().map(n=>n.props['data-family-id']),['another',family.id]);assert.equal(cards().at(-1).props['data-arrival-state'],'checked-in');
 assert.ok(h.text().includes('0yr old: 1'));assert.ok(h.text().includes('0 waiting'));
});

test('one checked-in child marks a two-child reservation and search result as arrived without adding the absent sibling',async()=>{
 const sibling={...people[0],id:'sibling',first_name:'Sibling'};
 const reserved={...booking,child_ids:['child','sibling'],child_count:2,slot:{label:'Open Play',starts_at:'2026-11-11T15:00:00Z',ends_at:'2026-11-11T16:00:00Z'}};
 const h=uiHarness({deskItems:[{...deskFamily,people:[...people,sibling],reservations:[reserved]}],initialVisits:[{id:'one-child',person_id:'child',household_id:family.id,name:'Sam',checked_in_at:'2026-11-11T15:05:00Z',payment_status:'covered',price_cents:0}]});
 await h.flush();
 const card=()=>h.nodes().find(n=>n.type==='article'&&n.props['data-family-id']===family.id);
 assert.equal(card().props['data-arrival-state'],'checked-in');assert.ok(h.text().includes('1/2 children checked in'));assert.ok(h.text().includes('0 waiting'));
 h.nodes().find(n=>n.props?.id==='family-search').props.onChange({target:{value:'Family'}});await h.flush();
 assert.equal(card().props['data-arrival-state'],'checked-in');assert.equal(h.visits().length,1);assert.equal(h.requests.filter(r=>r.url==='/api/checkin').length,0);
});


test('date arrows and calendar load the chosen day and keep historical check-in actions disabled', async () => {
  const h = uiHarness({ initialVisits: [{ id: 'old-visit', person_id: 'child', household_id: family.id, household_name: family.name, name: 'Sam', checked_in_at: '2026-11-10T15:00:00Z', checked_out_at: '2026-11-10T16:00:00Z', price_cents: 0, payment_status: 'covered' }] });
  await h.flush();
  h.button('Previous day').props.onClick(); await h.flush();
  assert.ok(h.requests.some(request => request.url.includes('/desk?q=&date=2026-11-10')));
  assert.ok(h.requests.some(request => request.url === '/api/admin/admission/pos?date=2026-11-10'));
  assert.ok(h.text().includes('Checked out'));
  assert.equal(h.button('Open family / payment').props.disabled, true);
  h.nodes().find(node => node.type === 'input' && node.props.type === 'date').props.onChange({ target: { value: '2026-11-15' } }); await h.flush();
  assert.ok(h.requests.some(request => request.url.includes('date=2026-11-15')));
  h.button('Show / refresh today').props.onClick(); await h.flush();
  assert.equal(h.nodes().find(node => node.type === 'input' && node.props.type === 'date').props.value, '2026-11-11');
  assert.equal(h.requests.filter(request => request.body).length, 0);
});

test('desk date validation and Eastern date boundaries handle daylight saving changes', async () => {
  const h = apiHarness();
  assert.equal((await h.get('?date=2026-02-30')).status, 400);
  assert.equal(h.calls.length, 0);
  for (const [date, hours] of [['2026-03-08', 23], ['2026-11-01', 25]]) {
    const h = apiHarness(); const result = await (await h.get(`?date=${date}`)).json();
    assert.equal(result.date, date);
    for (const table of ['open_play_reservations', 'checkins']) {
      const query = h.calls.find(call => call.table === table);
      const start = query.filters.find(([op]) => op === 'gte')[2], end = query.filters.find(([op]) => op === 'lt')[2];
      assert.equal((Date.parse(end) - Date.parse(start)) / 3600000, hours);
    }
  }
});


test('Payment confirmed posts the active family, refreshes the desk and reports the automatic link', async () => {
  const initialVisits = [{ id: 'paid-child', person_id: 'child', household_id: family.id, household_name: family.name, name: 'Sam Family', checked_in_at: '2026-11-11T15:00:00Z', price_cents: 1600, payment_status: 'paid' }];
  const h = uiHarness({ initialVisits }); await h.flush(); h.button('Open family / payment').props.onClick(); await h.flush();
  const before = h.requests.filter(row => row.url === '/api/admin/admission/pos').length;
  h.button('Payment confirmed').props.onClick(); await h.flush();
  assert.deepEqual(h.requests.find(row => row.url === '/api/admin/admission/confirm').body, { household_id: family.id });
  assert.ok(h.requests.filter(row => row.url === '/api/admin/admission/pos').length > before);
  assert.ok(h.text().includes('Payment confirmed. Family records connected.'));
  assert.equal(h.button('Payment confirmed').props.disabled, false);
});

test('confirmation distinguishes an unverified receipt from a paid family requiring identity review', async () => {
  for (const [result, message] of [
    [{ status: 'pending', family_link: 'none' }, 'Payment is not verified yet'],
    [{ status: 'confirmed', family_link: 'review' }, 'Family records need owner review'],
    [{ status: 'confirmed', family_link: 'pending' }, 'Family linking is still pending'],
  ]) {
    const h = uiHarness({ confirmationResult: result }); await choose(h);
    h.button('Payment confirmed').props.onClick(); await h.flush();
    assert.ok(h.text().includes(message));
    assert.equal(h.requests.filter(row => row.url === '/api/checkin').length, 0);
    assert.equal(h.requests.filter(row => row.body?.checkin_ids).length, 0);
    assert.equal(h.button('Payment confirmed').props.disabled, false);
  }
});


test('unknown-time departures show checked out on the desk without a running duration or checkout action', async () => {
  const h = uiHarness({ initialVisits: people.map(person => ({ id: `visit-${person.id}`, person_id: person.id, household_id: family.id,
    household_name: family.name, name: person.first_name, checked_in_at: '2026-11-11T15:00:00Z', checked_out: true,
    checked_out_at: null, price_cents: 0, payment_status: 'covered' })) });
  await h.flush();
  const card = h.nodes().find(node => node.type === 'article' && node.props['data-family-id'] === family.id);
  assert.equal(card.props['data-arrival-state'], 'checked-out');
  assert.ok(h.text().includes('Departure time unknown'));
  assert.equal(h.button('Check out family'), undefined);
  assert.ok(!h.text().includes('guests here'));
});


test('check out without time sends an explicit choice, prevents repeat checkout, and preserves admission due', async () => {
  const h = uiHarness(); await choose(h);
  h.button('Select everyone remaining').props.onClick(); await h.flush();
  await h.button('Check in 2').props.onClick(); await h.flush();
  await h.button('Back to desk').props.onClick(); await h.flush();
  assert.equal(h.button('Check out without time'), undefined);
  const unknownCheckout = h.nodes().find(node => node.type === 'family-card-menu' && node.props.onCheckoutWithoutTime)?.props.onCheckoutWithoutTime;
  assert.equal(typeof unknownCheckout, 'function');
  const timedCheckout = h.button('Check out family (2)').props.onClick;
  unknownCheckout(); timedCheckout(); unknownCheckout();
  await h.flush();
  const requests = h.requests.filter(request => request.url === '/api/admin/admission/checkout');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].body.checkout_time_unknown, true);
  assert.equal(requests[0].body.checkin_ids.length, 2);
  assert.ok(h.visits().every(visit => visit.checked_out === true && visit.checked_out_at === null));
  assert.ok(h.text().includes('Departure time unknown'));
  assert.ok(h.text().includes('Excluded from stay statistics'));
  assert.ok(h.text().includes('Verify receipt · $16.00'));
  assert.equal(h.button('Check out family'), undefined);
  assert.equal(h.button('Check out without time'), undefined);
});


test('slow background payment refresh preserves visitor selection and leaves entry controls usable', async () => {
  const h = uiHarness(); await choose(h);
  h.button('Select everyone remaining').props.onClick(); await h.flush();
  h.holdNextRead(); h.resume(); await h.flush();
  assert.equal(h.button('Check in 2').props.disabled, false);
  assert.ok(!h.text().includes('Loading families'));
  h.releaseReads(); await h.flush();
  assert.equal(h.button('Check in 2').props.disabled, false);
});

test('slow background family refresh keeps the arrival board mounted', async () => {
  const h = uiHarness(); await choose(h);
  h.holdNextDesk(); h.resume();
  const refreshing = h.flush();
  await new Promise(resolve => setImmediate(resolve)); h.render();
  assert.ok(h.button('Choose family'));
  assert.ok(!h.text().includes('Loading families'));
  h.releaseReads(); await refreshing; await h.flush();
  assert.ok(h.button('Choose family'));
});


test('unknown-time departed balances need receipt verification while paid departures remain Paid', async () => {
  for (const status of ['due', 'paid']) {
    const h = uiHarness({ initialVisits: people.map(person => ({ id: `visit-${person.id}`, person_id: person.id,
      household_id: family.id, household_name: family.name, name: person.first_name,
      checked_in_at: '2026-11-11T15:00:00Z', checked_out: true, checked_out_at: null,
      price_cents: person.role === 'child' ? 1600 : 0, payment_status: person.role === 'child' ? status : 'covered' })) });
    await h.flush();
    await h.button('Open family / payment').props.onClick();
    await h.flush();
    const card = h.nodes().find(node => node.type === 'article' && node.props['data-family-id'] === family.id);
    assert.equal(card.props['data-arrival-state'], 'checked-out');
    assert.equal(h.text().includes('Verify receipt · $16.00'), status === 'due');
    assert.ok(!h.text().includes('Unlinked admission:'));
    assert.equal(h.visits().find(visit => visit.person_id === 'child').payment_status, status);
    assert.equal(h.navigations.length, 0);
    if (status === 'paid') assert.ok(h.text().includes('Paid'));
  }
});


test('opening a family refreshes payments while the family lookup is still in flight', async()=>{
  const h=uiHarness();await h.flush();
  const before=h.requests.filter(r=>r.url==='/api/admin/admission/pos'&&!r.body).length;
  h.holdNextDesk();h.button('Choose family').props.onClick();await h.flush();
  assert.ok(h.requests.some(r=>r.url.includes('/desk?family=')));
  assert.equal(h.requests.filter(r=>r.url==='/api/admin/admission/pos'&&!r.body).length,before+1);
  h.releaseReads();await h.flush();
  assert.ok(h.button('Select everyone remaining'));
});


test('family help appears before the email invoice', async () => {
  const h = uiHarness(); await choose(h);
  const nodes = h.nodes();
  assert.ok(nodes.findIndex(node => node.type === 'admission-help') < nodes.findIndex(node => node.type === 'admission-email-invoice'));
});

const existingCashVisit = { id: 'visit-child', person_id: 'child', household_id: family.id, household_name: family.name,
  name: 'Sam', checked_in_at: '2026-11-11T14:40:00Z', price_cents: 1600, payment_status: 'due' };
const helpProps = h => h.nodes().find(node => node.type === 'admission-help').props;

test('family help cash action pays existing check-ins without checking in any selected visitors', async () => {
  const h = uiHarness({ initialVisits: [{ ...existingCashVisit }] });
  await h.flush(); await h.button('Open family / payment').props.onClick(); await h.flush();
  h.button('Select everyone remaining').props.onClick(); await h.flush();
  assert.equal(helpProps(h).cashDisabled, false);
  await Promise.all([helpProps(h).onCashPayment(), helpProps(h).onCashPayment()]); await h.flush();
  const cash = h.requests.filter(request => request.body?.mode === 'cash');
  assert.equal(cash.length, 1);
  assert.deepEqual(cash[0].body, { mode: 'cash', checkin_ids: ['visit-child'], confirm_cash_received: true });
  assert.equal(h.requests.filter(request => request.url === '/api/checkin').length, 0);
  assert.equal(h.visits().length, 1);
  assert.equal(h.visits()[0].checked_in_at, existingCashVisit.checked_in_at);
  assert.equal(h.visits()[0].payment_status, 'paid');
  assert.equal(h.navigations.length, 0);
  assert.equal(helpProps(h).cashDisabled, true);
});

test('cash receipt retry preserves the original check-in and creates no new visitors', async () => {
  const h = uiHarness({ cashFailures: 1, initialVisits: [{ ...existingCashVisit }] });
  await h.flush(); await h.button('Open family / payment').props.onClick(); await h.flush();
  await helpProps(h).onCashPayment(); await h.flush();
  assert.equal(h.visits()[0].payment_status, 'due');
  assert.ok(h.text().includes('Cash receipt could not be confirmed'));
  await helpProps(h).onCashPayment(); await h.flush();
  assert.equal(h.requests.filter(request => request.url === '/api/checkin').length, 0);
  assert.equal(h.visits().length, 1);
  assert.equal(h.visits()[0].checked_in_at, existingCashVisit.checked_in_at);
  assert.equal(h.visits()[0].payment_status, 'paid');
});

test('cash action requires an existing unpaid visit and does not check in a waiting family', async () => {
  const h = uiHarness(); await choose(h);
  h.button('Select everyone remaining').props.onClick(); await h.flush();
  assert.equal(helpProps(h).cashDisabled, true);
  await helpProps(h).onCashPayment(); await h.flush();
  assert.equal(h.visits().length, 0);
  assert.ok(!h.requests.some(request => request.url === '/api/checkin' || request.body?.mode === 'cash'));
  const paid = uiHarness({ initialVisits: [{ ...existingCashVisit, payment_status: 'paid' }] });
  await paid.flush(); await paid.button('Open family / payment').props.onClick(); await paid.flush();
  assert.equal(helpProps(paid).cashDisabled, true);
});

test('an interrupted cash receipt can retry even while the existing visits show pending payment', async () => {
  const h = uiHarness({ pendingCash: true, initialVisits: [{ id: 'visit-child', person_id: 'child', household_id: family.id,
    household_name: family.name, name: 'Sam', checked_in_at: '2026-11-11T15:00:00Z', price_cents: 1600, payment_status: 'pending' }] });
  await h.flush(); await h.button('Open family / payment').props.onClick(); await h.flush();
  await h.button('Retry cash recording').props.onClick(); await h.flush();
  assert.equal(h.requests.filter(request => request.body?.mode === 'cash').length, 1);
  assert.equal(h.requests.filter(request => request.url === '/api/checkin').length, 0);
  assert.equal(h.visits()[0].payment_status, 'paid');
});


test('unfinished card checkout offers cash review and safely switches to a cash receipt', async () => {
  const h = uiHarness({ pending: true, initialVisits: [{ ...existingCashVisit, payment_status: 'pending' }] });
  await h.flush(); await h.button('Open family / payment').props.onClick(); await h.flush();
  assert.equal(helpProps(h).cashDisabled, false);
  assert.equal(helpProps(h).cashReviewRequired, true);
  await helpProps(h).onCashPayment(); await h.flush();
  assert.ok(!h.requests.some(request => request.body?.mode === 'cash' || request.body?.mode === 'recover'));
  await helpProps(h).onCashPayment(true); await h.flush();
  assert.deepEqual(h.requests.filter(request => ['recover', 'cash'].includes(request.body?.mode)).map(request => request.body.mode), ['recover', 'cash']);
  assert.equal(h.visits()[0].payment_status, 'paid');
  assert.equal(h.visits()[0].checked_in_at, existingCashVisit.checked_in_at);
  assert.equal(h.requests.filter(request => request.url === '/api/checkin').length, 0);
});

test('cash switch never adds cash when Square finds a completed or still-pending card payment', async () => {
  for (const options of [{ recoverStatus: 'paid' }, { recoverFailure: true }]) {
    const h = uiHarness({ ...options, pending: true, initialVisits: [{ ...existingCashVisit, payment_status: 'pending' }] });
    await h.flush(); await h.button('Open family / payment').props.onClick(); await h.flush();
    await helpProps(h).onCashPayment(true); await h.flush();
    assert.ok(!h.requests.some(request => request.body?.mode === 'cash'));
    assert.equal(h.visits()[0].checked_in_at, existingCashVisit.checked_in_at);
    if (options.recoverStatus === 'paid') assert.ok(h.text().includes('No cash payment was added'));
    else assert.ok(h.text().includes('Square still has a pending payment'));
  }
});
