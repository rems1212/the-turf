import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import mongoose from 'mongoose';
import { after, before, beforeEach, test } from 'node:test';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { createApp } from '../src/app.js';
import AuthSession from '../src/models/AuthSession.js';
import Registration from '../src/models/Registration.js';
import SportConfiguration from '../src/models/SportConfiguration.js';
import TeamMembership from '../src/models/TeamMembership.js';
import Tournament from '../src/models/Tournament.js';
import User from '../src/models/User.js';
import { hashValue } from '../src/utils/authSecurity.js';

let replicaSet;
let server;
let baseUrl;

const databaseModels = [
  AuthSession,
  Registration,
  SportConfiguration,
  TeamMembership,
  Tournament,
  User,
];

before(async () => {
  replicaSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(replicaSet.getUri());
  server = createApp().listen(0);
  await once(server, 'listening');
  baseUrl = `http://127.0.0.1:${server.address().port}/api`;
});

beforeEach(async () => {
  await mongoose.connection.dropDatabase();
  await Promise.all(databaseModels.map((model) => model.syncIndexes()));
});

after(async () => {
  if (server) {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
  if (mongoose.connection.readyState) await mongoose.disconnect();
  if (replicaSet) await replicaSet.stop();
});

const createUser = (name, role = 'player') => User.create({
  fullName: name,
  email: `${name.toLowerCase().replace(/\s+/g, '.')}@example.test`,
  password: 'test-only-password',
  role,
  active: true,
  emailVerifiedAt: new Date(),
});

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

const apiRequest = async (path, { auth, method = 'GET', body } = {}) => fetch(`${baseUrl}${path}`, {
  method,
  headers: {
    ...(auth || {}),
    ...(body === undefined ? {} : { 'content-type': 'application/json' }),
  },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

const eventFormat = (key) => ({
  key,
  name: key === 'singles' ? 'Singles' : 'Doubles',
  registrationType: 'Individual',
  eventType: key === 'singles' ? 'individual' : 'doubles',
  minimumPlayers: key === 'singles' ? 1 : 2,
  maximumPlayers: key === 'singles' ? undefined : 2,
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
  partnerConfirmationRequired: key !== 'singles',
  specializationRequired: false,
});

const createTournament = async (organizer) => {
  const formats = [eventFormat('singles'), eventFormat('doubles')];
  await SportConfiguration.create({
    key: 'test-sport',
    name: 'Test Sport',
    category: 'individual',
    active: true,
    formats,
  });
  const startDate = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
  return Tournament.create({
    name: 'Registration Test Cup',
    sport: 'Test Sport',
    sportConfigKey: 'test-sport',
    city: 'Test City',
    registrationType: 'Individual',
    teamCapacity: 5,
    status: 'open',
    registrationStart: new Date(Date.now() - 24 * 60 * 60 * 1000),
    registrationDeadline: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000),
    startDate,
    turf: new mongoose.Types.ObjectId(),
    organizer: organizer._id,
    events: formats.map((format) => ({
      key: format.key,
      name: format.name,
      registrationType: format.registrationType,
      eventType: format.eventType,
      capacity: 5,
      entryFee: 0,
      configurationSnapshot: {
        sportKey: 'test-sport',
        format,
      },
    })),
  });
};

test('registration HTTP flow is event-scoped and visible to active teammates', async () => {
  const organizer = await createUser('Organizer');
  const captain = await createUser('Team Captain');
  const player = await createUser('Team Player');
  const partner = await createUser('Event Partner');
  const tournament = await createTournament(organizer);
  const playerAuth = await authenticate(player);
  const partnerAuth = await authenticate(partner);
  const teamId = new mongoose.Types.ObjectId();

  await TeamMembership.create({
    team: teamId,
    user: player._id,
    role: 'member',
    status: 'active',
  });
  await Registration.create({
    user: captain._id,
    tournament: tournament._id,
    eventKey: 'singles',
    team: teamId,
    teamLineup: {
      participants: [{
        memberId: new mongoose.Types.ObjectId(),
        user: player._id,
        name: player.fullName,
        status: 'starter',
      }],
    },
    registrationType: 'Team',
    participantCount: 1,
    slotNumber: 5,
    status: 'confirmed',
    paymentStatus: 'free',
    feeAmountMinor: 0,
  });

  const sameEventResponse = await apiRequest('/registrations', {
    auth: playerAuth,
    method: 'POST',
    body: {
      tournament: String(tournament._id),
      eventKey: 'singles',
      slotNumber: 1,
      registrationType: 'Individual',
    },
  });
  assert.equal(sameEventResponse.status, 409);

  const otherEventResponse = await apiRequest('/registrations', {
    auth: playerAuth,
    method: 'POST',
    body: {
      tournament: String(tournament._id),
      eventKey: 'doubles',
      slotNumber: 1,
      registrationType: 'Individual',
      partnerEmails: [partner.email],
    },
  });
  assert.equal(otherEventResponse.status, 201);
  const { registration: doublesRegistration } = await otherEventResponse.json();
  assert.equal(doublesRegistration.status, 'pending');
  assert.equal(doublesRegistration.partnerConfirmations[0].status, 'pending');

  const partnerResponse = await apiRequest(`/registrations/${doublesRegistration._id}/partner-confirmation`, {
    auth: partnerAuth,
    method: 'POST',
    body: { decision: 'confirm' },
  });
  assert.equal(partnerResponse.status, 200);
  assert.equal((await partnerResponse.json()).registration.status, 'confirmed');

  const listResponse = await apiRequest('/registrations', { auth: playerAuth });
  assert.equal(listResponse.status, 200);
  const { registrations } = await listResponse.json();
  assert.deepEqual(
    registrations.map(({ eventKey, registrationType }) => [eventKey, registrationType]).sort(),
    [['doubles', 'Individual'], ['singles', 'Team']],
  );

  const partnerListResponse = await apiRequest('/registrations', { auth: partnerAuth });
  assert.equal(partnerListResponse.status, 200);
  assert.deepEqual(
    (await partnerListResponse.json()).registrations.map(({ _id }) => String(_id)),
    [String(doublesRegistration._id)],
  );
});

test('cancellation refuses paid or in-flight registrations and permits safe free cancellation', async () => {
  const player = await createUser('Cancellation Player');
  const auth = await authenticate(player);
  const createRegistration = async ({ status, paymentStatus, paymentInitiation, feeAmountMinor }) => Registration.create({
    user: player._id,
    tournament: new mongoose.Types.ObjectId(),
    player: player._id,
    registrationType: 'Individual',
    status,
    paymentStatus,
    paymentInitiation,
    feeAmountMinor,
    slotNumber: 1,
  });
  const paid = await createRegistration({
    status: 'confirmed',
    paymentStatus: 'paid',
    feeAmountMinor: 500,
  });
  const initiated = await createRegistration({
    status: 'pending_payment',
    paymentStatus: 'initiated',
    feeAmountMinor: 500,
  });
  const claimed = await createRegistration({
    status: 'pending_payment',
    paymentStatus: 'pending',
    paymentInitiation: { leaseExpiresAt: new Date(Date.now() + 60_000) },
    feeAmountMinor: 500,
  });
  const free = await createRegistration({
    status: 'confirmed',
    paymentStatus: 'free',
    feeAmountMinor: 0,
  });

  for (const registration of [paid, initiated, claimed]) {
    const response = await apiRequest(`/registrations/${registration._id}/cancel`, {
      auth,
      method: 'POST',
    });
    assert.equal(response.status, 409);
    assert.match((await response.json()).message, /cannot be cancelled here|not automatic/i);
  }
  assert.equal((await Registration.findById(paid._id)).status, 'confirmed');
  assert.equal((await Registration.findById(initiated._id)).status, 'pending_payment');
  assert.equal((await Registration.findById(claimed._id)).status, 'pending_payment');

  const freeResponse = await apiRequest(`/registrations/${free._id}/cancel`, {
    auth,
    method: 'POST',
  });
  assert.equal(freeResponse.status, 200);
  assert.equal((await freeResponse.json()).registration.status, 'cancelled');
});
