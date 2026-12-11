import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import mongoose from 'mongoose';
import { after, before, beforeEach, test } from 'node:test';
import { createBooking } from '../src/controllers/bookingController.js';
import { createTeam, getTeams, updateTeam } from '../src/controllers/teamController.js';
import Booking from '../src/models/Booking.js';
import Team from '../src/models/Team.js';
import TeamMembership from '../src/models/TeamMembership.js';
import Turf from '../src/models/Turf.js';
import User from '../src/models/User.js';
import SportConfiguration from '../src/models/SportConfiguration.js';
import { defaultSportsCatalog } from '../src/data/sportsCatalog.js';
import { createApp } from '../src/app.js';
import AuthSession from '../src/models/AuthSession.js';
import { hashValue } from '../src/utils/authSecurity.js';

process.env.MONGOMS_START_TIMEOUT ||= '30000';
const { MongoMemoryReplSet } = await import('mongodb-memory-server');

let replicaSet;
let server;
let baseUrl;

before(async () => {
  replicaSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(replicaSet.getUri(), { dbName: 'phase5-isolated-tests', autoIndex: true });
  server = createApp().listen(0);
  await once(server, 'listening');
  baseUrl = `http://127.0.0.1:${server.address().port}/api`;
});

beforeEach(async () => {
  await mongoose.connection.dropDatabase();
});

