import test from 'node:test';
import assert from 'node:assert/strict';

import { getPageNumbers } from '../src/components/paginationUtils.js';

test('pagination shows every page when the total is small', () => {
  assert.deepEqual(getPageNumbers(2, 4), [1, 2, 3, 4]);
});

test('pagination keeps current neighbors and endpoints for long lists', () => {
  assert.deepEqual(getPageNumbers(1, 10), [1, 2, 3, 'end-ellipsis', 10]);
  assert.deepEqual(getPageNumbers(6, 10), [1, 'start-ellipsis', 5, 6, 7, 'end-ellipsis', 10]);
  assert.deepEqual(getPageNumbers(10, 10), [1, 'start-ellipsis', 8, 9, 10]);
});
