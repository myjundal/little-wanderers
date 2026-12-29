import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import React from 'react';

export function loadModule(filename, mocks = {}, globals = {}) {
  const exports = {};
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText;
  vm.runInNewContext(source, {
    exports, require: name => {
      // Private notes have their own authorization/database tests; unrelated
      // page tests do not run their network requests or nested React hooks.
      if (!(name in mocks) && name === '@/components/staff/FamilyStaffNotes') return () => null;
      if (!(name in mocks) && name === '@/components/staff/FamilyStaffNotesQuickEdit') return () => null;
      if (!(name in mocks) && name === '@/components/staff/FamilyStaffFlags') return {
        __esModule: true, default: () => null, useFamilyStaffFlags: () => ({ flags: {}, error: '' }),
      };
      if (!(name in mocks) && name === '@/lib/visible-polling') return {
        startVisiblePolling: (refresh, interval, { immediate = true } = {}) => {
          const run = () => { if (!globals.document?.hidden) void refresh(); };
          const timer = globals.window?.setInterval?.(run, interval);
          // Component tests exercise refresh results; the scheduler and browser
          // lifecycle are exercised with real event targets in vercel-usage.test.
          if (interval === 60000) {
            globals.window?.addEventListener?.('focus', run);
            globals.document?.addEventListener?.('visibilitychange', run);
          }
          if (immediate) run();
          return () => { globals.window?.clearInterval?.(timer); };
        },
      };
      if (!(name in mocks) && name === 'next/cache') return { revalidateTag() {} };
      if (!(name in mocks) && /ClassCounterPayment$/.test(name)) return function ClassCounterPaymentStub() { return React.createElement('button', null, 'Pay at counter'); };
      if (!(name in mocks) && name === '@/lib/studio-location') return loadModule('src/lib/studio-location.ts');
      if (!(name in mocks) && name === '@/lib/class-rosters') return loadModule('src/lib/class-rosters.ts');
      if (!(name in mocks) && name === '@/lib/january-theatre') return loadModule('src/lib/january-theatre.ts');
      if (!(name in mocks) && name === '@/lib/january-music') return loadModule('src/lib/january-music.ts');
      if (!(name in mocks) && name === '@/lib/january-ballet') return loadModule('src/lib/january-ballet.ts');
      if (!(name in mocks) && name === '@/lib/january-spanish') return loadModule('src/lib/january-spanish.ts');
      if (!(name in mocks)) throw new Error(`Unexpected import: ${name}`);
      return mocks[name];
    },
    Response, URL, URLSearchParams, Date, Error, ...globals,
  }, { filename });
  return exports;
}

export const classConfig = loadModule('src/lib/class-config.ts');
export const fixtureClass = {
  id: 'painting', title: 'Little Hands, Big Canvases', category: 'Art',
  start_time: '2099-11-12T22:00:00Z', end_time: '2099-11-12T22:45:00Z',
  duration_minutes: 45, instructor_name: 'Ms. Jamie', description: 'Painting together.',
  age_range: '2–4 years', caregiver_participation: 'Caregiver required',
  schedule_note: null, schedule_label: 'Thursdays at 5pm', capacity: 7,
  price_cents: 15000, booked_count: 7, seats_left: 0, waitlist_count: 2,
  is_popular: false, recommended_class_ids: [], status: 'scheduled',
};
export const fixtureChild = { id: 'child', first_name: 'Sam', last_name: 'Family', birthdate: '2023-01-01' };

