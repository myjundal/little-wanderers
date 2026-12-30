import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { loadModule } from './helpers/class-preregistration-harness.mjs';

const slot = { id: 'slot', label: 'Open Play', starts_at: '2026-10-29T14:00:00Z', ends_at: '2026-10-29T16:00:00Z', capacity_children: 10, capacity_total: 30, status: 'open' };
const booking = { id: 'booking', slot_id: slot.id, household_id: 'family', household_name: 'Test Family', people: ['Parent', 'Child'], child_count: 1, adult_count: 1, status: 'reserved', created_at: '2026-10-28T12:00:00Z', slot };
function harness({ canManage = false, failMutation = false, failLoad = false, slotRows = [slot], calendarRows, loadResponse, reservationRows = [booking, { ...booking, id: 'cancelled', status: 'cancelled' }], now = '2026-10-29T16:00:00Z' } = {}) {
  const hooks = [], effects = [], requests = [], selected = [];
  let cursor = 0, tree, changes = 0;
  const memo = (factory, deps) => { const i = cursor++; if (!hooks[i] || !deps || deps.some((d, n) => d !== hooks[i].deps?.[n])) hooks[i] = { value: factory(), deps }; return hooks[i].value; };
  const react = { ...React, useMemo: memo, useCallback: (fn, deps) => memo(() => fn, deps), useEffect: (fn, deps) => memo(() => { effects.push(fn); }, deps),
    useRef: initial => memo(() => ({current:initial}), []),
    useState(initial) { const i = cursor++; if (!hooks[i]) hooks[i] = { value: typeof initial === 'function' ? initial() : initial }; return [hooks[i].value, value => { hooks[i].value = typeof value === 'function' ? value(hooks[i].value) : value; }]; },
  };
  class TestDate extends Date { constructor(...args) { if (args.length) super(...args); else super(now); } }
  const component = loadModule('src/components/staff/OpenPlayReservationsAdmin.tsx', { react,
    '@/components/staff/MembershipBadge': 'membership-badge',
    '@/lib/admission-payment-status': loadModule('src/lib/admission-payment-status.ts'), '@/lib/open-play-reservations': { ...loadModule('src/lib/open-play-reservations.ts'), SOFT_OPENING_START_DATE: '2026-10-28' }, '@/components/calendar/AvailabilityCalendar': 'calendar',
  }, { React, Date: TestDate, fetch: async (url, options = {}) => {
    requests.push({ url, method: options.method || 'GET', body: options.body && JSON.parse(options.body) });
    if (options.method) { if (failMutation) throw new Error('Connection lost'); return Response.json({ ok: true, updated_count: 1 }); }
    if (failLoad) throw new Error('Connection lost');
    if (loadResponse) return loadResponse(url);
    return Response.json({ ok: true, slots: slotRows, reservations: reservationRows, calendar_reservations: calendarRows ?? reservationRows });
  } }).default;
  const render = () => { cursor = 0; tree = component({ canManage, onCheckIn: id => selected.push(id), onReservationsChange: () => changes++, checkedInFamilyIds: ['family'] }); };
  const flush = async () => { for (let i = 0; i < 6; i++) { render(); effects.splice(0).forEach(fn => fn()); await new Promise(resolve => setImmediate(resolve)); } render(); };
  const nodes = () => { const out = []; const walk = node => { if (Array.isArray(node)) return node.forEach(walk); if (!node || typeof node !== 'object') return; out.push(node); walk(node.props?.children); }; walk(tree); return out; };
  const label = node => Array.isArray(node) ? node.map(label).join('') : node == null || typeof node === 'boolean' ? '' : typeof node === 'object' ? label(node.props?.children) : String(node);
  const buttons = text => nodes().filter(node => node.type === 'button' && label(node).includes(text));
  return { flush, nodes, buttons, setFailLoad: value => { failLoad = value; }, text: () => label(tree), requests, selected, changes: () => changes };
}

test('month navigation requests the new month while the calendar uses summary-only booked days', async () => {
  const h=harness({calendarRows:[{...booking,slot:{starts_at:'2026-10-30T14:00:00Z'}}]}); await h.flush();
  assert.match(h.requests[0].url,/date=2026-10-29/);
  const calendar=h.nodes().find(node=>node.type==='calendar');
  assert.deepEqual(Array.from(calendar.props.reservationDays),['2026-10-30']);
  calendar.props.onMonthChange('2027-01'); await h.flush();
  assert(h.requests.some(row=>row.url.endsWith('date=2027-01-01')));
  assert.equal(h.nodes().find(node=>node.type==='calendar').props.visibleMonth,'2027-01');
});

test('a slow previous-date response cannot replace the latest date', async () => {
  let resolveOld;
  const old=new Promise(resolve=>{resolveOld=resolve});
  const latestSlot={...slot,id:'new',starts_at:'2026-10-30T14:00:00Z',ends_at:'2026-10-30T16:00:00Z'};
  const h=harness({loadResponse:url=>url.endsWith('date=2026-10-29')?old:Response.json({ok:true,slots:[latestSlot],reservations:[{...booking,slot_id:'new',slot:latestSlot,household_name:'Latest Family'}]})});
  await h.flush();
  h.nodes().find(node=>node.type==='input'&&node.props.type==='date').props.onChange({target:{value:'2026-10-30'}});await h.flush();
  assert.match(h.text(),/Latest Family/);
  resolveOld(Response.json({ok:true,slots:[slot],reservations:[booking]}));await h.flush();
  assert.match(h.text(),/Latest Family/);
  assert.doesNotMatch(h.text(),/Test Family/);
});

