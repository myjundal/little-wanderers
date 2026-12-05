import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSquareModules } from './helpers/admission-pos-harness.mjs';
const { load } = loadSquareModules();
const { openPlayAgeAmount, isFreeOpenPlayAge } = load('src/lib/open-play-age-pricing.ts');
const { softOpeningAmount } = load('src/lib/soft-opening-pricing.ts');
const { projectInfantSiblingAdmission } = load('src/lib/infant-sibling-admission.ts');
const day = '2026-12-05';
const child = (id, birthdate) => ({ id, birthdate });

test('the whole sixth month is free alone or with siblings; seven months begins the $10 rate', () => {
  for (const [birthdate, expected] of [['2026-06-05', 0], ['2026-05-06', 0], ['2026-05-05', 1000], ['2025-12-06', 1000], ['2025-12-05', 1600]]) {
    const children = [child('first', birthdate)];
    assert.equal(openPlayAgeAmount(children, day), expected, birthdate);
    assert.equal(softOpeningAmount(['first'], [], day, children), expected, birthdate);
    const visits = projectInfantSiblingAdmission([{ id: 'visit', person_id: 'first', price_cents: 1600, payment_status: 'due', checked_in_at: `${day}T15:00:00Z` }], [{ ...children[0], household_id: 'family', role: 'child' }], 'production');
    assert.equal(visits[0].price_cents, expected, birthdate);
    assert.equal(visits[0].payment_status, expected === 0 ? 'covered' : 'due');
  }
  const children = [child('baby', '2026-06-05'), child('infant', '2026-05-05'), child('older', '2023-01-01')];
  assert.equal(openPlayAgeAmount(children, day), 2600);
  assert.equal(openPlayAgeAmount([...children].reverse(), day), 2600);
  assert.equal(openPlayAgeAmount(children, day, new Set(['older'])), 1000);
  assert.equal(openPlayAgeAmount([children[0], { ...children[0], id: 'twin' }], day), 0);
});

test('month ends and leap birthdays clamp; missing, invalid and future birthdays do not receive free admission', () => {
  assert.equal(isFreeOpenPlayAge('2026-07-31', '2027-02-27'), true);
  assert.equal(isFreeOpenPlayAge('2026-07-31', '2027-02-28'), false);
  assert.equal(isFreeOpenPlayAge('2027-07-31', '2028-02-28'), true);
  assert.equal(isFreeOpenPlayAge('2027-07-31', '2028-02-29'), false);
  for (const birthday of [null, 'invalid', '2026-02-30', '2027-01-01']) assert.equal(openPlayAgeAmount([child('invalid', birthday)], day), 1600);
});

test('historical visits and frozen or completed receipts retain the original pricing', () => {
  assert.equal(openPlayAgeAmount([child('six', '2026-06-04')], '2026-12-04'), 1000);
  const people = [{ ...child('six', '2026-06-05'), household_id: 'family', role: 'child' }];
  for (const payment_status of ['paid', 'prepaid', 'walkin_paid', 'covered']) {
    const visit = { id: 'visit', person_id: 'six', price_cents: 1600, payment_status, checked_in_at: `${day}T15:00Z` };
    assert.equal(projectInfantSiblingAdmission([visit], people, 'production')[0].price_cents, 1600);
  }
  const visit = { id: 'visit', person_id: 'six', price_cents: 1600, payment_status: 'due', checked_in_at: `${day}T15:00Z` };
  assert.equal(projectInfantSiblingAdmission([visit], people, 'production', new Set(['visit']))[0].price_cents, 1600);
});
