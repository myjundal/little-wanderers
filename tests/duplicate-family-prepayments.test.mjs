import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSquareModules } from './helpers/admission-pos-harness.mjs';
import { memoryAdmin } from './helpers/family-memory-admin.mjs';

const { load } = loadSquareModules();
const { duplicateFamilyChildren } = load('src/lib/duplicate-family-prepayments.ts');
const { getAdmissionPrepayments } = load('src/lib/admission-prepayments.ts');
const date = '2026-12-31T14:01:24Z';
const source = { id: 'online', email: 'parent@example.com', phone: '+18605551234' };
const target = { id: 'desk', email: ' Parent@Example.com ', phone: '(860) 555-1234' };
const person = (id, household_id, role, first_name, birthdate = null) => ({ id, household_id, role, first_name, last_name: 'Example', birthdate });
const people = [person('online-adult', 'online', 'adult', 'Sarah'), person('desk-adult', 'desk', 'adult', 'Sarah'),
  person('online-child', 'online', 'child', 'Brynn', '2025-02-01'), person('desk-child', 'desk', 'child', 'Brynn', '2025-02-01'),
  person('online-sibling', 'online', 'child', 'Mila', '2022-02-24'), person('desk-sibling', 'desk', 'child', 'Mila', '2022-02-24')];
const visit = { id: 'arrival', person_id: 'desk-child', household_id: 'desk', checked_in_at: date, payment_status: 'due', price_cents: 1600, square_environment: null };
const booking = { id: 'reservation', household_id: 'online', child_ids: ['online-child', 'online-sibling'], slot_id: 'today', square_order_id: 'receipt', payment_status: 'paid', payment_environment: 'production', status: 'reserved' };
function fixture() {
  return memoryAdmin(structuredClone({ households: [source, target], people, checkins: [visit], open_play_reservations: [booking],
    open_play_reservation_slots: [{ id: 'today', starts_at: '2026-12-31T14:00:00Z' }] }));
}

test('online prepayment follows the same children on a duplicate desk family without changing records', async () => {
  const db = fixture(), before = structuredClone(db.tables);
  const shown = await getAdmissionPrepayments(db, db.tables.checkins, 'production');
  assert.equal(shown[0].payment_status, 'prepaid');
  assert.equal(shown[0].price_cents, 0);
  assert.deepEqual(db.tables, before);
  assert.equal(db.writes.length, 0);
  // Also works in historical check-in views, using visit day, not server day.
  for (const row of db.tables.checkins) row.checked_in_at = '2026-12-16T14:00:00Z';
  db.tables.open_play_reservation_slots[0].starts_at = '2026-12-16T14:00:00Z';
  assert.equal((await getAdmissionPrepayments(db, db.tables.checkins, 'production'))[0].payment_status, 'prepaid');
});

test('identity requires a matching contact, guardian and every reserved child with a unique exact birthday', () => {
  assert.equal(duplicateFamilyChildren(source, target, people, booking.child_ids).size, 2);
  assert.equal(duplicateFamilyChildren(source, { ...target, phone: null }, people, booking.child_ids).size, 2);
  for (const family of [{ ...target, email: null, phone: null }, { ...target, email: 'different@example.com' }, { ...target, phone: '+18605559999' }])
    assert.equal(duplicateFamilyChildren(source, family, people, booking.child_ids), null);
  for (const patch of [{ birthdate: null }, { birthdate: '2025-02-02' }, { first_name: 'Other' }, { last_name: '' }]) {
    const roster = people.map(person => person.id === 'desk-child' ? { ...person, ...patch } : person);
    assert.equal(duplicateFamilyChildren(source, target, roster, booking.child_ids), null);
  }
  assert.equal(duplicateFamilyChildren(source, target, people.filter(person => person.id !== 'desk-adult'), booking.child_ids), null);
  assert.equal(duplicateFamilyChildren(source, target, [...people, { ...people[3], id: 'ambiguous' }], booking.child_ids), null);
  assert.equal(duplicateFamilyChildren(source, target, people, ['online-child', 'missing-child']), null);
});

test('unpaid, cancelled, different-day, other-environment and unreserved children stay unpaid', async () => {
  for (const patch of [{ payment_status: 'due' }, { status: 'cancelled' }, { payment_environment: 'sandbox' }, { square_order_id: null }, { child_ids: ['online-sibling'] }]) {
    const db = fixture(); Object.assign(db.tables.open_play_reservations[0], patch);
    assert.equal((await getAdmissionPrepayments(db, db.tables.checkins, 'production'))[0].payment_status, 'due');
  }
  const db = fixture(); db.tables.open_play_reservation_slots[0].starts_at = '2027-01-01T05:00:00Z';
  assert.equal((await getAdmissionPrepayments(db, db.tables.checkins, 'production'))[0].payment_status, 'due');
});

test('one reservation cannot cover attendance on both family records or two duplicate arrivals', async () => {
  for (const person_id of ['online-child', 'desk-child']) {
    const db = fixture(); db.tables.checkins.push({ ...visit, id: 'duplicate', person_id });
    await assert.rejects(getAdmissionPrepayments(db, [db.tables.checkins[0]], 'production'), /needs review/);
  }
  const db = fixture(); db.tables.open_play_reservations.push({ ...booking, id: 'ambiguous', square_order_id: 'another-receipt' });
  await assert.rejects(getAdmissionPrepayments(db, db.tables.checkins, 'production'), /needs review/);
});

test('a failed identity lookup stops collection instead of displaying an unverified amount due', async () => {
  const db = fixture(); db.failNext('households');
  await assert.rejects(getAdmissionPrepayments(db, db.tables.checkins, 'production'), /needs review/);
});