test('an empty month keeps month navigation available', async () => {
  const h=harness({slotRows:[],reservationRows:[]});await h.flush();
  assert(h.nodes().some(node=>node.type==='calendar'));
});

test('initial load errors show a retry instead of claiming there are no seeded windows', async () => {
  const h = harness({failLoad:true}); await h.flush();
  assert.match(h.text(), /Could not load Open Play reservations/);
  assert.doesNotMatch(h.text(), /No Open Play windows yet|Seed the November/);
  h.setFailLoad(false); h.buttons('Try again')[0].props.onClick(); await h.flush();
  assert(h.nodes().some(node => node.type === 'calendar'));
  assert.doesNotMatch(h.text(), /Could not load Open Play reservations/);
});

test('a failed refresh retains the loaded calendar and offers a retry', async () => {
  const h = harness({canManage:true}); await h.flush();
  h.setFailLoad(true); await h.buttons('Mark no-show')[0].props.onClick(); await h.flush();
  assert(h.nodes().some(node => node.type === 'calendar'));
  assert.match(h.text(), /Showing the previous reservations/);
  assert.doesNotMatch(h.text(), /No Open Play windows yet/);
});

test('staff can inspect reservations and open real family check-in without owner mutation controls', async () => {
  const h = harness(); await h.flush();
  assert.equal(h.buttons('Check in & pay').length, 1);
  h.buttons('Check in & pay')[0].props.onClick();
  assert.deepEqual(h.selected, ['family']);
  assert.equal(h.buttons('Cancel reservation').length, 0);
  assert.ok(!h.text().includes('Close or reopen windows'));
  assert.ok(h.text().includes('Reservations for 2026-10-29'));
  assert.ok(h.text().includes('Admission recorded today'));
  assert.equal(h.requests.filter(r => r.method !== 'GET').length, 0);
});

test('owner reservation management remains available and refreshes the desk after an update', async () => {
  const h = harness({ canManage: true }); await h.flush();
  assert.ok(h.text().includes('Close or reopen windows'));
  assert.equal(h.buttons('checked in').length, 0);
  await h.buttons('Mark no-show')[0].props.onClick(); await h.flush();
  assert.equal(h.requests.find(r => r.method === 'PATCH').body.status, 'no_show');
  assert.equal(h.changes(), 1);
});

test('failed reservation mutations show feedback and release the busy state for retry', async () => {
  const h = harness({ canManage: true, failMutation: true }); await h.flush();
  await h.buttons('Mark no-show')[0].props.onClick(); await h.flush();
  assert.ok(h.text().includes('Connection lost'));
  assert.equal(h.buttons('Mark no-show')[0].props.disabled, false);
  assert.equal(h.changes(), 0);
});

test('Open Play stays separate and opens the chosen family in the check-in desk', () => {
  const selected=[];
  const Page=loadModule('src/app/staff/open-play-reservations/page.tsx', {
    'next/navigation': {useRouter:()=>({push:url=>selected.push(url)})},
    '@/components/staff/OpenPlayReservationsAdmin':'reservations-admin',
    '@/components/staff/StaffToolNav':'nav',
    '@/lib/use-owner-dashboard-access':{useOperatorAccess:()=>({role:'owner'})},
  },{React}).default;
  const tree=Page();
  const admin=React.Children.toArray(tree.props.children).find(node=>node.type==='reservations-admin');
  assert.equal(admin.props.canManage,true);admin.props.onCheckIn('family-id');
  assert.deepEqual(selected,['/staff/checkin?family=family-id']);
});


test('staff and owner calendars hide post-cutoff slots while retaining 4–5pm and saved reservation records', async () => {
  const final = { ...slot, id: 'final', starts_at: '2026-11-16T21:00:00Z', ends_at: '2026-11-16T22:00:00Z' };
  const late = { ...slot, id: 'late', starts_at: '2026-11-16T22:00:00Z', ends_at: '2026-11-16T23:00:00Z', status: 'hidden' };
  for (const canManage of [false, true]) {
    const h = harness({ canManage, now: '2026-11-16T18:00:00Z', slotRows: [final, late], reservationRows: [{ ...booking, id: 'final-booking', slot_id: final.id, slot: final }, { ...booking, slot_id: late.id, slot: late }] });
    await h.flush();
    const calendar = h.nodes().find(node => node.type === 'calendar');
    assert.deepEqual(calendar.props.slots.map(row => row.id), ['final']);
    assert.equal(h.buttons('4 pm-5 pm').length, 1);
    assert.equal(h.buttons('5 pm-6 pm').length, 0);
    assert.equal(h.buttons('Check in & pay').length, 1);
    assert.match(h.text(), /Test Family/);
    if (canManage) {
      await h.buttons('Reopen target')[0].props.onClick();
      const mutation = h.requests.find(request => request.method === 'PATCH');
      assert.equal(mutation.body.starts_at, final.starts_at);
      assert.equal(mutation.body.ends_at, final.ends_at);
    }
  }
});