after(async () => {
  if (server) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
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

const makeUser = (role, suffix) => User.create({
  fullName: `${role} ${suffix}`,
  email: `${role}-${suffix}@example.test`,
  password: 'test-hash',
  role,
  active: true,
  emailVerifiedAt: new Date(),
});

const makeTurf = (owner) => Turf.create({
  name: `Test Venue ${String(owner._id)}`,
  city: 'Vadodara',
  sport: 'Cricket',
  sports: ['Cricket'],
  pricePerHour: 120,
  status: 'active',
  owner: owner._id,
  availability: Array.from({ length: 7 }, (_, dayOfWeek) => ({
    dayOfWeek,
    openingTime: '00:00',
    closingTime: '23:59',
    active: true,
  })),
});

const bookingRequest = ({ player, turf, date, fromTime, toTime }) => ({
  user: player,
  body: {
    turf: String(turf._id),
    date,
    sport: 'Cricket',
    fromTime,
    toTime,
    customerName: player.fullName,
    phone: '9876543210',
    email: player.email,
    paymentMethod: 'online',
  },
});

const callController = async (controller, req) => {
  const res = response();
  let nextError;
  await controller(req, res, (error) => { nextError = error; });
  if (nextError) throw nextError;
  return res;
};

const authenticate = async (user) => {
  const token = randomBytes(32).toString('hex');
  const csrfToken = randomBytes(24).toString('hex');
  await AuthSession.create({
    user: user._id,
    tokenHash: hashValue(token),
    csrfToken,
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    lastSeenAt: new Date(),
  });
  return {
    cookie: `turf_session=${token}`,
    'x-csrf-token': csrfToken,
  };
};

test('concurrent booking requests reserve a slot once and persist the server price', async () => {
  const owner = await makeUser('turf-owner', 'booking');
  const player = await makeUser('player', 'booking');
  const turf = await makeTurf(owner);
  const date = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
  date.setUTCHours(0, 0, 0, 0);
  const dateValue = date.toISOString().slice(0, 10);
  const requests = [0, 1].map(() => bookingRequest({
    player,
    turf,
    date: dateValue,
    fromTime: '10:00',
    toTime: '11:00',
  }));

  const results = await Promise.all(requests.map((req) => callController(createBooking, req)));
  const stored = await Booking.find({ turf: turf._id }).lean();

  assert.equal(results.filter(({ statusCode }) => statusCode === 201).length, 1);
  assert.equal(results.filter(({ statusCode }) => statusCode === 409).length, 1);
  assert.equal(stored.length, 1);
  assert.equal(stored[0].amount, 120);
  assert.equal(stored[0].paymentStatus, 'pending');
  assert.equal(stored[0].status, 'pending');

  const savedTurf = await Turf.findById(turf._id);
  savedTurf.blockedSlots.push({
    date: dateValue,
    sport: 'Cricket',
    fromTime: '14:00',
    toTime: '15:00',
    reason: 'Maintenance',
  });
  await savedTurf.save();
  const blocked = await callController(createBooking, bookingRequest({
    player,
    turf,
    date: dateValue,
    fromTime: '14:00',
    toTime: '15:00',
  }));
  assert.equal(blocked.statusCode, 409);
  assert.match(blocked.body.message, /blocked by the turf owner/);
});

test('guest booking requests are saved without requiring a registered account', async () => {
  const owner = await makeUser('turf-owner', 'guest-booking');
  const turf = await makeTurf(owner);
  const date = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
  date.setUTCHours(0, 0, 0, 0);
  const result = await callController(createBooking, {
    body: {
      turf: String(turf._id),
      date: date.toISOString().slice(0, 10),
      sport: 'Cricket',
      fromTime: '10:00',
      toTime: '11:30',
      customerName: 'Guest Player',
      phone: '9876543210',
      email: 'guest@example.test',
      paymentMethod: 'online',
    },
  });
  const saved = await Booking.findById(result.body.booking._id).lean();

  assert.equal(result.statusCode, 201);
  assert.equal(saved.user, null);
  assert.equal(saved.amount, 180);
  assert.equal(saved.paymentStatus, 'pending');
});

test('users signed in with non-player roles can submit bookings as guests', async () => {
  const owner = await makeUser('turf-owner', 'signed-in-guest-booking');
  const coach = await makeUser('coach', 'guest-booking');
  const turf = await makeTurf(owner);
  const date = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
  date.setUTCHours(0, 0, 0, 0);
  const result = await callController(createBooking, {
    user: coach,
    body: {
      turf: String(turf._id),
      date: date.toISOString().slice(0, 10),
      sport: 'Cricket',
      fromTime: '12:00',
      toTime: '13:00',
      customerName: 'Guest Player',
      phone: '9876543210',
      email: 'guest@example.test',
      paymentMethod: 'cash',
    },
  });
  const saved = await Booking.findById(result.body.booking._id).lean();

  assert.equal(result.statusCode, 201);
  assert.equal(saved.user, null);
});

test('team roster requires a verified captain and supports unverified or guest teammates', async () => {
  const owner = await makeUser('turf-owner', 'team');
  const captain = await makeUser('player', 'captain');
  const unverifiedPlayer = await makeUser('player', 'unverified-member');
  await User.updateOne({ _id: unverifiedPlayer._id }, { $unset: { emailVerifiedAt: 1 } });
  const turf = await makeTurf(owner);
  const created = await callController(createTeam, {
    user: owner,
    body: {
      name: 'Verified Roster',
      sport: 'Cricket',
      turf: String(turf._id),
      members: [
        { name: captain.fullName, mobile: '9876543210', age: 24, email: captain.email, role: 'captain' },
        { name: unverifiedPlayer.fullName, mobile: '9876543211', age: 23, email: unverifiedPlayer.email, role: 'member' },
        { name: 'Guest Teammate', mobile: '9876543212', age: 22, email: '', role: 'member' },
      ],
    },
  });
  const createdTeam = created.body.team;

  assert.equal(created.statusCode, 201);
  assert.equal(createdTeam.members.length, 3);
  assert.equal(createdTeam.members[0].userId, String(captain._id));
  assert.equal(createdTeam.members[0].role, 'Captain');
  assert.equal(createdTeam.members[1].userId, String(unverifiedPlayer._id));
  assert.equal(createdTeam.members[2].userId, null);
  assert.equal(createdTeam.members[2].isGuest, true);
  assert.equal(await TeamMembership.countDocuments({ team: createdTeam.id, status: 'active' }), 2);
  const savedBeforeEdit = await Team.findById(createdTeam.id);
  assert.equal(savedBeforeEdit.guestMembers.length, 1);
  const guestId = String(savedBeforeEdit.guestMembers[0]._id);
  const updated = await callController(updateTeam, {
    user: owner,
    params: { teamId: createdTeam.id },
    body: {
      members: [
        { name: captain.fullName, mobile: '9876543210', age: 24, email: captain.email, role: 'captain' },
        { name: unverifiedPlayer.fullName, mobile: '9876543211', age: 23, email: unverifiedPlayer.email, role: 'member' },
        { id: guestId, name: 'Updated Guest', mobile: '9876543212', age: 22, email: '', role: 'member' },
      ],
    },
  });
  assert.equal(updated.statusCode, 200);
  assert.equal(updated.body.team.members.find((member) => member.isGuest).id, guestId);
  assert.equal(updated.body.team.members.find((member) => member.isGuest).name, 'Updated Guest');
});

test('configured team creation stores sport roles and lineup status and enforces squad limits', async () => {
  const owner = await makeUser('turf-owner', 'configured-team');
  const captain = await makeUser('player', 'configured-captain');
  const turf = await makeTurf(owner);
  const cricket = await SportConfiguration.create(defaultSportsCatalog.find(({ key }) => key === 'cricket'));
  const created = await callController(createTeam, {
    user: owner,
    body: {
      name: 'Configured Cricket Team',
      sport: cricket.name,
      rosterFormatKey: 'team',
      turf: String(turf._id),
      members: [{
        name: captain.fullName,
        mobile: '9876543210',
        age: 24,
        email: captain.email,
        role: 'captain',
        lineupStatus: 'starter',
        playerRole: 'Batsman',
        position: 'Opening Batsman',
        specialization: 'Batsman',
      }],
    },
  });
  assert.equal(created.statusCode, 201);
  assert.equal(created.body.team.rosterFormatKey, 'team');
  assert.equal(created.body.team.members[0].lineupStatus, 'starter');
  assert.equal(created.body.team.members[0].playerRole, 'Batsman');
  assert.equal(created.body.team.members[0].position, 'Opening Batsman');
  assert.equal((await TeamMembership.findOne({ team: created.body.team.id })).position, 'Opening Batsman');

  const tooLargeRoster = Array.from({ length: 16 }, (_, index) => ({
    name: `Squad member ${index}`,
    mobile: `987654${String(index).padStart(4, '0')}`,
    age: 22,
    email: index === 0 ? captain.email : '',
    role: index === 0 ? 'captain' : 'member',
    lineupStatus: index === 0 ? 'starter' : 'reserve',
  }));
  const rejected = await callController(createTeam, {
    user: owner,
    body: {
      name: 'Oversized Cricket Team',
      sport: cricket.name,
      rosterFormatKey: 'team',
      turf: String(turf._id),
      members: tooLargeRoster,
    },
  });
  assert.equal(rejected.statusCode, 400);
  assert.match(rejected.body.message, /at most 15/i);
  assert.equal(await Team.countDocuments({ name: 'Oversized Cricket Team' }), 0);
});

test('active sport team creation and updates are allowed while inactive sport writes are rejected', async () => {
  const owner = await makeUser('turf-owner', 'sport-status-team');
  const captain = await makeUser('player', 'sport-status-team');
  const turf = await makeTurf(owner);
  const cricket = await SportConfiguration.create(defaultSportsCatalog.find(({ key }) => key === 'cricket'));
  const teamBody = {
    name: 'Active Sport Team',
    sport: cricket.name,
    rosterFormatKey: 'team',
    turf: String(turf._id),
    members: [{
      name: captain.fullName,
      mobile: '9876543210',
      age: 24,
      email: captain.email,
      role: 'captain',
    }],
  };

  const created = await callController(createTeam, { user: owner, body: teamBody });
  assert.equal(created.statusCode, 201);

  const activeUpdate = await callController(updateTeam, {
    user: owner,
    params: { teamId: created.body.team.id },
    body: { description: 'Updated while active' },
  });
  assert.equal(activeUpdate.statusCode, 200);

  await SportConfiguration.updateOne({ _id: cricket._id }, { $set: { active: false } });
  const inactiveCreate = await callController(createTeam, {
    user: owner,
    body: { ...teamBody, name: 'Inactive Sport Team' },
  });
  assert.equal(inactiveCreate.statusCode, 400);
  assert.match(inactiveCreate.body.message, /cricket is inactive/i);
  assert.equal(await Team.countDocuments({ name: 'Inactive Sport Team' }), 0);

  const inactiveUpdate = await callController(updateTeam, {
    user: owner,
    params: { teamId: created.body.team.id },
    body: { description: 'Must not be saved' },
  });
  assert.equal(inactiveUpdate.statusCode, 400);
  assert.match(inactiveUpdate.body.message, /cricket is inactive/i);
  assert.equal((await Team.findById(created.body.team.id)).description, 'Updated while active');

  const clientActiveFlag = await callController(createTeam, {
    user: owner,
    body: { ...teamBody, name: 'Client Active Flag Team', active: true },
  });
  assert.equal(clientActiveFlag.statusCode, 400);
  assert.match(clientActiveFlag.body.message, /unsupported team field: active/i);
  assert.equal(await Team.countDocuments({ name: 'Client Active Flag Team' }), 0);
});

test('teams using inactive sports remain readable and other active sport configurations still work', async () => {
  const owner = await makeUser('turf-owner', 'inactive-readable-team');
  const captain = await makeUser('player', 'inactive-readable-team');
  const turf = await makeTurf(owner);
  const cricket = await SportConfiguration.create(defaultSportsCatalog.find(({ key }) => key === 'cricket'));
  const football = await SportConfiguration.create(defaultSportsCatalog.find(({ key }) => key === 'football'));
  const created = await callController(createTeam, {
    user: owner,
    body: {
      name: 'Readable Inactive Team',
      sport: cricket.name,
      rosterFormatKey: 'team',
      turf: String(turf._id),
      members: [{
        name: captain.fullName,
        mobile: '9876543210',
        age: 24,
        email: captain.email,
        role: 'captain',
      }],
    },
  });
  assert.equal(created.statusCode, 201);
  await SportConfiguration.updateOne({ _id: cricket._id }, { $set: { active: false } });

  const listed = await callController(getTeams, { user: owner });
  assert.equal(listed.statusCode, 200);
  assert.equal(listed.body.teams.some(({ id }) => id === created.body.team.id), true);

  const unaffected = await callController(createTeam, {
    user: owner,
    body: {
      name: 'Active Football Team',
      sport: football.name,
      rosterFormatKey: 'team',
      turf: String(turf._id),
      members: [{
        name: captain.fullName,
        mobile: '9876543210',
        age: 24,
        email: captain.email,
        role: 'captain',
      }],
    },
  });
  assert.equal(unaffected.statusCode, 201);
});

test('football team rosters do not acquire a catalog-wide squad cap', async () => {
  const owner = await makeUser('turf-owner', 'football-team');
  const captain = await makeUser('player', 'football-captain');
  const turf = await makeTurf(owner);
  const football = await SportConfiguration.create(defaultSportsCatalog.find(({ key }) => key === 'football'));
  await Turf.updateOne({ _id: turf._id }, { $set: { sport: football.name, sports: [football.name] } });
  const members = [{
    name: captain.fullName,
    mobile: '9876543210',
    age: 24,
    email: captain.email,
    role: 'captain',
    lineupStatus: 'starter',
  }, ...Array.from({ length: 25 }, (_, index) => ({
    name: `Football squad member ${index}`,
    mobile: `987655${String(index).padStart(4, '0')}`,
    age: 22,
    role: 'member',
    lineupStatus: 'reserve',
  }))];

  const created = await callController(createTeam, {
    user: owner,
    body: {
      name: 'Large Football Squad',
      sport: football.name,
      rosterFormatKey: 'team',
      turf: String(turf._id),
      members,
    },
  });
  assert.equal(created.statusCode, 201);
  assert.equal(created.body.team.members.length, 26);
  assert.equal(created.body.team.rosterFormatKey, 'team');
});

test('team creation rejects a missing, unregistered, or unverified captain without saving a partial team', async () => {
  const owner = await makeUser('turf-owner', 'unverified-roster');
  const unverifiedCaptain = await makeUser('player', 'unverified-captain');
  await User.updateOne({ _id: unverifiedCaptain._id }, { $unset: { emailVerifiedAt: 1 } });
  const turf = await makeTurf(owner);
  const result = await callController(createTeam, {
    user: owner,
    body: {
      name: 'Unverified Roster',
      sport: 'Cricket',
      turf: String(turf._id),
      members: [{ name: unverifiedCaptain.fullName, mobile: '9876543213', age: 25, email: unverifiedCaptain.email, role: 'captain' }],
    },
  });

  assert.equal(result.statusCode, 400);
  assert.match(result.body.message, /captain must have an active Player account with a verified email/i);
  assert.equal(await Team.countDocuments({ creator: owner._id }), 0);
});

test('team updates remain restricted to the team owner or captain', async () => {
  const owner = await makeUser('turf-owner', 'team-owner');
  const anotherOwner = await makeUser('turf-owner', 'other-owner');
  const captain = await makeUser('player', 'team-captain');
  const turf = await makeTurf(owner);
  const created = await callController(createTeam, {
    user: owner,
    body: {
      name: 'Owner Scoped Team',
      sport: 'Cricket',
      turf: String(turf._id),
      members: [{ name: captain.fullName, mobile: '9876543210', age: 24, email: captain.email, role: 'captain' }],
    },
  });
  const denied = await callController(updateTeam, {
    user: anotherOwner,
    params: { teamId: created.body.team.id },
    body: { name: 'Unauthorized Change' },
  });
  const persisted = await Team.findById(created.body.team.id);

  assert.equal(denied.statusCode, 404);
  assert.equal(persisted.name, 'Owner Scoped Team');
});

test('captain replacement validates before changing membership and revokes the old captain', async () => {
  const owner = await makeUser('turf-owner', 'captain-replacement-owner');
  const oldCaptain = await makeUser('player', 'captain-replacement-old');
  const newCaptain = await makeUser('player', 'captain-replacement-new');
  const unverifiedCaptain = await makeUser('player', 'captain-replacement-unverified');
  await User.updateOne({ _id: unverifiedCaptain._id }, { $unset: { emailVerifiedAt: 1 } });
  const turf = await makeTurf(owner);
  const created = await callController(createTeam, {
    user: owner,
    body: {
      name: 'Captain Replacement Team',
      sport: 'Cricket',
      turf: String(turf._id),
      captainBankDetails: {
        bankName: 'Test Bank',
        accountNumber: '123456789',
        ifscCode: 'TEST0123456',
      },
      members: [{
        name: oldCaptain.fullName,
        mobile: '9876543210',
        age: 24,
        email: oldCaptain.email,
        role: 'captain',
      }],
    },
  });
  const teamId = created.body.team.id;
  const createdTeam = await Team.findById(teamId).lean();
  assert.equal(createdTeam.captainDetails?.name, oldCaptain.fullName);
  assert.equal(createdTeam.captainDetails?.bankDetails?.accountNumber, '123456789');

  const rejected = await callController(updateTeam, {
    user: owner,
    params: { teamId },
    body: {
      members: [{
        name: unverifiedCaptain.fullName,
        mobile: '9876543212',
        age: 24,
        email: unverifiedCaptain.email,
        role: 'captain',
      }],
    },
  });
  assert.equal(rejected.statusCode, 400);
  assert.equal((await TeamMembership.findOne({ team: teamId, user: oldCaptain._id })).role, 'captain');
  assert.equal((await TeamMembership.findOne({ team: teamId, user: oldCaptain._id })).status, 'active');

  const replaced = await callController(updateTeam, {
    user: owner,
    params: { teamId },
    body: {
      captainBankDetails: {
        bankName: 'Replacement Bank',
        accountNumber: '987654321',
        ifscCode: 'REPL0123456',
      },
      members: [{
        name: newCaptain.fullName,
        mobile: '9876543211',
        age: 24,
        email: newCaptain.email,
        role: 'captain',
      }],
    },
  });
  assert.equal(replaced.statusCode, 200);
  const activeCaptains = await TeamMembership.find({ team: teamId, status: 'active', role: 'captain' });
  assert.equal(activeCaptains.length, 1);
  assert.equal(String(activeCaptains[0].user), String(newCaptain._id));
  assert.equal((await TeamMembership.findOne({ team: teamId, user: oldCaptain._id })).status, 'removed');
  const replacedTeam = await Team.findById(teamId).lean();
  assert.equal(replacedTeam.captainDetails?.name, newCaptain.fullName);
  assert.equal(replacedTeam.captainDetails?.bankDetails?.accountNumber, '987654321');

  const formerCaptainUpdate = await callController(updateTeam, {
    user: oldCaptain,
    params: { teamId },
    body: { description: 'Former captain access' },
  });
  assert.equal(formerCaptainUpdate.statusCode, 404);
  assert.notEqual((await Team.findById(teamId)).description, 'Former captain access');
});

test('concurrent captain replacements leave exactly one active captain', async () => {
  const owner = await makeUser('turf-owner', 'captain-concurrency-owner');
  const oldCaptain = await makeUser('player', 'captain-concurrency-old');
  const candidates = await Promise.all([
    makeUser('player', 'captain-concurrency-first'),
    makeUser('player', 'captain-concurrency-second'),
  ]);
  const turf = await makeTurf(owner);
  const created = await callController(createTeam, {
    user: owner,
    body: {
      name: 'Concurrent Captain Team',
      sport: 'Cricket',
      turf: String(turf._id),
      members: [{
        name: oldCaptain.fullName,
        mobile: '9876543210',
        age: 24,
        email: oldCaptain.email,
        role: 'captain',
      }],
    },
  });
  const teamId = created.body.team.id;

  const results = await Promise.all(candidates.map(async (candidate, index) => {
    const res = response();
    let nextError;
    await updateTeam({
      user: owner,
      params: { teamId },
      body: {
        members: [{
          name: candidate.fullName,
          mobile: `987654321${index + 1}`,
          age: 24,
          email: candidate.email,
          role: 'captain',
        }],
      },
    }, res, (error) => { nextError = error; });
    return { res, nextError };
  }));
  assert.equal(results.every(({ nextError }) => !nextError), true);
  assert.equal(results.every(({ res }) => [200, 409].includes(res.statusCode)), true);

  const activeCaptains = await TeamMembership.find({ team: teamId, status: 'active', role: 'captain' });
  assert.equal(activeCaptains.length, 1);
  assert.ok(candidates.some(({ _id }) => String(_id) === String(activeCaptains[0].user)));
  assert.equal((await TeamMembership.findOne({ team: teamId, user: oldCaptain._id })).status, 'removed');
});

test('real HTTP concurrent captain replacements preserve the active-captain invariant', async () => {
  const creator = await makeUser('player', 'http-captain-creator');
  const oldCaptain = await makeUser('player', 'http-captain-old');
  const firstCaptain = await makeUser('player', 'http-captain-first');
  const secondCaptain = await makeUser('player', 'http-captain-second');
  const turfOwner = await makeUser('turf-owner', 'http-captain-turf-owner');
  const turf = await makeTurf(turfOwner);
  const team = await Team.create({
    name: 'HTTP Concurrent Captain Team',
    sport: 'Cricket',
    normalizedName: 'http concurrent captain team',
    creator: creator._id,
    turf: turf._id,
    status: 'active',
  });
  await TeamMembership.insertMany([
    { team: team._id, user: oldCaptain._id, role: 'captain', status: 'active' },
    { team: team._id, user: firstCaptain._id, role: 'member', status: 'active' },
    { team: team._id, user: secondCaptain._id, role: 'member', status: 'active' },
  ]);
  assert.equal(creator.role, 'player');
  assert.equal(oldCaptain.role, 'player');
  assert.equal(firstCaptain.role, 'player');
  assert.equal(secondCaptain.role, 'player');

  const creatorAuth = await authenticate(creator);
  const oldCaptainAuth = await authenticate(oldCaptain);
  let arrivals = 0;
  let releaseBarrier;
  const barrier = new Promise((resolve) => { releaseBarrier = resolve; });
  const originalUpdateMany = TeamMembership.updateMany;
  TeamMembership.updateMany = async function (...args) {
    if (args[0]?.role === 'captain') {
      arrivals += 1;
      if (arrivals === 2) releaseBarrier();
      await barrier;
    }
    return originalUpdateMany.apply(this, args);
  };

  const httpRequest = (candidate, index, actorAuth) => fetch(`${baseUrl}/teams/${team._id}`, {
    method: 'PATCH',
    headers: {
      cookie: actorAuth.cookie,
      'x-csrf-token': actorAuth['x-csrf-token'],
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      members: [{
        name: candidate.fullName,
        mobile: `987654322${index}`,
        age: 24,
        email: candidate.email,
        role: 'captain',
      }],
    }),
  });

  let responses;
  try {
    responses = await Promise.all([
      httpRequest(firstCaptain, 1, creatorAuth),
      httpRequest(secondCaptain, 2, oldCaptainAuth),
    ]);
  } finally {
    TeamMembership.updateMany = originalUpdateMany;
  }

  assert.equal(responses.length, 2);
  const statuses = responses.map(({ status }) => status);
  const bodies = await Promise.all(responses.map(async (response) => response.clone().json().catch(() => null)));
  assert.equal(
    statuses.every((status) => [200, 409, 404].includes(status)),
    true,
    `Unexpected concurrent HTTP statuses: ${statuses.join(',')} bodies=${JSON.stringify(bodies)}`,
  );
  for (const response of responses) {
    if (response.status === 409) {
      const body = await response.json();
      assert.equal(typeof body.message, 'string');
      assert.match(body.message, /already exists|conflicted|membership/i);
    }
  }

  const activeCaptains = await TeamMembership.find({
    team: team._id,
    role: 'captain',
    status: 'active',
  }).lean();
  assert.equal(activeCaptains.length, 1);
  assert.ok([firstCaptain._id, secondCaptain._id].some((id) => String(id) === String(activeCaptains[0].user)));
  const winner = await TeamMembership.findOne({ team: team._id, role: 'captain', status: 'active' });
  assert.equal(winner.status, 'active');
  assert.equal(winner.role, 'captain');
  const former = await TeamMembership.findOne({ team: team._id, user: oldCaptain._id });
  assert.equal(former.status, 'removed');

  const remainingMembers = await TeamMembership.find({ team: team._id }).lean();
  assert.equal(remainingMembers.every((membership) => String(membership.team) === String(team._id)), true);
});

test('team creation reports unsupported fields without writing to the database', async () => {
  const owner = await makeUser('turf-owner', 'unsupported-team-field');
  const turf = await makeTurf(owner);
  const result = await callController(createTeam, {
    user: owner,
    body: {
      name: 'Unaccepted Team',
      sport: 'Cricket',
      turf: String(turf._id),
      members: [],
      unexpectedField: 'not persisted',
    },
  });

  assert.equal(result.statusCode, 400);
  assert.equal(result.body.message, 'Unsupported team field: unexpectedField');
  assert.equal(await Team.countDocuments({ creator: owner._id }), 0);
});

test('team creation rejects an unregistered captain and does not save a partial team', async () => {
  const owner = await makeUser('turf-owner', 'unverified-roster');
  const turf = await makeTurf(owner);
  const result = await callController(createTeam, {
    user: owner,
    body: {
      name: 'Unverified Roster',
      sport: 'Cricket',
      turf: String(turf._id),
      members: [{ name: 'Unregistered Captain', mobile: '9876543214', age: 24, email: 'not-registered@example.test', role: 'captain' }],
    },
  });

  assert.equal(result.statusCode, 400);
  assert.match(result.body.message, /captain must have an active Player account with a verified email/i);
  assert.equal(await Team.countDocuments({ creator: owner._id }), 0);
});
