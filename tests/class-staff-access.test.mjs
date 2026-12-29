import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadModule } from './helpers/class-preregistration-harness.mjs';

test('class route admits staff, owner and admin while rejecting other roles', async () => {
  for (const role of ['staff', 'owner', 'admin', 'user', 'instructor', null]) {
    const { default: Layout } = loadModule('src/app/staff/classes/layout.tsx', {
      'next/navigation': { redirect: path => { throw new Error(`redirect:${path}`); } },
      '@/lib/authz': {
        getCurrentUserRole: async () => ({ role }),
        isStaffRole: value => ['staff', 'owner', 'admin'].includes(value),
      },
    }, { React });
    if (['staff', 'owner', 'admin'].includes(role)) {
      assert.equal((await Layout({ children: 'roster' })).props.children, 'roster');
    } else {
      await assert.rejects(Layout({ children: 'roster' }), /redirect:\/staff/);
    }
  }
});

test('class page keeps rosters and attendance without setup or announcement panels', async () => {
  function Dashboard() {}
  function Assignments() {}
  function JanuaryAdmin() {}
  for (const role of ['staff', 'owner', 'admin']) {
    const { default: Page } = loadModule('src/app/staff/classes/page.tsx', {
      'next/link': () => null,
      '@/components/staff/InstructorAssignments': Assignments,
      '@/components/classes/JanuarySeriesAdmin': JanuaryAdmin,
      '@/components/staff/StaffDashboard': Dashboard,
      '@/components/staff/StaffToolNav': () => null,
      '@/lib/authz': { getCurrentUserRole: async () => ({ role }) },
    }, { React });
    const page = await Page();
    const children = React.Children.toArray(page.props.children);
    assert.equal(children.find(child => child.type === Dashboard).props.canManageClasses, role === 'owner');
    assert.equal(children.some(child => child.type === Assignments), false);
    assert.equal(children.some(child => child.type === JanuaryAdmin), false);
  }
});

test('staff see names, dates, arrival payment preference and family links without management navigation or session buttons', () => {
  class RosterClock extends Date {
    constructor(...args) { super(args.length ? args[0] : '2026-11-09T17:00:00Z'); }
    static now() { return Date.parse('2026-11-09T17:00:00Z'); }
  }
  const { default: Roster } = loadModule('src/components/classes/ClassPreRegistrationRosters.tsx', {
    react: React,
    'next/link': props => React.createElement('a', { href: props.href }, props.children),
    '@/lib/class-rosters': loadModule('src/lib/class-rosters.ts', {}, { Date: RosterClock }),
    './class-rosters.module.css': {},
  }, { React, Date: RosterClock });
  const sessions = [{ id: 'class', title: 'Art', startTime: '2026-11-12T22:00:00Z', endTime: '2026-11-12T22:45:00Z', status: 'scheduled', registrations: [{ id: 'interest', personId: 'child', name: 'Sam Family', status: 'preregistered', householdId: 'family', paymentChoice: 'arrival' }] }];
  const markup = renderToStaticMarkup(React.createElement(Roster, { sessions, showFamilyLinks: true, onRefresh() {} }));
  assert.match(markup, /Sam Family/);
  assert.match(markup, /Pay at counter/);
  assert.match(markup, /Nov 12/);
  assert.match(markup, /\/staff\/families\/family/);
  assert.doesNotMatch(markup, /aria-label="Open|Schedule &amp; attendance/);
});

async function dashboardHarness(canManageClasses, items = []) {
  const hooks = [];
  const effects = [];
  let cursor = 0;
  let tree;
  const memo = (read, deps) => {
    const i = cursor++;
    if (!hooks[i] || deps.some((dep, j) => !Object.is(dep, hooks[i].deps[j]))) {
      hooks[i] = { value: read(), deps };
    }
    return hooks[i].value;
  };
  const react = {
    ...React,
    useState(initial) {
      const i = cursor++;
      if (!hooks[i]) hooks[i] = { value: typeof initial === 'function' ? initial() : initial };
      return [hooks[i].value, next => { hooks[i].value = typeof next === 'function' ? next(hooks[i].value) : next; }];
    },
    useMemo: memo,
    useCallback: (fn, deps) => memo(() => fn, deps),
    useEffect: (fn, deps) => memo(() => { effects.push(fn); }, deps),
  };
  function Roster() {}
  function CheckIn() {}
  function Switcher() {}
  const requests = [];
  const { default: Dashboard } = loadModule('src/components/staff/StaffDashboard.tsx', {
    react,
    '@/lib/party-booking-groups': loadModule('src/lib/party-booking-groups.ts'),
    '@/lib/party-config': loadModule('src/lib/party-config.ts'),
    '@/lib/party-calendar': loadModule('src/lib/party-calendar.ts', { '@/lib/party-config': loadModule('src/lib/party-config.ts') }),
    '@/components/staff/PartyBookingCalendar': () => null,
    '@/lib/party-management': { PARTY_SCHEDULE_UPDATED_EVENT: 'party-schedule-updated' },
    '@/components/staff/PartyPrivacyEditor': () => null,
    '@/lib/private-party-open-play': { PARTY_PRIVACY_UPDATED_EVENT: 'party-privacy-updated' },
    '@/components/staff/PartyScheduleEditor': () => null,
    'next/link': () => null,
    '@/components/staff/StaffFamilyRegistration': () => null,
    '@/components/waivers/PartyGuestWaivers': () => null,
    '@/components/classes/ClassCheckIn': CheckIn,
    '@/components/classes/ClassPreRegistrationRosters': { __esModule: true, default: Roster, ClassViewSwitcher: Switcher },
  }, {
    React: react,
    fetch: async url => { requests.push(url); return Response.json({ ok: true, items }); },
    document: { getElementById: () => null },
  });
  const render = () => {
    cursor = 0;
    tree = Dashboard({ view: 'classes', canManageClasses });
    effects.splice(0).forEach(fn => fn());
  };
  const find = predicate => {
    const matches = [];
    const visit = node => {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!React.isValidElement(node)) return;
      if (predicate(node)) matches.push(node);
      visit(node.props.children);
    };
    visit(tree);
    return matches;
  };
  render();
  await new Promise(resolve => setImmediate(resolve));
  render();
  return { render, requests, checkIn: () => find(node => node.type === CheckIn)[0], roster: () => find(node => node.type === Roster)[0], switcher: () => find(node => node.type === Switcher)[0], management: () => find(node => node.props.id === 'class-management')[0] };
}

