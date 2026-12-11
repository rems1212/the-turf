import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getTournamentEventSnapshotError,
  validateTournamentTeamLineup,
} from '../src/utils/tournamentTeamLineup.js';

const makeLineup = (total, starters) => ({
  participants: Array.from({ length: total }, (_, index) => ({
    id: String(index),
    status: index < starters ? 'starter' : 'reserve',
  })),
});

const teamFormat = (overrides = {}) => ({
  key: 'team',
  registrationType: 'Team',
  eventType: 'team',
  minimumPlayers: 11,
  captainRequired: false,
  genderEligibility: 'open',
  mixedComposition: [],
  roles: [],
  positions: [],
  positionRoles: [],
  specializations: [],
  weaponCategories: [],
  disciplines: [],
  formations: [],
  partnerConfirmationRequired: false,
  specializationRequired: false,
  ...overrides,
});

test('configured 16-player event accepts sixteen and rejects an over-limit squad', () => {
  const format = teamFormat({
    startingPlayers: 11,
    maximumPlayers: 16,
    substitutes: 5,
  });

  assert.equal(validateTournamentTeamLineup({
    team: { members: Array(16).fill({}) },
    format,
    lineup: makeLineup(16, 11),
  }), null);
  assert.match(validateTournamentTeamLineup({
    team: { members: Array(17).fill({}) },
    format,
    lineup: makeLineup(17, 11),
  }), /at most 16 team participants/);
});

test('Football starter and substitute limits match the event format', () => {
  const format = teamFormat({
    startingPlayers: 11,
    substitutes: 5,
  });

  assert.match(validateTournamentTeamLineup({
    team: { members: Array(15).fill({}) },
    format,
    lineup: makeLineup(15, 10),
  }), /exactly 11 starting players/);
  assert.match(validateTournamentTeamLineup({
    team: { members: Array(17).fill({}) },
    format,
    lineup: makeLineup(17, 11),
  }), /at most 5 reserve or substitute players/);
});

test('squadSize is treated as the configured event maximum', () => {
  assert.match(validateTournamentTeamLineup({
    team: { members: Array(17).fill({}) },
    format: teamFormat({ startingPlayers: 11, squadSize: 16, substitutes: 5 }),
    lineup: makeLineup(17, 11),
  }), /at most 16 team participants/);
});

test('invalid event snapshots do not create a fallback registration configuration', () => {
  assert.match(getTournamentEventSnapshotError(undefined), /approved historical source/i);
  assert.match(getTournamentEventSnapshotError({ configurationSnapshot: null }), /approved historical source/i);
  assert.match(getTournamentEventSnapshotError({ configurationSnapshot: {} }), /approved historical source/i);
  assert.match(getTournamentEventSnapshotError({ configurationSnapshot: 'malformed' }), /approved historical source/i);
  assert.match(getTournamentEventSnapshotError({ configurationSnapshot: { format: null } }), /approved historical source/i);
  assert.equal(getTournamentEventSnapshotError({
    configurationSnapshot: { sportKey: 'football', format: teamFormat() },
  }), null);
});

test('missing and incomplete event formats fail with an actionable configuration error', () => {
  const team = { members: Array(11).fill({}) };
  assert.match(validateTournamentTeamLineup({
    team,
    format: undefined,
    eventType: 'team',
    lineup: makeLineup(11, 11),
  }), /approved historical source/i);
  assert.match(validateTournamentTeamLineup({
    team,
    format: teamFormat({ minimumPlayers: undefined }),
    eventType: 'team',
    lineup: makeLineup(11, 11),
  }), /approved historical source/i);
  assert.match(validateTournamentTeamLineup({
    team,
    format: teamFormat({ formations: 'not-an-array' }),
    eventType: 'team',
    lineup: makeLineup(11, 11),
  }), /approved historical source/i);
});

test('team formats without lineup rules do not require a submitted lineup', () => {
  const format = teamFormat({
    minimumPlayers: 2,
    startingPlayers: undefined,
    maximumPlayers: undefined,
    substitutes: undefined,
  });
  assert.equal(validateTournamentTeamLineup({
    team: { members: Array(2).fill({}) },
    format,
    eventType: 'team',
    lineup: undefined,
  }), null);
});

test('age category validates every team member and uses configured bounds', () => {
  const format = teamFormat({
    minimumPlayers: 2,
    startingPlayers: 2,
    maximumPlayers: 2,
    ageCategory: { key: 'under-18', label: 'Under 18', maximumAge: 17 },
  });
  const validTeam = {
    members: [
      { id: 'a', age: 16 },
      { id: 'b', age: 17 },
    ],
  };
  const validLineup = { participants: [
    { id: 'a', status: 'starter' },
    { id: 'b', status: 'starter' },
  ] };
  assert.equal(validateTournamentTeamLineup({ team: validTeam, format, lineup: validLineup }), null);
  assert.match(validateTournamentTeamLineup({
    team: { members: [{ id: 'a', age: 16 }, { id: 'b', age: 18 }] },
    format,
    lineup: validLineup,
  }), /Under 18 age category/);
});

test('mixed composition uses the configured male and female starter counts', () => {
  const format = teamFormat({
    minimumPlayers: 4,
    startingPlayers: 4,
    maximumPlayers: 4,
    genderEligibility: 'mixed',
    mixedComposition: [{ gender: 'male', count: 2 }, { gender: 'female', count: 2 }],
  });
  const team = { members: [
    { id: 'a', gender: 'male' },
    { id: 'b', gender: 'male' },
    { id: 'c', gender: 'female' },
    { id: 'd', gender: 'female' },
  ] };
  const validLineup = { participants: team.members.map(({ id }) => ({ id, status: 'starter' })) };
  assert.equal(validateTournamentTeamLineup({ team, format, lineup: validLineup }), null);

  const invalidLineup = { participants: [
    { id: 'a', status: 'starter' },
    { id: 'b', status: 'starter' },
    { id: 'c', status: 'starter' },
    { id: 'd', status: 'starter', gender: 'male' },
  ] };
  assert.match(validateTournamentTeamLineup({
    team: { ...team, members: team.members.map((member) => member.id === 'd' ? { ...member, gender: 'male' } : member) },
    format,
    lineup: invalidLineup,
  }), /required composition/);
});
