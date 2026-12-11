import test from 'node:test';
import assert from 'node:assert/strict';
import { formatPlayerDisplayName, getPlayerSports } from '../src/data/playerDirectory.js';

test('formats display names without changing mixed-case names', () => {
  assert.equal(formatPlayerDisplayName({ fullName: 'hetal patel' }), 'Hetal Patel');
  assert.equal(formatPlayerDisplayName({ fullName: 'RAMESH SUTHAR' }), 'Ramesh Suthar');
  assert.equal(formatPlayerDisplayName({ fullName: 'McDonald O’Neil' }), 'McDonald O’Neil');
});

test('returns unique non-empty sports for a public player profile', () => {
  assert.deepEqual(getPlayerSports({
    sportId: 'Cricket',
    sportIds: ['cricket', 'football'],
    sports: ['Football', 'Tennis'],
  }), ['Cricket', 'Football', 'Tennis']);
});