export async function classPageHarness({
  classItems = [fixtureClass],
  guardian = { first_name: 'Parent', last_name: 'Family' },
  children = [fixtureChild],
  register = async () => Response.json({ ok: true, id: 'registration', status: 'preregistered', email: { ok: true } }),
  saveChild = async () => Response.json({ ok: true, child: fixtureChild }),
  failRefresh = false,
} = {}) {
  const hooks = [];
  let cursor = 0;
  let tree;
  const effects = [];
  const requests = [];
  let focused;
  let posted = false;
  const memo = (factory, deps) => {
    const index = cursor++;
    if (!hooks[index] || !deps || deps.some((value, i) => !Object.is(value, hooks[index].deps?.[i]))) {
      hooks[index] = { value: factory(), deps };
    }
    return hooks[index].value;
  };
  const toast = function ActionToast() {};
  const react = {
    ...React,
    useState(initial) {
      const index = cursor++;
      if (!(index in hooks)) hooks[index] = { value: typeof initial === 'function' ? initial() : initial };
      return [hooks[index].value, update => {
        hooks[index].value = typeof update === 'function' ? update(hooks[index].value) : update;
      }];
    },
    useRef: initial => memo(() => ({ current: initial }), []),
    useMemo: memo,
    useCallback: (fn, deps) => memo(() => fn, deps),
    useEffect(fn, deps) {
      memo(() => { effects.push(fn); }, deps);
    },
  };
  const page = loadModule('src/app/landing/classschedule/page.tsx', {
    react,
    'next/link': function Link() {},
    '@/lib/class-config': classConfig,
    '@/components/classes/ClassDescription': function Description() {},
    '@/components/classes/class-registration.module.css': {},
    '@/lib/public-classes': loadModule('src/lib/public-classes.ts'),
    '@/lib/child-age': loadModule('src/lib/child-age.ts'),
    '@/lib/supabase/browser': {},
    '@/components/ui/ActionToast': toast,
    '@/components/classes/PreRegistrationNotice': function Notice() {},
    '@/components/classes/ClassSeriesPaymentChoice': function PaymentChoice() {},
    '@/components/classes/ClassDateBooking': function DateBooking() {},
    '@/components/classes/JanuarySeriesInterest': function JanuaryInterest() {},
  }, {
    React: react,
    document: { getElementById: id => ({ scrollIntoView() {}, focus() { focused = id; } }) },
    window: { location: { search: '' }, setInterval() {}, clearInterval() {}, setTimeout() {} },
    fetch: async (url, options) => {
      requests.push({ url, options });
      if (url === '/api/classes/register') { posted = true; return register(options); }
      if (url === '/api/family/children') return saveChild(options);
      if (posted && failRefresh) throw new Error('Refresh offline');
      if (url.startsWith('/api/classes?')) return Response.json({ ok: true, items: classItems });
      if (url.startsWith('/api/classes/my')) return Response.json({ ok: true, items: [] });
      if (url.startsWith('/api/family/profile')) return Response.json({ ok: true, guardian, children });
      throw new Error(`Unexpected request: ${url}`);
    },
  }).default;
  const render = () => {
    cursor = 0;
    tree = page();
    effects.splice(0).forEach(effect => effect());
  };
  const flush = async () => {
    for (let i = 0; i < 4; i++) {
      await new Promise(resolve => setImmediate(resolve));
      render();
    }
  };
  const all = predicate => {
    const found = [];
    const visit = node => {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!React.isValidElement(node)) return;
      if (predicate(node)) found.push(node);
      visit(node.props.children);
    };
    visit(tree);
    return found;
  };
  const button = () => all(node => node.type === 'button' && /^(Pay at counter|Pay at counter selected|Seat confirmed|Saving\.\.\.)$/.test(node.props.children))[0];
  render();
  await flush();
  return {
    requests, flush, button,
    summaries: () => all(node => node.type === 'summary').map(node => node.props.children),
    clickPayNow: () => { const pay = all(node => node.type === 'button' && node.props.children === 'Pay now to confirm seat')[0]; pay.props.onClick(); render(); },
    bookingProps: () => all(node => node.type.name === 'DateBooking')[0].props,
    click: () => button().props.onClick(),
    field(id, value) {
      const input = all(node => node.props.id === id)[0];
      if (!input) throw new Error(`Missing field: ${id}`);
      input.props.onChange({ target: { value } });
      render();
    },
    get focused() { return focused; },
    get toast() { return all(node => node.type === toast)[0].props; },
    feedback: () => all(node => node.props.role === 'alert' || node.props.role === 'status').map(node => node.props.children).join(' '),
  };
}
