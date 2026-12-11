import test from 'node:test';
import assert from 'node:assert/strict';
import { getTournamentEventFields } from '../src/admin/tournamentEventFields.js';

const fieldKeys = (fields) => ({
  numbers: fields.numberFields.map(({ key }) => key),
  json: fields.jsonFields.map(({ key }) => key),
  booleans: fields.booleanFields.map(({ key }) => key),
});

test('Cricket event fields show cricket squad rules and omit football-only rules', () => {
  const fields = getTournamentEventFields({
    minimumPlayers: 11,
    maximumPlayers: 15,
    startingPlayers: 11,
    squadSize: 15,
    reserves: 4,
    captainRequired: true,
    roles: ['Batsman', 'Bowler'],
    positions: ['Opening Batsman'],
    specializations: ['Wicketkeeper'],
  });
  const keys = fieldKeys(fields);

  assert.deepEqual(keys.numbers, [
    'capacity', 'entryFee', 'minimumPlayers', 'maximumPlayers', 'startingPlayers', 'squadSize', 'reserves',
  ]);
  assert.deepEqual(keys.json, ['roles', 'positions', 'specializations']);
  assert.deepEqual(keys.booleans, ['captainRequired']);
  assert.equal(fields.showGenderEligibility, false);
});

test('Football event fields include goalkeeper and substitutes without requiring catalog maximums', () => {
  const keys = fieldKeys(getTournamentEventFields({
    minimumPlayers: 11,
    startingPlayers: 11,
    substitutes: 5,
    goalkeeperCount: 1,
    captainRequired: true,
    roles: ['Goalkeeper', 'Defender'],
    positions: ['GK', 'CB'],
    positionRoles: [{ position: 'GK', roles: ['Goalkeeper'] }],
    formations: [{ name: 'Example' }],
  }));

  assert.ok(keys.numbers.includes('maximumPlayers'));
  assert.ok(keys.numbers.includes('squadSize'));
  assert.ok(keys.numbers.includes('substitutes'));
  assert.ok(keys.numbers.includes('goalkeeperCount'));
  assert.ok(!keys.numbers.includes('reserves'));
  assert.deepEqual(keys.json, ['roles', 'positions', 'formations', 'positionRoles']);
});

test('individual shooting events show configured shooting rules, not team lineup fields', () => {
  const keys = fieldKeys(getTournamentEventFields({
    minimumPlayers: 1,
    maximumPlayers: 1,
    genderEligibility: 'open',
    weaponCategories: ['Rifle', 'Pistol'],
    disciplines: [{ key: '10m-air-rifle', name: '10m Air Rifle', weaponCategory: 'Rifle' }],
    specializations: [],
  }));

  assert.deepEqual(keys.numbers, ['capacity', 'entryFee', 'minimumPlayers', 'maximumPlayers']);
  assert.deepEqual(keys.json, ['weaponCategories', 'disciplines']);
  assert.equal(keys.numbers.includes('goalkeeperCount'), false);
  assert.equal(getTournamentEventFields({ genderEligibility: 'open' }).showGenderEligibility, true);
});

test('mixed events show composition and preserve explicitly configured overrides', () => {
  const mixedFields = getTournamentEventFields({
    minimumPlayers: 2,
    maximumPlayers: 2,
    genderEligibility: 'mixed',
    mixedComposition: [{ gender: 'male', count: 1 }, { gender: 'female', count: 1 }],
    partnerConfirmationRequired: true,
  });
  const legacyOverrideFields = getTournamentEventFields(
    { minimumPlayers: 11, startingPlayers: 11 },
    { goalkeeperCount: 1 },
  );

  assert.deepEqual(mixedFields.jsonFields.map(({ key }) => key), ['mixedComposition']);
  assert.deepEqual(mixedFields.booleanFields.map(({ key }) => key), ['partnerConfirmationRequired']);
  assert.ok(legacyOverrideFields.numberFields.some(({ key }) => key === 'goalkeeperCount'));
});
