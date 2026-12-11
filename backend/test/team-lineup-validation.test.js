import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import test from 'node:test';
import { defaultSportsCatalog } from '../src/data/sportsCatalog.js';
import { validateTeamLineup } from '../src/utils/teamLineupValidation.js';

const eventFormat = (sportKey, formatKey) => defaultSportsCatalog
  .find(({ key }) => key === sportKey)
  .formats.find(({ key }) => key === formatKey);

const makeRoster = (count, genders = []) => {
  const memberships = Array.from({ length: count }, (_, index) => ({
    _id: new mongoose.Types.ObjectId(),
    role: index === 0 ? 'captain' : 'member',
    user: {
      _id: new mongoose.Types.ObjectId(),
      fullName: `Player ${index + 1}`,
      profile: { gender: genders[index] || 'male' },
    },
  }));
  const team = { guestMembers: [] };
  const selections = memberships.map(({ _id }, index) => ({
    id: String(_id),
    status: 'starter',
    ...(genders[index] ? {} : {}),
  }));
  return { team, memberships, selections };
};

test('cricket lineup accepts eleven assigned starters and four distinct reserves', () => {
  const format = eventFormat('cricket', 'team');
  const { team, memberships, selections } = makeRoster(15);
  const participants = selections.map((selection, index) => ({
    ...selection,
    status: index < 11 ? 'starter' : 'reserve',
    role: format.roles[index % format.roles.length],
    position: format.positions[index % format.positions.length],
    specialization: format.specializations[index % format.specializations.length],
  }));

  const lineup = validateTeamLineup({
    team,
    memberships,
    format,
    submitted: { participants },
  });

  assert.equal(lineup.participants.length, 15);
  assert.equal(lineup.participants.filter(({ status }) => status === 'starter').length, 11);
  assert.equal(lineup.participants.filter(({ status }) => status === 'reserve').length, 4);
});

test('cricket lineup rejects incorrect starter count and excess reserves', () => {
  const format = eventFormat('cricket', 'team');
  const { team, memberships, selections } = makeRoster(16);
  const participants = selections.map((selection, index) => ({
    ...selection,
    status: index < 10 ? 'starter' : 'reserve',
    role: 'Batsman',
    position: 'Opening Batsman',
    specialization: 'Batsman',
  }));

  assert.throws(() => validateTeamLineup({
    team,
    memberships,
    format,
    submitted: { participants },
  }), /at most 15/);
});

test('football lineup checks the configured formation and exactly one goalkeeper', () => {
  const format = eventFormat('football', 'team');
  const { team, memberships, selections } = makeRoster(11);
  const formation = format.formations.find(({ name }) => name === '4-3-3');
  const participantPositions = formation.positions.flatMap(({ position, count }) => Array(count).fill(position));
  const participants = selections.map((selection, index) => ({
    ...selection,
    role: format.positionRoles.find(({ position }) => position === participantPositions[index])?.roles[0] || 'Midfielder',
    position: participantPositions[index],
  }));

  const lineup = validateTeamLineup({
    team,
    memberships,
    format,
    submitted: { formation: formation.name, participants },
  });
  assert.equal(lineup.formation, '4-3-3');

  const invalid = participants.map((participant, index) => ({
    ...participant,
    role: index === 0 ? 'Midfielder' : participant.role,
  }));
  assert.throws(() => validateTeamLineup({
    team,
    memberships,
    format,
    submitted: { formation: formation.name, participants: invalid },
  }), /formation|goalkeeper|compatible/i);
});

test('football lineup rejects an invalid starting count and more than five substitutes', () => {
  const format = eventFormat('football', 'team');
  const formation = format.formations.find(({ name }) => name === '4-3-3');
  const startingPositions = formation.positions.flatMap(({ position, count }) => Array(count).fill(position));
  const makeParticipants = (memberships, starterCount) => memberships.map((membership, index) => {
    const position = startingPositions[index];
    return {
      id: String(membership._id),
      status: index < starterCount ? 'starter' : 'reserve',
      ...(index < starterCount ? {
        position,
        role: format.positionRoles.find((rule) => rule.position === position).roles[0],
      } : {}),
    };
  });

  const invalidStarters = makeRoster(15);
  assert.throws(() => validateTeamLineup({
    team: invalidStarters.team,
    memberships: invalidStarters.memberships,
    format,
    submitted: { participants: makeParticipants(invalidStarters.memberships, 10) },
  }), /exactly 11 starting players/);

  const excessSubstitutes = makeRoster(17);
  assert.throws(() => validateTeamLineup({
    team: excessSubstitutes.team,
    memberships: excessSubstitutes.memberships,
    format,
    submitted: { participants: makeParticipants(excessSubstitutes.memberships, 11) },
  }), /at most 5 reserve or substitute players/);
});

test('medley relay requires unique order and stroke assignment in relay sequence', () => {
  const format = eventFormat('swimming', 'medley-relay');
  const { team, memberships, selections } = makeRoster(4);
  const participants = selections.map((selection, index) => ({
    ...selection,
    specialization: ['Backstroke', 'Breaststroke', 'Butterfly', 'Freestyle'][index],
    relayOrder: index + 1,
  }));
  const lineup = validateTeamLineup({ team, memberships, format, submitted: { participants } });
  assert.deepEqual(lineup.participants.map(({ relayOrder }) => relayOrder), [1, 2, 3, 4]);

  assert.throws(() => validateTeamLineup({
    team,
    memberships,
    format,
    submitted: { participants: participants.map((participant) => ({ ...participant, relayOrder: 1 })) },
  }), /unique relay order/);
});

test('mixed relay enforces two male and two female starters', () => {
  const format = eventFormat('swimming', 'mixed-relay');
  const { team, memberships, selections } = makeRoster(4, ['male', 'male', 'female', 'female']);
  const participants = selections.map((selection, index) => ({ ...selection, relayOrder: index + 1 }));

  assert.equal(validateTeamLineup({ team, memberships, format, submitted: { participants } }).participants.length, 4);
  memberships[3].user.profile.gender = 'male';
  assert.throws(() => validateTeamLineup({
    team,
    memberships,
    format,
    submitted: { participants },
  }), /required composition/);
});

test('ordinary open-gender team events do not impose mixed-gender restrictions', () => {
  const format = { registrationType: 'Team', minimumPlayers: 2, genderEligibility: 'open' };
  const { team, memberships, selections } = makeRoster(2, ['male', 'male']);
  assert.equal(validateTeamLineup({ team, memberships, format, submitted: undefined }), null);
});