test('staff and owners can reach check-in while class setup controls remain absent', async () => {
  const staff = await dashboardHarness(false);
  assert.deepEqual(staff.requests, ['/api/admin/classes']);
  assert.ok(staff.checkIn());
  assert.equal(staff.checkIn().props.allowManualRegistration, true);
  assert.equal(staff.roster(), undefined);
  assert.equal(staff.switcher(), undefined);
  assert.equal(staff.management(), undefined);
  const owner = await dashboardHarness(true, [{id:'selected-session',title:'Art',start_time:'2099-01-01T15:00:00Z',end_time:'2099-01-01T15:45:00Z',registrants:[]}]);
  assert.equal(typeof owner.roster().props.onSessionSelect, 'function');
  owner.roster().props.onSessionSelect('selected-session');
  owner.render();
  assert.equal(owner.management(), undefined);
  assert.ok(owner.checkIn());
  assert.equal(owner.checkIn().props.canCollectPayment, true);
  assert.equal(owner.checkIn().props.initialSessionId, 'selected-session');
});

test('check-in view exposes actions only for confirmed children and no registration change controls', () => {
  const { default: CheckIn } = loadModule('src/components/classes/ClassCheckIn.tsx', {
    react: React, 'next/link': props => React.createElement('a', { href: props.href }, props.children),
    './class-check-in.module.css': {},
  }, { React });
  const sessions = [{ id: 'class', title: 'Art', startTime: '2099-11-12T22:00:00Z', endTime: '2099-11-12T22:45:00Z', status: 'scheduled', registrations: [
    { id:'paid', personId:'paid-child', name:'Paid Child', status:'scheduled', attendanceStatus:'unknown' },
    { id:'interested', personId:'interested-child', name:'Interested Child', status:'preregistered' },
    { id:'counter', personId:'counter-child', name:'Counter Child', status:'preregistered', paymentChoice:'arrival' },
  ] }];
  const markup = renderToStaticMarkup(React.createElement(CheckIn, {sessions, onRefresh() {}}));
  assert.match(markup, /Paid Child/); assert.doesNotMatch(markup, /Interested Child|Interest only/);
  assert.match(markup, /Counter Child/); assert.match(markup, /Pay at counter/);
  assert.match(markup, /disabled=""[^>]*>Payment required<\/button>/);
  assert.equal((markup.match(/>Check in<\/button>/g) ?? []).length, 1);
  assert.doesNotMatch(markup, />Cancel|>Edit|>Register|\/staff\/families/);
  const staff = renderToStaticMarkup(React.createElement(CheckIn, {sessions, onRefresh() {}, allowManualRegistration:true}));
  assert.match(staff, /Register a walk-in family/);
});
test('staff cannot use legacy confirmation or payment overrides before any database write', async () => {
  for (const mode of ['finalize','create_payment_link']) {
    const api = loadModule('src/app/api/admin/families/[id]/classes/checkout/route.ts', {
      '@/lib/authz': { requireStaffContext: async () => ({ok:true,role:'staff',admin:{from(){throw new Error('Database must not be reached');}}}) },
      crypto:{}, '@/lib/square':{}, '@/lib/class-waitlist':{}, '@/lib/admin-notifications':{}, '@/lib/family-profile':{}, '@/lib/logger':{},
    });
    const response = await api.POST({json:async()=>({mode,person_id:'child',items:[{class_id:'art'}]})},{params:{id:'family'}});
    assert.equal(response.status,403);
  }
});
