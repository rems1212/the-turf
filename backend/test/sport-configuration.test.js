import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { test } from 'node:test';
import { defaultSportsCatalog } from '../src/data/sportsCatalog.js';
import SportConfiguration from '../src/models/SportConfiguration.js';
import { validateTournamentPayload } from '../src/utils/tournamentValidation.js';
import { resolveTournamentSportConfiguration } from '../src/utils/tournamentSportConfiguration.js';

test('default sports catalog validates with at least one usable event per sport', async () => {
  assert.equal(defaultSportsCatalog.length, 7);
  for (const sport of defaultSportsCatalog) {
    const configuration = new SportConfiguration(sport);
    await configuration.validate();
    assert.ok(configuration.formats.length > 0, `${sport.name} should have an event`);
    assert.equal(new Set(configuration.formats.map(({ key }) => key)).size, configuration.formats.length);
  }
});

test('tournament validation accepts selected events and event-specific rule overrides', () => {
  const result = validateTournamentPayload({
    sport: 'Tennis',
    sportConfigKey: 'tennis',
    selectedEventKeys: ['mixed-doubles'],
    eventOverrides: {
      'mixed-doubles': {
        capacity: '16',
        entryFee: '250',
        minimumPlayers: '2',
        maximumPlayers: '2',
        genderEligibility: 'mixed',
        mixedComposition: [{ gender: 'male', count: 1 }, { gender: 'female', count: 1 }],
      },
    },
  }, { partial: true });

  assert.equal(result.sportConfigKey, 'tennis');
  assert.deepEqual(result.selectedEventKeys, ['mixed-doubles']);
  assert.equal(result.eventOverrides['mixed-doubles'].capacity, 16);
  assert.equal(result.eventOverrides['mixed-doubles'].entryFee, 250);
});

test('tournament validation rejects malformed event selections and overrides', () => {
  assert.throws(() => validateTournamentPayload({
    sportConfigKey: 'football',
    selectedEventKeys: ['team', 'TEAM'],
  }, { partial: true }), /cannot be duplicated/i);

  assert.throws(() => validateTournamentPayload({
    selectedEventKeys: ['bad key'],
  }, { partial: true }), /valid tournament event/i);

  assert.throws(() => validateTournamentPayload({
    eventOverrides: { team: { minimumPlayers: 12, maximumPlayers: 10 } },
  }, { partial: true }), /minimum players cannot exceed maximum/i);

  assert.throws(() => validateTournamentPayload({
    eventOverrides: { team: { captainEmailVerified: true } },
  }, { partial: true }), /unsupported event override/i);
});

test('legacy tournament payloads remain valid without a sport configuration', () => {
  const result = validateTournamentPayload({
    name: 'Legacy Cricket Cup',
    sport: 'Cricket',
    city: 'Vadodara',
    turf: new mongoose.Types.ObjectId().toString(),
    status: 'draft',
    startDate: '2035-02-01',
  });
  assert.equal(result.sport, 'Cricket');
  assert.equal(result.registrationType, 'Team');
  assert.equal(result.teamCapacity, 0);
});

test('sport resolver accepts matching tournament and event keys', async () => {
  const originalFindOne = SportConfiguration.findOne;
  SportConfiguration.findOne = () => ({
    select: () => ({ lean: async () => ({ key: 'tennis', name: 'Tennis', active: true }) }),
  });
  try {
    const sport = await resolveTournamentSportConfiguration({
      sport: 'Tennis',
      sportConfigKey: 'tennis',
      events: [{ key: 'mixed-doubles', configurationSnapshot: { sportKey: 'tennis' } }],
    }, { event: { key: 'mixed-doubles', configurationSnapshot: { sportKey: 'tennis' } } });
    assert.equal(sport.key, 'tennis');
  } finally {
    SportConfiguration.findOne = originalFindOne;
  }
});

test('sport resolver rejects conflicting and invalid explicit references', async () => {
  const originalFindOne = SportConfiguration.findOne;
  let lookups = 0;
  SportConfiguration.findOne = () => ({
    select: () => ({ lean: async () => { lookups += 1; return null; } }),
  });
  try {
    await assert.rejects(() => resolveTournamentSportConfiguration({
      sportConfigKey: 'tennis',
      events: [{ key: 'football-team', configurationSnapshot: { sportKey: 'football' } }],
    }), /conflict/i);
    await assert.rejects(() => resolveTournamentSportConfiguration({
      sportConfigKey: 'tennis',
      events: [{ key: 'invalid', configurationSnapshot: { sportKey: 'not-a-sport' } }],
    }), /conflict/i);
    assert.equal(lookups, 0);
  } finally {
    SportConfiguration.findOne = originalFindOne;
  }
});

test('sport resolver uses a valid event key when the primary key is missing', async () => {
  const originalFindOne = SportConfiguration.findOne;
  SportConfiguration.findOne = () => ({
    select: () => ({ lean: async () => ({ key: 'football', name: 'Football', active: true }) }),
  });
  try {
    const sport = await resolveTournamentSportConfiguration({
      sport: 'Football',
      events: [{ key: 'team', configurationSnapshot: { sportKey: 'football' } }],
    }, { event: { key: 'team', configurationSnapshot: { sportKey: 'football' } } });
    assert.equal(sport.key, 'football');
  } finally {
    SportConfiguration.findOne = originalFindOne;
  }
});

test('sport resolver preserves exact unique legacy name fallback', async () => {
  const originalFind = SportConfiguration.find;
  SportConfiguration.find = () => ({
    select: () => ({ lean: async () => [{ key: 'cricket', name: 'Cricket', active: true }] }),
  });
  try {
    const sport = await resolveTournamentSportConfiguration({ sport: 'Cricket', events: [] });
    assert.equal(sport.key, 'cricket');
  } finally {
    SportConfiguration.find = originalFind;
  }
});

test('sport resolver rejects missing and ambiguous legacy sport names', async () => {
  const originalFind = SportConfiguration.find;
  SportConfiguration.find = () => ({
    select: () => ({ lean: async () => [
      { key: 'one', name: 'Cricket', active: true },
      { key: 'two', name: 'Cricket', active: true },
    ] }),
  });
  try {
    await assert.rejects(() => resolveTournamentSportConfiguration({ sport: 'Cricket', events: [] }), /multiple/i);
    await assert.rejects(() => resolveTournamentSportConfiguration({ sport: '', events: [] }), /cannot be resolved/i);
  } finally {
    SportConfiguration.find = originalFind;
  }
});
