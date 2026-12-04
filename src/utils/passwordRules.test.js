// Run with:  node --test src/utils/passwordRules.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { passwordProblem, cleanCode, friendlyError } from './passwordRules.js';

test('passwords: length rules match the server', () => {
  assert.match(passwordProblem(''), /at least 8/);
  assert.match(passwordProblem('1234567'), /at least 8/);
  assert.equal(passwordProblem('12345678'), '');
  assert.equal(passwordProblem('x'.repeat(72)), '');
  assert.match(passwordProblem('x'.repeat(73)), /too long/);
  assert.match(passwordProblem(undefined), /at least 8/);
});

test('passwords: the limit counts bytes, not characters (bcrypt reads bytes)', () => {
  assert.equal(passwordProblem('é'.repeat(36)), '');                 // 36 chars = 72 bytes
  assert.match(passwordProblem('é'.repeat(37)), /too long/);          // 37 chars = 74 bytes
});

test('code: only the six digits are kept', () => {
  assert.equal(cleanCode('123456'), '123456');
  assert.equal(cleanCode('123 456'), '123456');
  assert.equal(cleanCode('123-456'), '123456');
  assert.equal(cleanCode(' 12a3b4c5d6 '), '123456');
  assert.equal(cleanCode('12345678'), '123456');
  assert.equal(cleanCode(null), '');
});

test('errors: readable text only', () => {
  assert.equal(friendlyError(new Error('This code or link is invalid or has expired.'), 'x'), 'This code or link is invalid or has expired.');
  assert.equal(friendlyError(new Error('[object Object]'), 'Try again.'), 'Try again.');
  assert.equal(friendlyError(new Error(''), 'Try again.'), 'Try again.');
  assert.equal(friendlyError(undefined, 'Try again.'), 'Try again.');
});
