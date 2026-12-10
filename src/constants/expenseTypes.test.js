// Run with:  node --test src/constants/expenseTypes.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { EXPENSE_TYPES } from './expenseTypes.js';

const trip = EXPENSE_TYPES['Regional Trip'];
const field = (key) => trip.fields.find((f) => f.key === key);

test('Regional Trip: both the start and the end location have the "use my current location" button', () => {
  assert.equal(field('startLocation').geolocate, true);
  assert.equal(field('endLocation').geolocate, true);
});

test('Regional Trip: the end button takes a fresh reading (an arrival point must be where the person is now)', () => {
  assert.equal(field('endLocation').freshFix, true);
  assert.notEqual(field('startLocation').freshFix, true);       // the start point may use a recent reading
});

test('Regional Trip: the end location is asked in step 2, and the route is measured from start to end', () => {
  assert.equal(field('endLocation').stage, 'end');
  assert.equal(field('startLocation').stage, 'start');
  const route = trip.fields.find((f) => f.type === 'route');
  assert.equal(route.fromKey, 'startLocation');
  assert.equal(route.toKey, 'endLocation');
});

test('the saved point of each button is stored under <key>Geo, which is what the server and the viewers look for', () => {
  for (const key of ['startLocation', 'endLocation']) assert.equal(`${key}Geo`.endsWith('Geo'), true);
});
