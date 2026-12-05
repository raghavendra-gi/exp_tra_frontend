// Run with:  node --test src/utils/expenseNo.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { expenseNo } from './format.js';

const row = { id: 104, emp_no: 29 };

test('an employee sees their own running number', () => {
  assert.equal(expenseNo(row, false), 29);
});

test('an approver always sees the shared ID', () => {
  assert.equal(expenseNo(row, true), 104);
});

test('a row without emp_no (an old cached copy) falls back to the ID instead of showing nothing', () => {
  assert.equal(expenseNo({ id: 104 }, false), 104);
  assert.equal(expenseNo({ id: 104, emp_no: null }, false), 104);
});

test('missing data does not throw', () => {
  assert.equal(expenseNo(undefined, false), undefined);
  assert.equal(expenseNo(null, true), undefined);
});
