import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { after, before, beforeEach, test } from 'node:test';
import {
  cancelMatch,
  createMatch,
  getMatches,
  updateMatch,
} from '../src/controllers/matchController.js';
import Match from '../src/models/Match.js';
import Registration from '../src/models/Registration.js';
import SportConfiguration from '../src/models/SportConfiguration.js';
import Team from '../src/models/Team.js';
import Tournament from '../src/models/Tournament.js';
import Turf from '../src/models/Turf.js';
import User from '../src/models/User.js';
import { defaultSportsCatalog } from '../src/data/sportsCatalog.js';

process.env.MONGOMS_START_TIMEOUT ||= '30000';
const { MongoMemoryReplSet } = await import('mongodb-memory-server');

let replicaSet;

before(async () => {
  replicaSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(replicaSet.getUri(), { dbName: 'p1-match-policy-tests', autoIndex: true });
});

beforeEach(async () => {
  await mongoose.connection.dropDatabase();
  await Promise.all(Object.values(mongoose.connection.models).map((model) => model.syncIndexes()));
});

after(async () => {
  await mongoose.disconnect();
  if (replicaSet) await replicaSet.stop();
});

const response = () => ({
  statusCode: 200,
  body: undefined,
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(body) {
    this.body = body;
    return this;
  },
});

const callController = async (controller, req) => {
  const res = response();
  let nextError;
  await controller(req, res, (error) => { nextError = error; });
  if (nextError) throw nextError;
  return res;
};

test('sport deactivation blocks match scheduling changes but preserves reads, results, progression, and cancellation', async () => {
  const admin = await User.create({
    fullName: 'Match Administrator',
    email: 'match-admin@example.test',
    password: 'test-hash',
    role: 'admin',
    active: true,
    emailVerifiedAt: new Date(),
  });
  const sport = await SportConfiguration.create(defaultSportsCatalog.find(({ key }) => key === 'cricket'));
  const turf = await Turf.create({
    name: 'Policy Turf',
    city: 'Vadodara',
    sport: sport.name,
    sports: [sport.name],
    owner: admin._id,
    status: 'active',
  });
  const tournament = await Tournament.create({
    name: 'Match Policy Cup',
    sport: sport.name,
    sportConfigKey: sport.key,
    city: turf.city,
    turf: turf._id,
    organizer: admin._id,
    status: 'open',
    startDate: new Date('2027-01-10T00:00:00.000Z'),
  });
  const [teamA, teamB, teamC] = await Team.create([
    { name: 'Policy A', sport: sport.name, creator: admin._id },
    { name: 'Policy B', sport: sport.name, creator: admin._id },
    { name: 'Policy C', sport: sport.name, creator: admin._id },
  ]);
  await Registration.create([teamA, teamB, teamC].map((team) => ({
    user: admin._id,
    tournament: tournament._id,
    team: team._id,
    teamName: team.name,
    registrationType: 'Team',
    status: 'confirmed',
    paymentStatus: 'free',
  })));
  const scheduledAt = new Date('2027-01-11T10:00:00.000Z');
  const [cancelMatchRecord, resultMatchRecord] = await Match.create([
    {
      tournament: tournament._id,
      turf: turf._id,
      teamA: teamA._id,
      teamB: teamB._id,
      round: 'Semi-final',
      scheduledAt,
    },
    {
      tournament: tournament._id,
      turf: turf._id,
      teamA: teamA._id,
      teamB: teamB._id,
      round: 'Final',
      scheduledAt: new Date('2027-01-12T10:00:00.000Z'),
    },
  ]);

  await SportConfiguration.updateOne({ _id: sport._id }, { $set: { active: false } });

  const creation = await callController(createMatch, {
    user: admin,
    body: {
      tournamentId: String(tournament._id),
      teamA: String(teamA._id),
      teamB: String(teamB._id),
      round: 'Final',
      scheduledAt: '2027-01-13T10:00:00.000Z',
    },
  });
  assert.equal(creation.statusCode, 400);
  assert.match(creation.body.message, /sport is inactive/i);
  assert.equal(await Match.countDocuments({ tournament: tournament._id }), 2);

  for (const body of [
    { scheduledAt: '2027-01-14T10:00:00.000Z' },
    { teamA: String(teamC._id) },
  ]) {
    const rescheduled = await callController(updateMatch, {
      user: admin,
      params: { matchId: String(cancelMatchRecord._id) },
      body,
    });
    assert.equal(rescheduled.statusCode, 400);
    assert.match(rescheduled.body.message, /sport is inactive/i);
  }
  const updatedRound = await callController(updateMatch, {
    user: admin,
    params: { matchId: String(cancelMatchRecord._id) },
    body: { round: 'Quarter-final' },
  });
  assert.equal(updatedRound.statusCode, 200);
  assert.equal(updatedRound.body.match.round, 'Quarter-final');
  const unchanged = await Match.findById(cancelMatchRecord._id);
  assert.equal(unchanged.scheduledAt.toISOString(), scheduledAt.toISOString());
  assert.equal(unchanged.round, 'Quarter-final');
  assert.equal(String(unchanged.teamA), String(teamA._id));

  const readable = await callController(getMatches, {
    query: { tournamentId: String(tournament._id) },
  });
  assert.equal(readable.statusCode, 200);
  assert.equal(readable.body.matches.length, 2);

  const started = await callController(updateMatch, {
    user: admin,
    params: { matchId: String(resultMatchRecord._id) },
    body: { status: 'live', scoreA: 1, scoreB: 0 },
  });
  assert.equal(started.statusCode, 200);
  assert.equal(started.body.match.status, 'live');

  const completed = await callController(updateMatch, {
    user: admin,
    params: { matchId: String(resultMatchRecord._id) },
    body: {
      status: 'completed',
      scoreA: 1,
      scoreB: 2,
      winner: String(teamB._id),
    },
  });
  assert.equal(completed.statusCode, 200);
  assert.equal(completed.body.match.status, 'completed');
  assert.equal(completed.body.match.scoreB, 2);

  const cancelled = await callController(cancelMatch, {
    user: admin,
    params: { matchId: String(cancelMatchRecord._id) },
  });
  assert.equal(cancelled.statusCode, 200);
  assert.equal(cancelled.body.match.status, 'cancelled');
});
