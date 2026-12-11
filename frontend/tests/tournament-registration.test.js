import assert from 'node:assert/strict';
import test from 'node:test';
import {
  findActiveIndividualRegistration,
  findActiveTeamRegistration,
} from '../src/data/tournamentRegistration.js';

const registrations = [
  {
    tournament: { _id: 'tournament-1' },
    eventKey: 'singles',
    registrationType: 'Individual',
    status: 'confirmed',
    player: 'player-1',
  },
  {
    tournament: 'tournament-1',
    eventKey: 'doubles',
    registrationType: 'Team',
    team: { _id: 'team-1' },
    status: 'confirmed',
  },
  {
    tournament: 'tournament-1',
    eventKey: 'singles',
    registrationType: 'Team',
    team: 'team-2',
    status: 'cancelled',
  },
];

test('individual registration lookup is scoped to tournament, event, type, and active status', () => {
  assert.equal(
    findActiveIndividualRegistration(registrations, 'tournament-1', 'singles'),
    registrations[0],
  );
  assert.equal(findActiveIndividualRegistration(registrations, 'tournament-1', 'doubles'), null);
  assert.equal(findActiveIndividualRegistration(registrations, 'tournament-2', 'singles'), null);
});

test('team registration lookup does not treat another event as a duplicate', () => {
  assert.equal(
    findActiveTeamRegistration(registrations, 'tournament-1', 'doubles', 'team-1'),
    registrations[1],
  );
  assert.equal(findActiveTeamRegistration(registrations, 'tournament-1', 'singles', 'team-1'), null);
  assert.equal(findActiveTeamRegistration(registrations, 'tournament-1', 'singles', 'team-2'), null);
});
