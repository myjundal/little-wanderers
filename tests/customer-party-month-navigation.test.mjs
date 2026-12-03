import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { loadModule } from './helpers/class-preregistration-harness.mjs';

function harness(props = {}) {
  const hooks = []; let cursor = 0, tree;
  const react = { ...React,
    useMemo: fn => fn(),
    useState(initial) {
      const i = cursor++;
      if (!(i in hooks)) hooks[i] = typeof initial === 'function' ? initial() : initial;
      return [hooks[i], next => { hooks[i] = typeof next === 'function' ? next(hooks[i]) : next; }];
    },
  };
  const Calendar = loadModule('src/components/calendar/AvailabilityCalendar.tsx', { react }, { React: react }).default;
  const render = () => { cursor = 0; tree = Calendar({ title: 'Parties', slots: [], timeZone: 'America/New_York', initialMonth: '2026-12', ...props }); };
  const all = predicate => {
    const found = []; const visit = node => {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!React.isValidElement(node)) return;
      if (predicate(node)) found.push(node);
      visit(node.props.children);
    }; visit(tree); return found;
  };
  render(); return { render, all };
}

test('December to January navigation shows the correct month in American and Asian browser time zones', () => {
  const original = process.env.TZ;
  try {
    for (const zone of ['America/New_York', 'America/Los_Angeles', 'Asia/Seoul', 'Asia/Kolkata']) {
      process.env.TZ = zone;
      const h = harness();
      assert.equal(h.all(n => n.type === 'b')[0].props.children, 'December 2026', zone);
      h.all(n => n.props['aria-label'] === 'Next month')[0].props.onClick(); h.render();
      assert.equal(h.all(n => n.type === 'b')[0].props.children, 'January 2027', zone);
      h.all(n => n.props['aria-label'] === 'Previous month')[0].props.onClick(); h.render();
      assert.equal(h.all(n => n.type === 'b')[0].props.children, 'December 2026', zone);
    }
  } finally { if (original === undefined) delete process.env.TZ; else process.env.TZ = original; }
});

test('customers can choose January directly and both navigation buttons stay out of form submission', () => {
  const selected = [];
  const h = harness({ showMonthPicker: true, visibleWeekdays: [5, 6, 0], onSlotSelect: slot => selected.push(slot), slots: [
    { id: 'jan10', start: '2027-01-10T15:00:00Z', end: '2027-01-10T18:00:00Z', label: 'Available party slot', status: 'available' },
  ] });
  let picker = h.all(n => n.props['aria-label'] === 'Choose calendar month')[0];
  assert.equal(picker.props.value, '2026-12');
  assert.equal(h.all(n => n.type === 'option' && n.props.value === '2027-01')[0].props.children, 'Jan 2027');
  picker.props.onChange({ target: { value: '2027-01' } }); h.render();
  picker = h.all(n => n.props['aria-label'] === 'Choose calendar month')[0];
  assert.equal(picker.props.value, '2027-01');
  const slot = h.all(n => n.type === 'button' && n.props.title === 'Available party slot (Available)')[0];
  slot.props.onClick(); assert.equal(selected[0].id, 'jan10');
  for (const name of ['Previous month', 'Next month']) {
    const button = h.all(n => n.props['aria-label'] === name)[0];
    assert.equal(button.props.type, 'button'); assert.equal(button.props.style.flexShrink, 0);
    assert.equal(button.props.style.width, 44);
  }
  h.all(n => n.props['aria-label'] === 'Previous month')[0].props.onClick(); h.render();
  assert.equal(h.all(n => n.props['aria-label'] === 'Choose calendar month')[0].props.value, '2026-12');
});
