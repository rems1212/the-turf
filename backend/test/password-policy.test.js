import assert from 'node:assert/strict';
import test from 'node:test';
import { isValidPassword } from '../src/utils/passwordPolicy.js';

test('password policy accepts 4-12 characters containing a letter or number', () => {
  assert.equal(isValidPassword('a1!@'), true);
  assert.equal(isValidPassword('1234'), true);
  assert.equal(isValidPassword('abcdefghijk1'), true);
});

test('password policy rejects out-of-range and special-only passwords', () => {
  assert.equal(isValidPassword('a1!'), false);
  assert.equal(isValidPassword('abcdefghijklm'), false);
  assert.equal(isValidPassword('!@#$'), false);
  assert.equal(isValidPassword(''), false);
  assert.equal(isValidPassword(null), false);
});