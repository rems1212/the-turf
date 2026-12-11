import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { after, before, beforeEach, test } from 'node:test';
import { getAdminTournaments, getTournamentResponses } from '../src/controllers/adminController.js';
import {
  createSportConfiguration,
  getAdminSports,
  getSports,
  updateSportConfiguration,
} from '../src/controllers/sportConfigurationController.js';
import { confirmRegistrationPartner } from '../src/controllers/registrationController.js';
import {
  createRegistration,
  confirmRegistration,
  cancelRegistration,
  getRegistrations,
  getTournamentAvailability,
} from '../src/controllers/registrationController.js';
import {
  createTournament,
  updateTournament,
  saveTournamentInterest,
  removeTournamentInterest,
  getMyInterests,
} from '../src/controllers/tournamentController.js';
import Payment from '../src/models/Payment.js';
import AuditLog from '../src/models/AuditLog.js';
import Registration from '../src/models/Registration.js';
import SportConfiguration from '../src/models/SportConfiguration.js';
import Team from '../src/models/Team.js';
import TeamMembership from '../src/models/TeamMembership.js';
import Tournament from '../src/models/Tournament.js';
import TournamentInterest from '../src/models/TournamentInterest.js';
import Turf from '../src/models/Turf.js';
import User from '../src/models/User.js';
import { defaultSportsCatalog } from '../src/data/sportsCatalog.js';
import { migrateShootingConfigurations } from '../src/utils/shootingConfigurationMigration.js';

// ---------------------------------------------------------------------------
// Phase 6 isolation note
// ---------------------------------------------------------------------------
// These tests run against an ephemeral in-memory MongoDB replica set — never the
// configured Atlas database. The replica set is required so the slot-management
// transactions used by createRegistration behave exactly as they do in
// production (Atlas is a replica set). The database is dropped before every test.
process.env.MONGOMS_START_TIMEOUT ||= '30000';
const { MongoMemoryReplSet } = await import('mongodb-memory-server');

let replicaSet;

before(async () => {
  replicaSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(replicaSet.getUri(), { dbName: 'phase6-isolated-tests', autoIndex: true });
});

beforeEach(async () => {
  await mongoose.connection.dropDatabase();
});

after(async () => {
  await mongoose.disconnect();
  if (replicaSet) await replicaSet.stop();
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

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
  name: `Venue ${String(owner._id)}`,
  city: 'Vadodara',
  sport: 'Cricket',
  sports: ['Cricket'],
  pricePerHour: 120,
  status: 'active',
  owner: owner._id,
});

test('admin sport creation validates inputs, rejects duplicates, and records an audit event', async () => {
  const admin = await makeUser('admin', 'sport-create');
  const input = {
    key: 'indoor-volleyball',
    name: 'Indoor Volleyball',
    category: 'team',
    description: 'Six-player indoor volleyball.',
    formats: [{
      key: 'six-a-side',
      name: 'Six-a-side',
      registrationType: 'Team',
      eventType: 'team',
      minimumPlayers: 6,
      maximumPlayers: 12,
    }],
  };

  const created = await callController(createSportConfiguration, { user: admin, body: input });
  assert.equal(created.statusCode, 201);
  assert.equal(created.body.sport.key, input.key);
  assert.equal(created.body.sport.updatedBy, undefined);
  assert.equal(await AuditLog.countDocuments({
    actor: admin._id,
    action: 'sport-configuration.created',
    resourceType: 'SportConfiguration',
  }), 1);

  const duplicate = await callController(createSportConfiguration, { user: admin, body: input });
  assert.equal(duplicate.statusCode, 409);

  const invalid = await callController(createSportConfiguration, {
    user: admin,
    body: { ...input, key: 'bad key' },
  });
  assert.equal(invalid.statusCode, 400);
});

test('admins can view and reactivate inactive sports while public sports remain filtered', async () => {
  const admin = await makeUser('admin', 'sport-reactivation');
  const sport = await SportConfiguration.create(defaultSportsCatalog.find(({ key }) => key === 'tennis'));
  await SportConfiguration.updateOne({ _id: sport._id }, { $set: { active: false } });

  const publicList = await callController(getSports, {});
  assert.equal(publicList.body.sports.some(({ key }) => key === sport.key), false);
  const adminList = await callController(getAdminSports, {});
  assert.equal(adminList.body.sports.some(({ key, active }) => key === sport.key && !active), true);

  const reactivated = await callController(updateSportConfiguration, {
    user: admin,
    params: { sportKey: sport.key },
    body: { active: true },
  });
  assert.equal(reactivated.statusCode, 200);
  assert.equal(reactivated.body.sport.active, true);
});

test('existing tournament snapshots and registrations remain readable after sport deactivation', async () => {
  const owner = await makeUser('turf-owner', 'inactive-historical-access');
  const player = await makeUser('player', 'inactive-historical-access');
  const turf = await makeTurf(owner);
  const tennis = await SportConfiguration.create(defaultSportsCatalog.find(({ key }) => key === 'tennis'));
  const created = await callController(createTournament, {
    user: owner,
    body: tournamentInput(turf._id, {
      name: 'Historical Tennis Tournament',
      sport: tennis.name,
      sportConfigKey: tennis.key,
      selectedEventKeys: ['mens-singles'],
      registrationType: 'Individual',
      entryFee: 0,
    }),
  });
  assert.equal(created.statusCode, 201);
  const tournament = await Tournament.findById(created.body.tournament._id);
  const snapshotBefore = JSON.parse(JSON.stringify(tournament.events[0].configurationSnapshot));
  const registration = await Registration.create({
    user: player._id,
    player: player._id,
    tournament: tournament._id,
    registrationType: 'Individual',
    eventKey: 'mens-singles',
    eventName: 'Men’s Singles',
    slotNumber: 1,
  });

  await SportConfiguration.updateOne({ _id: tennis._id }, { $set: { active: false } });
  const readable = await callController(getRegistrations, { user: player });
  assert.equal(readable.body.registrations.some(({ _id }) => String(_id) === String(registration._id)), true);
  assert.deepEqual(
    (await Tournament.findById(tournament._id)).events[0].configurationSnapshot,
    snapshotBefore,
  );
});

test('inactive sports block changed tournament event configuration but preserve unchanged historical tournaments', async () => {
  const owner = await makeUser('turf-owner', 'inactive-tournament-edit');
  const turf = await makeTurf(owner);
  const tennis = await SportConfiguration.create(defaultSportsCatalog.find(({ key }) => key === 'tennis'));
  const created = await callController(createTournament, {
    user: owner,
    body: tournamentInput(turf._id, {
      name: 'Inactive Tournament Edit',
      sport: tennis.name,
      sportConfigKey: tennis.key,
      selectedEventKeys: ['mens-singles'],
      registrationType: 'Individual',
      entryFee: 0,
    }),
  });
  assert.equal(created.statusCode, 201);
  await SportConfiguration.updateOne({ _id: tennis._id }, { $set: { active: false } });

  const unchanged = await callController(updateTournament, {
    user: owner,
    params: { tournamentId: String(created.body.tournament._id) },
    body: { description: 'Historical tournament remains editable' },
  });
  assert.equal(unchanged.statusCode, 200);

  const changedConfiguration = await callController(updateTournament, {
    user: owner,
    params: { tournamentId: String(created.body.tournament._id) },
    body: { eventOverrides: { 'mens-singles': { capacity: 2 } } },
  });
  assert.equal(changedConfiguration.statusCode, 400);
  assert.match(changedConfiguration.body.message, /sport is inactive/i);
});

test('inactive configured sports reject new registrations without affecting active sports or historical reads', async () => {
  const admin = await makeUser('admin', 'inactive-registration');
  const owner = await makeUser('turf-owner', 'inactive-registration');
  const historicalPlayer = await makeUser('player', 'inactive-historical-registration');
  const player = await makeUser('player', 'inactive-new-registration');
  const activePlayer = await makeUser('player', 'active-sport-registration');
  const turf = await makeTurf(owner);
  const tennis = await SportConfiguration.create(defaultSportsCatalog.find(({ key }) => key === 'tennis'));
  const badminton = await SportConfiguration.create(defaultSportsCatalog.find(({ key }) => key === 'badminton'));

  const createIndividualTournament = (sport, name, eventKey = 'mens-singles') => callController(createTournament, {
    user: owner,
    body: tournamentInput(turf._id, {
      name,
      sport: sport.name,
      sportConfigKey: sport.key,
      selectedEventKeys: [eventKey],
      registrationType: 'Individual',
      entryFee: 0,
    }),
  });
  const tennisResult = await createIndividualTournament(tennis, 'Inactive Tennis Registration');
  const historicalRegistration = await Registration.create({
    user: historicalPlayer._id,
    player: historicalPlayer._id,
    tournament: tennisResult.body.tournament._id,
    registrationType: 'Individual',
    eventKey: 'mens-singles',
    eventName: 'Men’s Singles',
    slotNumber: 1,
  });

  const deactivated = await callController(updateSportConfiguration, {
    user: admin,
    params: { sportKey: tennis.key },
    body: { active: false },
  });
  assert.equal(deactivated.statusCode, 200);

  const blocked = await callController(createRegistration, {
    user: player,
    body: {
      tournament: String(tennisResult.body.tournament._id),
      eventKey: 'mens-singles',
      registrationType: 'Individual',
      slotNumber: 2,
    },
  });
  assert.equal(blocked.statusCode, 400);
  assert.match(blocked.body.message, /sport is inactive/i);
  assert.equal(await Registration.countDocuments({ tournament: tennisResult.body.tournament._id }), 1);
  const readable = await callController(getRegistrations, { user: historicalPlayer });
  assert.equal(readable.body.registrations.some(({ _id }) => String(_id) === String(historicalRegistration._id)), true);

  const badmintonResult = await createIndividualTournament(badminton, 'Active Badminton Registration');
  const allowed = await callController(createRegistration, {
    user: activePlayer,
    body: {
      tournament: String(badmintonResult.body.tournament._id),
      eventKey: 'mens-singles',
      registrationType: 'Individual',
      slotNumber: 1,
    },
  });
  assert.equal(allowed.statusCode, 201);
});

test('new registrations reject missing, null, malformed, and incomplete event configuration snapshots', async () => {
  const owner = await makeUser('turf-owner', 'invalid-event-snapshot');
  const player = await makeUser('player', 'invalid-event-snapshot');
  const turf = await makeTurf(owner);
  const cricket = await SportConfiguration.create(defaultSportsCatalog.find(({ key }) => key === 'cricket'));
  const created = await callController(createTournament, {
    user: owner,
    body: tournamentInput(turf._id, {
      name: 'Snapshot Validation Cup',
      sport: cricket.name,
      sportConfigKey: cricket.key,
      selectedEventKeys: ['team'],
      registrationType: 'Team',
    }),
  });
  assert.equal(created.statusCode, 201);
  const tournamentId = created.body.tournament._id;
  const originalSnapshot = created.body.tournament.events[0].configurationSnapshot;
  const incompleteSnapshot = JSON.parse(JSON.stringify(originalSnapshot));
  delete incompleteSnapshot.format.minimumPlayers;
  const emptySnapshot = {};
  const nullSportKeySnapshot = JSON.parse(JSON.stringify(originalSnapshot));
  nullSportKeySnapshot.sportKey = null;
  const cases = [
    ['missing', { $unset: { 'events.0.configurationSnapshot': 1 } }],
    ['null', { $set: { 'events.0.configurationSnapshot': null } }],
    ['empty', { $set: { 'events.0.configurationSnapshot': emptySnapshot } }],
    ['malformed', { $set: { 'events.0.configurationSnapshot': 'not-an-object' } }],
    ['incomplete', { $set: { 'events.0.configurationSnapshot': incompleteSnapshot } }],
    ['null sport key', { $set: { 'events.0.configurationSnapshot': nullSportKeySnapshot } }],
  ];

  for (const [label, update] of cases) {
    await Tournament.collection.updateOne({ _id: tournamentId }, update);
    const result = await callController(createRegistration, {
      user: player,
      body: {
        tournament: String(tournamentId),
        eventKey: 'team',
        slotNumber: 1,
        registrationType: 'Team',
      },
    });
    assert.equal(result.statusCode, 400, label);
    assert.match(result.body.message, /approved historical source/i, label);
    assert.equal(await Registration.countDocuments({ tournament: tournamentId }), 0, label);
    assert.equal(await Payment.countDocuments({ registration: { $exists: true } }), 0, label);
    await Tournament.collection.updateOne({ _id: tournamentId }, {
      $set: { 'events.0.configurationSnapshot': originalSnapshot },
    });
  }
});

test('legacy tournament sport names resolve only by exact unique match and enforce activity', async () => {
  const owner = await makeUser('turf-owner', 'legacy-sport-reference');
  const turf = await makeTurf(owner);
  const tennis = await SportConfiguration.create(defaultSportsCatalog.find(({ key }) => key === 'tennis'));
  const created = await callController(createTournament, {
    user: owner,
    body: tournamentInput(turf._id, {
      name: 'Legacy Tennis Cup',
      sport: tennis.name,
      sportConfigKey: tennis.key,
      selectedEventKeys: ['mens-singles'],
      registrationType: 'Individual',
      entryFee: 0,
    }),
  });
  assert.equal(created.statusCode, 201);
  const tournamentId = created.body.tournament._id;
  const removeKeys = () => Tournament.collection.updateOne({ _id: tournamentId }, {
    $unset: {
      sportConfigKey: 1,
      'events.0.configurationSnapshot.sportKey': 1,
    },
  });
  await removeKeys();

  const exactMatch = await callController(createRegistration, {
    user: await makeUser('player', 'legacy-sport-exact'),
    body: {
      tournament: String(tournamentId),
      eventKey: 'mens-singles',
      registrationType: 'Individual',
      slotNumber: 1,
    },
  });
  assert.equal(exactMatch.statusCode, 201);

  await Tournament.updateOne({ _id: tournamentId }, { $set: { sport: 'Tennis-ish' } });
  const noMatch = await callController(createRegistration, {
    user: await makeUser('player', 'legacy-sport-no-match'),
    body: {
      tournament: String(tournamentId),
      eventKey: 'mens-singles',
      registrationType: 'Individual',
      slotNumber: 2,
    },
  });
  assert.equal(noMatch.statusCode, 400);
  assert.match(noMatch.body.message, /does not match a current sport configuration/i);

  await Tournament.updateOne({ _id: tournamentId }, {
    $set: { sport: tennis.name, sportConfigKey: 'missing-sport-key' },
  });
  const invalidKey = await callController(createRegistration, {
    user: await makeUser('player', 'legacy-sport-invalid-key'),
    body: {
      tournament: String(tournamentId),
      eventKey: 'mens-singles',
      registrationType: 'Individual',
      slotNumber: 2,
    },
  });
  assert.equal(invalidKey.statusCode, 400);
  assert.match(invalidKey.body.message, /could not be found/i);

  const firstLegacySport = JSON.parse(JSON.stringify(tennis.toObject()));
  delete firstLegacySport._id;
  firstLegacySport.key = 'legacy-sport-one';
  firstLegacySport.name = 'Legacy Sport';
  const first = await SportConfiguration.create(firstLegacySport);
  const ambiguousTournament = await callController(createTournament, {
    user: owner,
    body: tournamentInput(turf._id, {
      name: 'Ambiguous Legacy Sport Cup',
      sport: first.name,
      sportConfigKey: first.key,
      selectedEventKeys: ['mens-singles'],
      registrationType: 'Individual',
      entryFee: 0,
    }),
  });
  assert.equal(ambiguousTournament.statusCode, 201);
  const secondLegacySport = { ...firstLegacySport, key: 'legacy-sport-two', name: 'legacy sport' };
  await SportConfiguration.create(secondLegacySport);
  await Tournament.collection.updateOne({ _id: ambiguousTournament.body.tournament._id }, {
    $unset: {
      sportConfigKey: 1,
      'events.0.configurationSnapshot.sportKey': 1,
    },
  });
  const ambiguous = await callController(createRegistration, {
    user: await makeUser('player', 'legacy-sport-ambiguous'),
    body: {
      tournament: String(ambiguousTournament.body.tournament._id),
      eventKey: 'mens-singles',
      registrationType: 'Individual',
      slotNumber: 1,
    },
  });
  assert.equal(ambiguous.statusCode, 400);
  assert.match(ambiguous.body.message, /matches multiple current sport configurations/i);

  await Tournament.updateOne({ _id: tournamentId }, { $unset: { sportConfigKey: 1 } });
  await SportConfiguration.updateOne({ _id: tennis._id }, { $set: { active: false } });
  const inactive = await callController(createRegistration, {
    user: await makeUser('player', 'legacy-sport-inactive'),
    body: {
      tournament: String(tournamentId),
      eventKey: 'mens-singles',
      registrationType: 'Individual',
      slotNumber: 2,
    },
  });
  assert.equal(inactive.statusCode, 400);
  assert.match(inactive.body.message, /sport is inactive/i);
});

test('shooting migration maps exact legacy disciplines and preserves ambiguous, malformed, and historical data', async () => {
  const owner = await makeUser('turf-owner', 'shooting-migration');
  const turf = await makeTurf(owner);
  const legacySport = JSON.parse(JSON.stringify(
    defaultSportsCatalog.find(({ key }) => key === 'rifle-pistol-shooting')
  ));
  const knownLegacyValues = [
    '10m Air Rifle',
    '50m Rifle 3 Positions',
    '10m Air Pistol',
    '25m Pistol',
    '25m Rapid Fire Pistol',
  ];
  legacySport.formats[0].weaponCategories = [];
  legacySport.formats[0].disciplines = [];
  legacySport.formats[0].specializations = [...knownLegacyValues, 'Rifle', 'Legacy shooting option', '10m Air Rifle'];
  for (const format of legacySport.formats.slice(1)) {
    delete format.weaponCategories;
    delete format.disciplines;
    delete format.specializations;
  }
  const [configuration] = await SportConfiguration.create([legacySport]);
  await SportConfiguration.collection.updateOne({ _id: configuration._id }, {
    $set: {
      'formats.0.specializations.6': 99,
      'formats.0.specializations.7': null,
      'formats.1.specializations': 'malformed legacy field',
    },
  });
  const legacyDocument = await SportConfiguration.collection.findOne({ _id: configuration._id });

  const snapshot = {
    format: {
      specializations: ['Legacy event option'],
      weaponCategories: ['Legacy category'],
      disciplines: [],
    },
  };
  const tournament = await Tournament.create({
    name: 'Legacy Shooting Snapshot',
    sport: legacySport.name,
    sportConfigKey: legacySport.key,
    city: 'Vadodara',
    status: 'draft',
    registrationType: 'Individual',
    turf: turf._id,
    organizer: owner._id,
    events: [{
      key: 'individual-shooter',
      name: 'Individual Shooter',
      registrationType: 'Individual',
      eventType: 'individual',
      configurationSnapshot: snapshot,
    }],
  });
  const registrations = [];
  const registrationCases = [
    ...knownLegacyValues.map((specialization) => ({ specialization })),
    { specialization: 'Rifle' },
    { specialization: 'Unknown legacy value' },
    { specialization: '10m Air Rifle', weaponCategory: 'Rifle', disciplineKey: '10m-air-rifle' },
    { specialization: '10m Air Rifle', weaponCategory: 'Pistol', disciplineKey: '10m-air-pistol' },
    { specialization: '10m Air Pistol', weaponCategory: 'Pistol' },
    {},
    { specialization: 'malformed placeholder' },
  ];
  for (const [index, registrationCase] of registrationCases.entries()) {
    const player = await makeUser('player', `shooting-migration-${index}`);
    registrations.push(await Registration.create({
      user: player._id,
      player: player._id,
      tournament: tournament._id,
      registrationType: 'Individual',
      eventKey: 'individual-shooter',
      eventName: 'Individual Shooter',
      slotNumber: index + 1,
      ...registrationCase,
    }));
  }
  const malformedRegistration = registrations[registrations.length - 1];
  await Registration.collection.updateOne(
    { _id: malformedRegistration._id },
    { $set: { specialization: 42 } },
  );
  const team = await Team.create({
    name: 'Shooting Legacy Team',
    normalizedName: 'shooting legacy team',
    sport: legacySport.name,
    creator: owner._id,
    guestMembers: [{ name: 'Legacy Guest', mobile: '9876543210', specialization: 'Legacy team specialization' }],
  });
  const teamPlayer = await makeUser('player', 'shooting-migration-team-member');
  const membership = await TeamMembership.create({
    team: team._id,
    user: teamPlayer._id,
    specialization: 'Legacy team member specialization',
  });
  const unrelatedSport = await SportConfiguration.create(defaultSportsCatalog.find(({ key }) => key === 'tennis'));
  const unrelatedTournament = await Tournament.create({
    name: 'Unrelated Tennis Tournament',
    sport: unrelatedSport.name,
    sportConfigKey: unrelatedSport.key,
    city: 'Vadodara',
    status: 'draft',
    registrationType: 'Individual',
    turf: turf._id,
    organizer: owner._id,
  });
  const unrelatedPlayer = await makeUser('player', 'unrelated-migration-registration');
  const unrelatedRegistration = await Registration.create({
    user: unrelatedPlayer._id,
    player: unrelatedPlayer._id,
    tournament: unrelatedTournament._id,
    registrationType: 'Individual',
    specialization: '10m Air Rifle',
    eventKey: 'mens-singles',
    slotNumber: 1,
  });
  const unrelatedFormatsBefore = unrelatedSport.formats.map((format) => format.toObject());

  const result = await migrateShootingConfigurations();
  assert.equal(result.matched, 1);
  assert.equal(result.modified, 1);
  assert.equal(result.registrationsMatched, registrationCases.length - 1);
  assert.equal(result.registrationsModified, 6);
  assert.equal(result.mappedConfigurationSpecializations, knownLegacyValues.length);

  const migrated = await SportConfiguration.findById(configuration._id);
  assert.ok(migrated.formats[0].weaponCategories.includes('Rifle'));
  assert.ok(migrated.formats[0].weaponCategories.includes('Pistol'));
  assert.deepEqual(
    new Set(migrated.formats[0].disciplines.map(({ key }) => key)),
    new Set([
      '10m-air-rifle',
      '50m-rifle-3-positions',
      '10m-air-pistol',
      '25m-pistol',
      '25m-rapid-fire-pistol',
    ]),
  );
  const migratedRaw = await SportConfiguration.collection.findOne({ _id: configuration._id });
  assert.deepEqual(migratedRaw.formats[0].specializations, legacyDocument.formats[0].specializations);
  assert.equal(migratedRaw.formats[1].specializations, 'malformed legacy field');
  assert.deepEqual((await Tournament.findById(tournament._id)).events[0].configurationSnapshot, snapshot);

  const migratedRegistrations = await Registration.collection.find({ tournament: tournament._id })
    .sort({ slotNumber: 1 })
    .toArray();
  for (let index = 0; index < knownLegacyValues.length; index += 1) {
    const discipline = migrated.formats[0].disciplines.find(({ name }) => name === knownLegacyValues[index]);
    assert.equal(migratedRegistrations[index].weaponCategory, discipline.weaponCategory);
    assert.equal(migratedRegistrations[index].disciplineKey, discipline.key);
    assert.equal(migratedRegistrations[index].specialization, knownLegacyValues[index]);
  }
  assert.equal(migratedRegistrations[5].weaponCategory, undefined);
  assert.equal(migratedRegistrations[5].specialization, 'Rifle');
  assert.equal(migratedRegistrations[6].weaponCategory, undefined);
  assert.equal(migratedRegistrations[6].specialization, 'Unknown legacy value');
  assert.equal(migratedRegistrations[7].weaponCategory, 'Rifle');
  assert.equal(migratedRegistrations[7].disciplineKey, '10m-air-rifle');
  assert.equal(migratedRegistrations[8].weaponCategory, 'Pistol');
  assert.equal(migratedRegistrations[8].disciplineKey, '10m-air-pistol');
  assert.equal(migratedRegistrations[9].weaponCategory, 'Pistol');
  assert.equal(migratedRegistrations[9].disciplineKey, '10m-air-pistol');
  assert.equal(migratedRegistrations[10].specialization, undefined);
  assert.equal(migratedRegistrations[11].specialization, 42);
  assert.ok(result.review.some(({ specialization, reason }) => (
    specialization === 'Rifle' && /does not identify a unique discipline/i.test(reason)
  )));
  assert.ok(result.review.some(({ specialization }) => specialization === 'Unknown legacy value'));
  assert.ok(result.review.some(({ specialization, reason }) => (
    specialization === 42 && /malformed/i.test(reason)
  )));
  assert.deepEqual((await Team.findById(team._id)).guestMembers[0].specialization, 'Legacy team specialization');
  assert.equal((await TeamMembership.findById(membership._id)).specialization, 'Legacy team member specialization');
  assert.deepEqual((await SportConfiguration.findById(unrelatedSport._id)).formats.map((format) => format.toObject()), unrelatedFormatsBefore);
  const unchangedUnrelatedRegistration = await Registration.collection.findOne({ _id: unrelatedRegistration._id });
  assert.equal(unchangedUnrelatedRegistration.specialization, '10m Air Rifle');
  assert.equal(unchangedUnrelatedRegistration.weaponCategory, undefined);
  assert.equal(unchangedUnrelatedRegistration.disciplineKey, undefined);

  assert.deepEqual((await Tournament.findById(tournament._id)).events[0].configurationSnapshot, snapshot);
  const repeated = await migrateShootingConfigurations();
  assert.equal(repeated.matched, 1);
  assert.equal(repeated.modified, 0);
  assert.equal(repeated.registrationsModified, 0);
  assert.deepEqual(
    await Registration.collection.find({ tournament: tournament._id }).sort({ slotNumber: 1 }).toArray(),
    migratedRegistrations,
  );
  const repeatedConfig = await SportConfiguration.collection.findOne({ _id: configuration._id });
  assert.deepEqual(
    repeatedConfig.formats[0].disciplines.map(({ key }) => key),
    migratedRaw.formats[0].disciplines.map(({ key }) => key),
  );
});

test('shooting migration preserves unsupported and malformed format keys for review', async () => {
  const sport = JSON.parse(JSON.stringify(
    defaultSportsCatalog.find(({ key }) => key === 'rifle-pistol-shooting')
  ));
  const validFormat = {
    ...sport.formats[0],
    weaponCategories: [],
    disciplines: [],
    specializations: ['10m Air Rifle'],
  };
  const formats = [
    validFormat,
    { key: 'custom-shooting-event', name: 'Custom Shooting Event', specializations: ['Legacy option'] },
    { key: '', name: 'Empty Key Event', specializations: ['10m Air Pistol'] },
    { name: 'Missing Key Event', specializations: ['10m Air Rifle'] },
    { key: null, name: 'Null Key Event', specializations: ['10m Air Rifle'] },
    { key: 42, name: 'Malformed Key Event', specializations: ['10m Air Rifle'] },
    null,
  ];
  const [configuration] = await SportConfiguration.create([sport]);
  await SportConfiguration.collection.updateOne(
    { _id: configuration._id },
    { $set: { formats } },
  );
  const before = await SportConfiguration.collection.findOne({ _id: configuration._id });

  const result = await migrateShootingConfigurations();
  const migrated = await SportConfiguration.collection.findOne({ _id: configuration._id });

  assert.equal(result.modified, 1);
  assert.deepEqual(migrated.formats.slice(1), before.formats.slice(1));
  assert.deepEqual(migrated.formats[0].specializations, ['10m Air Rifle']);
  assert.ok(migrated.formats[0].weaponCategories.includes('Rifle'));
  assert.ok(migrated.formats[0].disciplines.some(({ key }) => key === '10m-air-rifle'));
  assert.ok(result.review.some(({ formatKey, reason }) => (
    formatKey === 'custom-shooting-event' && /unsupported shooting format key/i.test(reason)
  )));
  assert.ok(result.review.some(({ formatKey, reason }) => (
    formatKey === '' && /format key is malformed/i.test(reason)
  )));
  const malformedKeyReviews = result.review.filter(({ reason }) => /format key is malformed/i.test(reason));
  assert.ok(malformedKeyReviews.some(({ specialization }) => specialization === ''));
  assert.ok(malformedKeyReviews.some(({ specialization }) => specialization === undefined));
  assert.ok(malformedKeyReviews.some(({ specialization }) => specialization === null));
  assert.ok(malformedKeyReviews.some(({ specialization }) => specialization === 42));
  assert.ok(result.review.some(({ specialization, reason }) => (
    specialization === null && /malformed event format/i.test(reason)
  )));

  const repeated = await migrateShootingConfigurations();
  const repeatedConfiguration = await SportConfiguration.collection.findOne({ _id: configuration._id });
  assert.equal(repeated.modified, 0);
  assert.deepEqual(repeatedConfiguration.formats, migrated.formats);
});

const futureDate = (days = 14) => {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  date.setUTCHours(0, 0, 0, 0);
  return date;
};

const callController = async (controller, req) => {
  const res = response();
  let nextError;
  await controller(req, res, (error) => { nextError = error; });
  if (nextError) throw nextError;
  return res;
};

const tournamentInput = (turfId, overrides = {}) => ({
  name: 'Phase Six Cup',
  sport: 'Cricket',
  city: 'Vadodara',
  turf: String(turfId),
  status: 'open',
  registrationType: 'Team',
  teamCapacity: 4,
  teamSize: 11,
  entryFee: 1500,
  startDate: futureDate(14).toISOString(),
  registrationDeadline: futureDate(10).toISOString(),
  ...overrides,
});

const createConfiguredTournament = async (
  owner,
  turf,
  overrides = {},
  sportKey = 'cricket',
  requestedEventKey,
) => {
  let sport = await SportConfiguration.findOne({ key: sportKey });
  if (!sport) {
    const configuration = JSON.parse(JSON.stringify(
      defaultSportsCatalog.find(({ key }) => key === sportKey)
    ));
    if (sportKey === 'cricket' && (requestedEventKey === undefined || requestedEventKey === 'team')) {
      const teamFormat = configuration.formats.find(({ key }) => key === 'team');
      teamFormat.minimumPlayers = 1;
      teamFormat.maximumPlayers = 15;
      delete teamFormat.startingPlayers;
      delete teamFormat.squadSize;
      delete teamFormat.reserves;
      teamFormat.roles = [];
      teamFormat.positions = [];
      teamFormat.positionRoles = [];
      teamFormat.specializations = [];
      teamFormat.formations = [];
    }
    sport = await SportConfiguration.create(configuration);
  }
  const eventKey = requestedEventKey || overrides.selectedEventKeys?.[0] || sport.formats[0]?.key;
  const format = sport.formats.find(({ key }) => key === eventKey);
  return callController(createTournament, {
    user: owner,
    body: tournamentInput(turf._id, {
      sport: sport.name,
      sportConfigKey: sport.key,
      selectedEventKeys: [eventKey],
      registrationType: format.registrationType,
      ...overrides,
    }),
  });
};

// A registered player with a team they captain, ready for tournament registration.
const makePlayerWithTeam = async (suffix, turf) => {
  const player = await makeUser('player', suffix);
  const team = await Team.create({
    name: `Team ${suffix}`,
    normalizedName: `team ${suffix}`,
    sport: 'Cricket',
    creator: player._id,
    turf: turf._id,
  });
  await TeamMembership.create({ team: team._id, user: player._id, role: 'captain', status: 'active' });
  return { player, team };
};

const submitTeamRegistration = async ({ user, tournamentId, team, slotNumber, extra = {} }) => {
  return callController(createRegistration, {
    user,
    body: {
      tournament: String(tournamentId),
      eventKey: 'team',
      registrationType: 'Team',
      teamId: String(team._id),
      slotNumber,
      ...extra,
    },
  });
};

const makeCaptainRegistrationFixture = async (suffix, { includeTeammates = false } = {}) => {
  const owner = await makeUser('turf-owner', `captain-registration-${suffix}`);
  const turf = await makeTurf(owner);
  const tournamentResult = await createConfiguredTournament(owner, turf, {
    name: `Captain Registration ${suffix}`,
  });
  const captain = await makeUser('player', `captain-registration-${suffix}`);
  const team = await Team.create({
    name: `Captain Registration Team ${suffix}`,
    normalizedName: `captain registration team ${suffix}`,
    sport: 'Cricket',
    creator: owner._id,
    guestMembers: includeTeammates ? [{
      name: 'Guest Teammate',
      mobile: '9876543210',
      age: 24,
    }] : [],
  });
  await TeamMembership.create({
    team: team._id,
    user: captain._id,
    role: 'captain',
    status: 'active',
  });

  let unverifiedTeammate;
  if (includeTeammates) {
    unverifiedTeammate = await makeUser('player', `unverified-teammate-${suffix}`);
    await User.updateOne({ _id: unverifiedTeammate._id }, { $unset: { emailVerifiedAt: 1 } });
    await TeamMembership.create({
      team: team._id,
      user: unverifiedTeammate._id,
      role: 'member',
      status: 'active',
    });
  }

  return {
    owner,
    tournament: tournamentResult.body.tournament,
    captain,
    team,
    unverifiedTeammate,
  };
};

const registerCaptainFixtureTeam = (fixture) => submitTeamRegistration({
  user: fixture.owner,
  tournamentId: fixture.tournament._id,
  team: fixture.team,
  slotNumber: 1,
});

// ---------------------------------------------------------------------------
// 9 + 10 — Free player account registration is separate from tournament fees
// ---------------------------------------------------------------------------
// Account creation (authController) never references a tournament or a payment.
// This asserts the separation structurally: registering a player creates a User
// with no payment/registration/fee artifacts at all.
test('player account creation is free and creates no payment or registration records', async () => {
  const player = await makeUser('player', 'freeaccount');
  assert.equal(player.role, 'player');
  assert.equal(await Payment.countDocuments({ payer: player._id }), 0);
  assert.equal(await Registration.countDocuments({ user: player._id }), 0);
  assert.equal(player.toObject().feeAmountMinor, undefined);
});

// ---------------------------------------------------------------------------
// Tournament creation: ownership + validation
// ---------------------------------------------------------------------------
test('turf-owner can only create a tournament against a turf they own', async () => {
  const owner = await makeUser('turf-owner', 'owner');
  const other = await makeUser('turf-owner', 'other');
  const ownTurf = await makeTurf(owner);
  const otherTurf = await makeTurf(other);

  const created = await callController(createTournament, {
    user: owner,
    body: tournamentInput(ownTurf._id),
  });
  assert.equal(created.statusCode, 201);
  assert.equal(created.body.tournament.entryFee, 1500);

  const denied = await callController(createTournament, {
    user: owner,
    body: tournamentInput(otherTurf._id, { name: 'Stolen Venue Cup' }),
  });
  assert.equal(denied.statusCode, 403);
  assert.match(denied.body.message, /your own turf/i);
  assert.equal(await Tournament.countDocuments({ name: 'Stolen Venue Cup' }), 0);
});

test('tournament creation rejects invalid dates, negative fees, bad slots and bad team sizes', async () => {
  const owner = await makeUser('turf-owner', 'validation');
  const turf = await makeTurf(owner);

  const negativeFee = await callController(createTournament, {
    user: owner,
    body: tournamentInput(turf._id, { entryFee: -100 }),
  });
  assert.equal(negativeFee.statusCode, 400);
  assert.match(negativeFee.body.message, /cannot be negative/i);

  const badCapacity = await callController(createTournament, {
    user: owner,
    body: tournamentInput(turf._id, { name: 'Frac Slots', teamCapacity: 2.5 }),
  });
  assert.equal(badCapacity.statusCode, 400);

  const badTeamSize = await callController(createTournament, {
    user: owner,
    body: tournamentInput(turf._id, { name: 'Zero Team' , teamSize: 0 }),
  });
  assert.equal(badTeamSize.statusCode, 400);

  const badDeadline = await callController(createTournament, {
    user: owner,
    body: tournamentInput(turf._id, {
      name: 'Late Deadline',
      startDate: futureDate(5).toISOString(),
      registrationDeadline: futureDate(10).toISOString(),
    }),
  });
  assert.equal(badDeadline.statusCode, 400);
  assert.match(badDeadline.body.message, /close before the tournament starts/i);

  const endBeforeStart = await callController(createTournament, {
    user: owner,
    body: tournamentInput(turf._id, {
      name: 'Backwards',
      endDate: futureDate(2).toISOString(),
      startDate: futureDate(14).toISOString(),
    }),
  });
  assert.equal(endBeforeStart.statusCode, 400);
  assert.match(endBeforeStart.body.message, /end date/i);

  assert.equal(await Tournament.countDocuments({ organizer: owner._id }), 0);
});

test('tournament creation rejects unsupported client fields such as organizer or fee injection', async () => {
  const owner = await makeUser('turf-owner', 'inject');
  const turf = await makeTurf(owner);
  const victim = await makeUser('turf-owner', 'victim');

  const injected = await callController(createTournament, {
    user: owner,
    body: { ...tournamentInput(turf._id), organizer: String(victim._id) },
  });
  assert.equal(injected.statusCode, 400);
  assert.match(injected.body.message, /Unsupported tournament field/i);
});

test('an organizer can update only their own tournament and the turf rule still applies', async () => {
  const owner = await makeUser('turf-owner', 'upd');
  const other = await makeUser('turf-owner', 'nope');
  const ownTurf = await makeTurf(owner);
  const otherTurf = await makeTurf(other);
  const created = await callController(createTournament, { user: owner, body: tournamentInput(ownTurf._id) });
  const id = created.body.tournament._id;

  const updated = await callController(updateTournament, {
    user: owner,
    params: { tournamentId: String(id) },
    body: { entryFee: 2000 },
  });
  assert.equal(updated.statusCode, 200);
  assert.equal(updated.body.tournament.entryFee, 2000);

  const denied = await callController(updateTournament, {
    user: other,
    params: { tournamentId: String(id) },
    body: { entryFee: 1 },
  });
  assert.equal(denied.statusCode, 403);

  const stolenTurf = await callController(updateTournament, {
    user: owner,
    params: { tournamentId: String(id) },
    body: { turf: String(otherTurf._id) },
  });
  assert.equal(stolenTurf.statusCode, 403);
  const persisted = await Tournament.findById(id);
  assert.equal(persisted.entryFee, 2000);
  assert.equal(String(persisted.turf), String(ownTurf._id));
});

// ---------------------------------------------------------------------------
// 4 — Relationship validation
// ---------------------------------------------------------------------------
test('registration is rejected when the team or tournament relationship is invalid', async () => {
  const owner = await makeUser('turf-owner', 'rel');
  const turf = await makeTurf(owner);
  const t = await createConfiguredTournament(owner, turf);
  const tournamentId = String(t.body.tournament._id);
  const { player, team } = await makePlayerWithTeam('rel', turf);

  const missingTournament = await callController(createRegistration, {
    user: player,
    body: { tournament: String(new mongoose.Types.ObjectId()), teamId: String(team._id), slotNumber: 1 },
  });
  assert.equal(missingTournament.statusCode, 404);

  const wrongSportTeam = await Team.create({
    name: 'Football Team',
    normalizedName: 'football team',
    sport: 'Football',
    creator: player._id,
  });
  await TeamMembership.create({ team: wrongSportTeam._id, user: player._id, role: 'captain', status: 'active' });
  const sportMismatch = await submitTeamRegistration({
    user: player,
    tournamentId,
    team: wrongSportTeam,
    slotNumber: 1,
  });
  assert.equal(sportMismatch.statusCode, 400);
  assert.match(sportMismatch.body.message, /tournament sport/i);
});

// ---------------------------------------------------------------------------
// 3 — Team registration authorization (only captain/owner)
// ---------------------------------------------------------------------------
test('a non-captain cannot register another player team', async () => {
  const owner = await makeUser('turf-owner', 'authz');
  const turf = await makeTurf(owner);
  const t = await createConfiguredTournament(owner, turf);
  const tournamentId = String(t.body.tournament._id);
  const { team } = await makePlayerWithTeam('membership', turf);
  const outsider = await makeUser('player', 'outsider');

  const denied = await submitTeamRegistration({
    user: outsider,
    tournamentId,
    team,
    slotNumber: 1,
  });
  assert.equal(denied.statusCode, 403);
  assert.equal(await Registration.countDocuments({ tournament: tournamentId }), 0);
});

// ---------------------------------------------------------------------------
// 2 + 3 — Successful team registration visibility, fee trust, status
// ---------------------------------------------------------------------------
test('team registration trusts the database fee, not the submitted fee, and is visible', async () => {
  const owner = await makeUser('turf-owner', 'fee');
  const turf = await makeTurf(owner);
  const t = await createConfiguredTournament(owner, turf, { entryFee: 1500 });
  const tournamentId = String(t.body.tournament._id);
  const { player, team } = await makePlayerWithTeam('fee', turf);

  const created = await callController(createRegistration, {
    user: player,
    body: { tournament: tournamentId, eventKey: 'team', registrationType: 'Team', teamId: String(team._id), slotNumber: 1, entryFee: 1, totalFee: 1 },
  });

  // A fee field is not even accepted — the request is rejected as unsupported.
  assert.equal(created.statusCode, 400);
  assert.match(created.body.message, /Unsupported registration field/i);

  const createdClean = await submitTeamRegistration({
    user: player,
    tournamentId,
    team,
    slotNumber: 1,
  });
  assert.equal(createdClean.statusCode, 201);
  const registration = createdClean.body.registration;
  assert.equal(registration.feeAmountMinor, 150000); // ₹1500 -> 150000 paise
  assert.equal(registration.paymentStatus, 'pending');
  assert.equal(registration.status, 'pending_payment');
  assert.equal(registration.teamName, team.name);

  // Visible in the player's own registrations AND the organizer's management view.
  const stored = await Registration.findById(registration._id).select('+currentPayment');
  assert.equal(stored.feeAmountMinor, 150000);
  const payment = await Payment.findOne({ registration: registration._id });
  assert.ok(payment);
  assert.equal(payment.amountMinor, 150000);
  assert.equal(String(stored.currentPayment), String(payment._id));
});

test('team registration accepts an active verified Player captain with guest and unverified Player teammates', async () => {
  const fixture = await makeCaptainRegistrationFixture('valid', { includeTeammates: true });

  const result = await registerCaptainFixtureTeam(fixture);

  assert.equal(result.statusCode, 201);
  assert.equal(result.body.registration.participantCount, 3);
  assert.equal(fixture.unverifiedTeammate.active, true);
  assert.ok(fixture.captain.emailVerifiedAt);
});

test('team registration rejects an unverified captain', async () => {
  const fixture = await makeCaptainRegistrationFixture('unverified');
  await User.updateOne({ _id: fixture.captain._id }, { $unset: { emailVerifiedAt: 1 } });

  const result = await registerCaptainFixtureTeam(fixture);

  assert.equal(result.statusCode, 400);
  assert.match(result.body.message, /active captain with a verified Player account/i);
  assert.equal(await Registration.countDocuments({ tournament: fixture.tournament._id }), 0);
});

test('team registration rejects an inactive captain', async () => {
  const fixture = await makeCaptainRegistrationFixture('inactive');
  await User.updateOne({ _id: fixture.captain._id }, { $set: { active: false } });

  const result = await registerCaptainFixtureTeam(fixture);

  assert.equal(result.statusCode, 400);
  assert.match(result.body.message, /active captain with a verified Player account/i);
  assert.equal(await Registration.countDocuments({ tournament: fixture.tournament._id }), 0);
});

test('team registration rejects a captain whose account role changed after team creation', async () => {
  const fixture = await makeCaptainRegistrationFixture('role-changed');
  await User.updateOne({ _id: fixture.captain._id }, { $set: { role: 'coach' } });

  const result = await registerCaptainFixtureTeam(fixture);

  assert.equal(result.statusCode, 400);
  assert.match(result.body.message, /active captain with a verified Player account/i);
  assert.equal(await Registration.countDocuments({ tournament: fixture.tournament._id }), 0);
});

test('team registration rejects a captain membership whose User account no longer exists', async () => {
  const fixture = await makeCaptainRegistrationFixture('missing-account');
  await User.deleteOne({ _id: fixture.captain._id });

  const result = await registerCaptainFixtureTeam(fixture);

  assert.equal(result.statusCode, 400);
  assert.match(result.body.message, /active captain with a verified Player account/i);
  assert.equal(await Registration.countDocuments({ tournament: fixture.tournament._id }), 0);
});

// ---------------------------------------------------------------------------
// 12 + 11 — Payment verification gate
// ---------------------------------------------------------------------------
test('a paid registration is not confirmed until the payment provider verifies it', async () => {
  const owner = await makeUser('turf-owner', 'verify');
  const turf = await makeTurf(owner);
  const t = await createConfiguredTournament(owner, turf);
  const tournamentId = String(t.body.tournament._id);
  const { player, team } = await makePlayerWithTeam('verify', turf);
  const created = await submitTeamRegistration({
    user: player,
    tournamentId,
    team,
    slotNumber: 1,
  });
  const registrationId = String(created.body.registration._id);

  const confirmed = await callController(confirmRegistration, {
    user: player,
    params: { registrationId },
  });
  // No provider is connected, so confirmation must fail with 402 and the
  // registration must remain pending_payment.
  assert.equal(confirmed.statusCode, 402);
  assert.equal(confirmed.body.paymentProviderConfigured, false);
  const persisted = await Registration.findById(registrationId);
  assert.equal(persisted.status, 'pending_payment');
  assert.equal(persisted.paymentStatus, 'pending');
});

test('a legitimately free (individual) registration is confirmed without payment', async () => {
  const owner = await makeUser('turf-owner', 'free');
  const turf = await makeTurf(owner);
  const t = await createConfiguredTournament(owner, turf, {
    name: 'Free Individual Cup',
    entryFee: 0,
    teamCapacity: 8,
    teamSize: 1,
  }, 'tennis', 'mens-singles');
  assert.equal(t.statusCode, 201);
  const tournamentId = String(t.body.tournament._id);
  const player = await makeUser('player', 'freeentry');

  const created = await callController(createRegistration, {
    user: player,
    body: { tournament: tournamentId, eventKey: 'mens-singles', registrationType: 'Individual', slotNumber: 1 },
  });
  assert.equal(created.statusCode, 201);
  assert.equal(created.body.registration.feeAmountMinor, 0);
  assert.equal(created.body.registration.paymentStatus, 'free');
  assert.equal(created.body.registration.status, 'confirmed');
  assert.equal(await Payment.countDocuments({ payer: player._id }), 0);
});

test('shooting registration requires a weapon category and its matching discipline', async () => {
  const owner = await makeUser('turf-owner', 'shooting-registration');
  const turf = await makeTurf(owner);
  const sport = defaultSportsCatalog.find(({ key }) => key === 'rifle-pistol-shooting');
  await Turf.updateOne({ _id: turf._id }, {
    $set: { sport: sport.name, sports: [sport.name] },
  });
  await SportConfiguration.create(sport);
  const createdTournament = await callController(createTournament, {
    user: owner,
    body: tournamentInput(turf._id, {
      name: 'Shooting Registration Cup',
      sport: sport.name,
      sportConfigKey: sport.key,
      selectedEventKeys: ['individual-shooter'],
      eventOverrides: {
        'individual-shooter': { capacity: 4, entryFee: 0 },
      },
      registrationType: 'Individual',
      teamCapacity: 4,
      teamSize: 1,
      entryFee: 0,
    }),
  });
  assert.equal(createdTournament.statusCode, 201);
  const player = await makeUser('player', 'shooting-registration');
  const tournamentId = String(createdTournament.body.tournament._id);

  const mismatched = await callController(createRegistration, {
    user: player,
    body: {
      tournament: tournamentId,
      eventKey: 'individual-shooter',
      registrationType: 'Individual',
      slotNumber: 1,
      weaponCategory: 'Pistol',
      disciplineKey: '10m-air-rifle',
    },
  });
  assert.equal(mismatched.statusCode, 400);
  assert.match(mismatched.body.message, /weapon category and discipline/i);

  const valid = await callController(createRegistration, {
    user: player,
    body: {
      tournament: tournamentId,
      eventKey: 'individual-shooter',
      registrationType: 'Individual',
      slotNumber: 1,
      weaponCategory: 'Rifle',
      disciplineKey: '10m-air-rifle',
    },
  });
  assert.equal(valid.statusCode, 201);
  const persisted = await Registration.findById(valid.body.registration._id);
  assert.equal(persisted.weaponCategory, 'Rifle');
  assert.equal(persisted.disciplineKey, '10m-air-rifle');
});

// ---------------------------------------------------------------------------
// 5 — Duplicate prevention
// ---------------------------------------------------------------------------
test('duplicate team registration is prevented by the database', async () => {
  const owner = await makeUser('turf-owner', 'dup');
  const turf = await makeTurf(owner);
  const t = await createConfiguredTournament(owner, turf);
  const tournamentId = String(t.body.tournament._id);
  const { player, team } = await makePlayerWithTeam('dup', turf);

  const first = await submitTeamRegistration({ user: player, tournamentId, team, slotNumber: 1 });
  assert.equal(first.statusCode, 201);

  const second = await submitTeamRegistration({ user: player, tournamentId, team, slotNumber: 2 });
  assert.equal(second.statusCode, 409);
  assert.match(second.body.message, /already registered/i);
  assert.equal(await Registration.countDocuments({ tournament: tournamentId }), 1);
});

test('a player cannot register twice as an individual for the same tournament', async () => {
  const owner = await makeUser('turf-owner', 'dupind');
  const turf = await makeTurf(owner);
  const t = await createConfiguredTournament(owner, turf, {
    entryFee: 0,
    teamCapacity: 4,
    teamSize: 1,
  }, 'tennis', 'mens-singles');
  const tournamentId = String(t.body.tournament._id);
  const player = await makeUser('player', 'dupind');

  const first = await callController(createRegistration, {
    user: player, body: { tournament: tournamentId, eventKey: 'mens-singles', registrationType: 'Individual', slotNumber: 1 },
  });
  assert.equal(first.statusCode, 201);
  const second = await callController(createRegistration, {
    user: player, body: { tournament: tournamentId, eventKey: 'mens-singles', registrationType: 'Individual', slotNumber: 2 },
  });
  assert.equal(second.statusCode, 409);
});

// ---------------------------------------------------------------------------
// 6 — Slot capacity + concurrency
// ---------------------------------------------------------------------------
test('concurrent registrations cannot both claim the final slot', async () => {
  const owner = await makeUser('turf-owner', 'race');
  const turf = await makeTurf(owner);
  const t = await createConfiguredTournament(owner, turf, { name: 'Single Slot Cup', teamCapacity: 1 });
  const tournamentId = String(t.body.tournament._id);
  const first = await makePlayerWithTeam('race-1', turf);
  const second = await makePlayerWithTeam('race-2', turf);

  const results = await Promise.all([
    submitTeamRegistration({ user: first.player, tournamentId, team: first.team, slotNumber: 1 }),
    submitTeamRegistration({ user: second.player, tournamentId, team: second.team, slotNumber: 1 }),
  ]);

  const statuses = results.map(({ statusCode }) => statusCode).sort();
  assert.deepEqual(statuses, [201, 409]);
  assert.equal(await Registration.countDocuments({ tournament: tournamentId }), 1);
});

test('registrations cannot exceed the configured capacity across distinct slots', async () => {
  const owner = await makeUser('turf-owner', 'cap');
  const turf = await makeTurf(owner);
  const t = await createConfiguredTournament(owner, turf, { name: 'Tiny Cup', teamCapacity: 2 });
  const tournamentId = String(t.body.tournament._id);

  const results = [];
  for (let index = 1; index <= 3; index += 1) {
    const { player, team } = await makePlayerWithTeam(`cap-${index}`, turf);
    results.push(await submitTeamRegistration({ user: player, tournamentId, team, slotNumber: index }));
  }
  const created = results.filter(({ statusCode }) => statusCode === 201).length;
  const rejected = results.filter(({ statusCode }) => statusCode === 409 || statusCode === 400).length;
  assert.equal(created, 2, JSON.stringify(results.map(({ statusCode, body }) => [statusCode, body?.message])));
  assert.equal(rejected, 1);
  assert.equal(await Registration.countDocuments({ tournament: tournamentId }), 2);

  const availability = await callController(getTournamentAvailability, {
    params: { tournamentId },
    query: { eventKey: 'team' },
  });
  assert.equal(availability.body.availableCount, 0);
});

// ---------------------------------------------------------------------------
// 7 — Deadline enforcement
// ---------------------------------------------------------------------------
test('registrations submitted after the registration deadline are rejected', async () => {
  const owner = await makeUser('turf-owner', 'deadline');
  const turf = await makeTurf(owner);
  const t = await createConfiguredTournament(owner, turf);
  const tournamentId = String(t.body.tournament._id);
  const { player, team } = await makePlayerWithTeam('deadline', turf);

  // Simulate a deadline on the previous calendar day.
  const pastDeadline = new Date();
  pastDeadline.setUTCDate(pastDeadline.getUTCDate() - 1);
  await Tournament.updateOne(
    { _id: tournamentId },
    { $set: { registrationDeadline: pastDeadline } },
  );

  const created = await submitTeamRegistration({ user: player, tournamentId, team, slotNumber: 1 });
  assert.equal(created.statusCode, 409);
  assert.match(created.body.message, /deadline/i);
  assert.equal(await Registration.countDocuments({ tournament: tournamentId }), 0);
});

test('registrations are accepted through the deadline day and without an explicit deadline before event start', async () => {
  const owner = await makeUser('turf-owner', 'deadline-day');
  const turf = await makeTurf(owner);
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const t = await createConfiguredTournament(owner, turf, {
    registrationStart: futureDate(-1).toISOString(),
    registrationDeadline: today.toISOString(),
    startDate: futureDate(3).toISOString(),
  });
  const tournamentId = String(t.body.tournament._id);
  const { player, team } = await makePlayerWithTeam('deadline-day', turf);

  const availability = await callController(getTournamentAvailability, {
    params: { tournamentId },
    query: { eventKey: 'team' },
  });
  assert.equal(availability.body.registrationOpen, true);

  const created = await submitTeamRegistration({ user: player, tournamentId, team, slotNumber: 1 });
  assert.equal(created.statusCode, 201);

  const noDeadline = await callController(createTournament, {
    user: owner,
    body: tournamentInput(turf._id, {
      registrationStart: futureDate(-1).toISOString(),
      registrationDeadline: undefined,
      startDate: futureDate(14).toISOString(),
    }),
  });
  const fallbackAvailability = await callController(getTournamentAvailability, {
    params: { tournamentId: String(noDeadline.body.tournament._id) },
  });
  assert.equal(fallbackAvailability.body.registrationOpen, true);
});

test('registrations are rejected before the configured opening date', async () => {
  const owner = await makeUser('turf-owner', 'not-open');
  const turf = await makeTurf(owner);
  const t = await createConfiguredTournament(owner, turf, {
    registrationStart: futureDate(1).toISOString(),
    registrationDeadline: futureDate(7).toISOString(),
  });
  const tournamentId = String(t.body.tournament._id);
  const { player, team } = await makePlayerWithTeam('not-open', turf);

  const availability = await callController(getTournamentAvailability, {
    params: { tournamentId },
    query: { eventKey: 'team' },
  });
  assert.equal(availability.body.registrationOpen, false);
  assert.match(availability.body.closedReason, /not opened yet/i);

  const created = await submitTeamRegistration({ user: player, tournamentId, team, slotNumber: 1 });
  assert.equal(created.statusCode, 409);
  assert.match(created.body.message, /not opened yet/i);
});

// ---------------------------------------------------------------------------
// 8 — Tournament status validation
// ---------------------------------------------------------------------------
test('closed and cancelled tournaments cannot accept registrations', async () => {
  const owner = await makeUser('turf-owner', 'status');
  const turf = await makeTurf(owner);
  const t = await createConfiguredTournament(owner, turf);
  const tournamentId = String(t.body.tournament._id);
  const { player, team } = await makePlayerWithTeam('status', turf);

  for (const status of ['closed', 'cancelled', 'completed', 'draft']) {
    await Tournament.updateOne({ _id: tournamentId }, { $set: { status } });
    const created = await submitTeamRegistration({ user: player, tournamentId, team, slotNumber: 1 });
    assert.equal(created.statusCode, 409, `expected ${status} to reject registration`);
    assert.equal(await Registration.countDocuments({ tournament: tournamentId }), 0);
  }
});

// ---------------------------------------------------------------------------
// 1 + 13 — Interest persistence, policy and duplicate handling
// ---------------------------------------------------------------------------
test('all participant roles can save tournament responses and admins can review counts', async () => {
  const owner = await makeUser('turf-owner', 'interest');
  const turf = await makeTurf(owner);
  const t = await createConfiguredTournament(owner, turf);
  const tournamentId = String(t.body.tournament._id);
  const player = await makeUser('player', 'interest');
  const coach = await makeUser('coach', 'interest');
  const scorer = await makeUser('scorer', 'interest');

  const saved = await callController(saveTournamentInterest, {
    user: player, params: { tournamentId }, body: {},
  });
  assert.equal(saved.statusCode, 200);
  assert.deepEqual(saved.body.interestedTournamentIds, [tournamentId]);
  assert.equal(await TournamentInterest.countDocuments({ user: player._id, tournament: tournamentId }), 1);

  const duplicate = await callController(saveTournamentInterest, {
    user: player, params: { tournamentId }, body: { response: 'interested' },
  });
  assert.equal(duplicate.statusCode, 200);
  assert.equal(await TournamentInterest.countDocuments({ user: player._id, tournament: tournamentId }), 1);

  for (const [user, responseValue] of [
    [owner, 'not_interested'],
    [coach, 'interested'],
    [scorer, 'not_interested'],
  ]) {
    const result = await callController(saveTournamentInterest, {
      user, params: { tournamentId }, body: { response: responseValue },
    });
    assert.equal(result.statusCode, 200);
  }
  const updated = await callController(saveTournamentInterest, {
    user: player, params: { tournamentId }, body: { response: 'not_interested' },
  });
  assert.deepEqual(updated.body.interestedTournamentIds, []);

  // "New session" — each role's response is re-derived from MongoDB.
  const listed = await callController(getMyInterests, { user: player });
  assert.deepEqual(listed.body.interestedTournamentIds, []);
  assert.deepEqual(listed.body.responses, [{ tournamentId, response: 'not_interested' }]);
  assert.equal(await TournamentInterest.countDocuments({ tournament: tournamentId }), 4);

  const { player: registrant, team } = await makePlayerWithTeam('interest-registration', turf);
  const registration = await submitTeamRegistration({
    user: registrant,
    tournamentId,
    team,
    slotNumber: 1,
  });
  assert.equal(registration.statusCode, 201);

  const report = await callController(getTournamentResponses, { params: { tournamentId } });
  assert.equal(report.statusCode, 200);
  assert.equal(report.body.registrations.teams, 1);
  assert.equal(report.body.registrations.players, 0);
  assert.equal(report.body.interests.interested, 1);
  assert.equal(report.body.interests.notInterested, 3);
  assert.equal(report.body.interests.byRole['turf-owner'].notInterested, 1);
  assert.equal(report.body.interestResponses.length, 4);
  assert.equal(report.body.registrationDetails[0].participant.name, team.name);

  const adminList = await callController(getAdminTournaments, {});
  const adminTournament = adminList.body.tournaments.find((item) => item.id === tournamentId);
  assert.equal(adminTournament.registrationCounts.teams, 1);
  assert.equal(adminTournament.interestSummary.interested, 1);
  assert.equal(adminTournament.interestSummary.notInterested, 3);

  const removed = await callController(removeTournamentInterest, {
    user: player, params: { tournamentId },
  });
  assert.deepEqual(removed.body.interestedTournamentIds, []);
  assert.equal(await TournamentInterest.countDocuments({ user: player._id, tournament: tournamentId }), 0);
});

test('interests are refused for tournaments that are draft, cancelled or completed', async () => {
  const owner = await makeUser('turf-owner', 'ipolicy');
  const turf = await makeTurf(owner);
  const t = await callController(createTournament, { user: owner, body: tournamentInput(turf._id) });
  const tournamentId = String(t.body.tournament._id);
  const player = await makeUser('player', 'ipolicy');

  for (const status of ['draft', 'cancelled', 'completed']) {
    await Tournament.updateOne({ _id: tournamentId }, { $set: { status } });
    const result = await callController(saveTournamentInterest, { user: player, params: { tournamentId } });
    assert.equal(result.statusCode, 409, `expected ${status} to refuse interest`);
  }
  assert.equal(await TournamentInterest.countDocuments({}), 0);
});

// ---------------------------------------------------------------------------
// 12 — Failure handling releases slots
// ---------------------------------------------------------------------------
test('cancelling a registration releases its slot without changing payment to refunded', async () => {
  const owner = await makeUser('turf-owner', 'cancel');
  const turf = await makeTurf(owner);
  const t = await createConfiguredTournament(owner, turf, { teamCapacity: 1 });
  const tournamentId = String(t.body.tournament._id);
  const { player, team } = await makePlayerWithTeam('cancel', turf);

  const created = await submitTeamRegistration({ user: player, tournamentId, team, slotNumber: 1 });
  const registrationId = String(created.body.registration._id);

  let availability = await callController(getTournamentAvailability, {
    params: { tournamentId },
    query: { eventKey: 'team' },
  });
  assert.equal(availability.body.availableCount, 0);

  const cancelled = await callController(cancelRegistration, {
    user: player, params: { registrationId },
  });
  assert.equal(cancelled.statusCode, 200);
  assert.equal(cancelled.body.registration.status, 'cancelled');
  assert.equal(cancelled.body.registration.paymentStatus, 'pending');

  availability = await callController(getTournamentAvailability, {
    params: { tournamentId },
    query: { eventKey: 'team' },
  });
  assert.equal(availability.body.availableCount, 1);

  // The released slot can be claimed by another team.
  const { player: other, team: otherTeam } = await makePlayerWithTeam('cancel-2', turf);
  const taken = await submitTeamRegistration({ user: other, tournamentId, team: otherTeam, slotNumber: 1 });
  assert.equal(taken.statusCode, 201);
});

test('a player cannot confirm or cancel another player registration', async () => {
  const owner = await makeUser('turf-owner', 'guard');
  const turf = await makeTurf(owner);
  const t = await createConfiguredTournament(owner, turf);
  const tournamentId = String(t.body.tournament._id);
  const { player, team } = await makePlayerWithTeam('guard', turf);
  const created = await submitTeamRegistration({ user: player, tournamentId, team, slotNumber: 1 });
  const registrationId = String(created.body.registration._id);
  const outsider = await makeUser('player', 'guard-outsider');

  const cancelAttempt = await callController(cancelRegistration, {
    user: outsider, params: { registrationId },
  });
  assert.equal(cancelAttempt.statusCode, 404);
  assert.equal((await Registration.findById(registrationId)).status, 'pending_payment');
});

test('configured events snapshot their rules and mixed doubles require partner confirmation', async () => {
  const owner = await makeUser('turf-owner', 'event-snapshot');
  const turf = await makeTurf(owner);
  const tennisConfig = await SportConfiguration.create(defaultSportsCatalog.find(({ key }) => key === 'tennis'));
  const createdTournament = await callController(createTournament, {
    user: owner,
    body: tournamentInput(turf._id, {
      name: 'Tennis Event Cup',
      sport: tennisConfig.name,
      sportConfigKey: tennisConfig.key,
      selectedEventKeys: ['mens-singles', 'mixed-doubles'],
      eventOverrides: { 'mixed-doubles': { capacity: 2, entryFee: 0 } },
      registrationType: 'Individual',
      entryFee: 0,
      teamCapacity: 4,
    }),
  });
  assert.equal(createdTournament.statusCode, 201);
  const tournament = createdTournament.body.tournament;
  assert.equal(tournament.events.length, 2);
  assert.equal(tournament.events.find(({ key }) => key === 'mixed-doubles').capacity, 2);
  assert.equal(tournament.events.find(({ key }) => key === 'mixed-doubles').configurationSnapshot.configVersion, 1);

  tennisConfig.formats.find(({ key }) => key === 'mixed-doubles').name = 'Master Catalog Name Change';
  tennisConfig.configVersion += 1;
  await tennisConfig.save();
  const savedTournament = await Tournament.findById(tournament._id);
  assert.equal(savedTournament.events.find(({ key }) => key === 'mixed-doubles').name, 'Mixed Doubles');
  assert.equal(savedTournament.events.find(({ key }) => key === 'mixed-doubles').configurationSnapshot.configVersion, 1);

  const captain = await makeUser('player', 'mixed-captain');
  const partner = await makeUser('player', 'mixed-partner');
  captain.profile = { gender: 'male' };
  partner.profile = { gender: 'female' };
  await captain.save();
  await partner.save();
  const createdRegistration = await callController(createRegistration, {
    user: captain,
    body: {
      tournament: String(tournament._id),
      eventKey: 'mixed-doubles',
      slotNumber: 1,
      registrationType: 'Individual',
      partnerEmails: [partner.email],
    },
  });
  assert.equal(createdRegistration.statusCode, 201);
  assert.equal(createdRegistration.body.registration.status, 'pending');
  assert.equal(createdRegistration.body.registration.participantCount, 2);

  const prematureConfirmation = await callController(confirmRegistration, {
    user: captain,
    params: { registrationId: String(createdRegistration.body.registration._id) },
  });
  assert.equal(prematureConfirmation.statusCode, 409);

  const invitation = await callController(getRegistrations, { user: partner });
  assert.equal(invitation.body.registrations.length, 1);
  const accepted = await callController(confirmRegistrationPartner, {
    user: partner,
    params: { registrationId: String(createdRegistration.body.registration._id) },
    body: {},
  });
  assert.equal(accepted.statusCode, 200);
  assert.equal(accepted.body.registration.status, 'confirmed');

  const replacementCaptain = await makeUser('player', 'mixed-replacement-captain');
  const decliningPartner = await makeUser('player', 'mixed-declining-partner');
  replacementCaptain.profile = { gender: 'male' };
  decliningPartner.profile = { gender: 'female' };
  await replacementCaptain.save();
  await decliningPartner.save();
  const invited = await callController(createRegistration, {
    user: replacementCaptain,
    body: {
      tournament: String(tournament._id),
      eventKey: 'mixed-doubles',
      slotNumber: 2,
      registrationType: 'Individual',
      partnerEmails: [decliningPartner.email],
    },
  });
  const rejected = await callController(confirmRegistrationPartner, {
    user: decliningPartner,
    params: { registrationId: String(invited.body.registration._id) },
    body: { decision: 'reject' },
  });
  assert.equal(rejected.body.registration.status, 'cancelled');
  assert.equal(rejected.body.registration.partnerConfirmations[0].status, 'rejected');

  const mixedAvailability = await callController(getTournamentAvailability, {
    params: { tournamentId: String(tournament._id) },
    query: { eventKey: 'mixed-doubles' },
  });
  const singlesAvailability = await callController(getTournamentAvailability, {
    params: { tournamentId: String(tournament._id) },
    query: { eventKey: 'mens-singles' },
  });
  assert.equal(mixedAvailability.body.availableCount, 1);
  assert.equal(singlesAvailability.body.availableCount, 4);
});

test('football event maximumPlayers allows sixteen and rejects seventeen tournament participants', async () => {
  const owner = await makeUser('turf-owner', 'football-event-squad');
  const turf = await makeTurf(owner);
  const football = await SportConfiguration.create(defaultSportsCatalog.find(({ key }) => key === 'football'));
  const tournamentResult = await callController(createTournament, {
    user: owner,
    body: tournamentInput(turf._id, {
      name: 'Football Squad Limit Cup',
      sport: football.name,
      sportConfigKey: football.key,
      selectedEventKeys: ['team'],
      eventOverrides: { team: { maximumPlayers: 16 } },
      registrationType: 'Team',
      teamCapacity: 1,
    }),
  });
  assert.equal(tournamentResult.statusCode, 201);

  const users = await Promise.all(Array.from({ length: 17 }, (_, index) => (
    makeUser('player', `football-event-squad-${index}`)
  )));
  const team = await Team.create({
    name: 'Football Event Squad',
    normalizedName: 'football event squad',
    sport: 'Football',
    creator: owner._id,
  });
  const memberships = await TeamMembership.insertMany(users.map((user, index) => ({
    team: team._id,
    user: user._id,
    role: index === 0 ? 'captain' : 'member',
  })));
  const format = tournamentResult.body.tournament.events[0].configurationSnapshot.format;
  const formation = format.formations.find(({ name }) => name === '4-3-3');
  const startingPositions = formation.positions.flatMap(({ position, count }) => Array(count).fill(position));
  const participants = memberships.map((membership, index) => {
    if (index >= format.startingPlayers) {
      return { id: String(membership._id), status: 'reserve' };
    }
    const position = startingPositions[index];
    return {
      id: String(membership._id),
      status: 'starter',
      position,
      role: format.positionRoles.find((rule) => rule.position === position).roles[0],
    };
  });
  const submitLineup = (lineupParticipants) => callController(createRegistration, {
    user: users[0],
    body: {
      tournament: String(tournamentResult.body.tournament._id),
      eventKey: 'team',
      teamId: String(team._id),
      slotNumber: 1,
      registrationType: 'Team',
      teamLineup: { formation: formation.name, participants: lineupParticipants },
    },
  });

  const oversized = await submitLineup(participants);
  assert.equal(oversized.statusCode, 400);
  assert.match(oversized.body.message, /at most 16 team participants/i);
  assert.equal(await Registration.countDocuments({ tournament: tournamentResult.body.tournament._id }), 0);

  await TeamMembership.deleteOne({ _id: memberships[16]._id });
  const accepted = await submitLineup(participants.slice(0, 16));
  assert.equal(accepted.statusCode, 201);
  assert.equal(accepted.body.registration.teamLineup.participants.length, 16);
});

test('cricket tournament registration persists a validated starting XI and reserve snapshot', async () => {
  const owner = await makeUser('turf-owner', 'cricket-lineup');
  const turf = await makeTurf(owner);
  const cricket = await SportConfiguration.create(defaultSportsCatalog.find(({ key }) => key === 'cricket'));
  const tournamentResult = await callController(createTournament, {
    user: owner,
    body: tournamentInput(turf._id, {
      name: 'Cricket Lineup Cup',
      sport: cricket.name,
      sportConfigKey: cricket.key,
      selectedEventKeys: ['team'],
      registrationType: 'Team',
      teamCapacity: 1,
    }),
  });
  const tournament = tournamentResult.body.tournament;
  const users = await Promise.all(Array.from({ length: 11 }, (_, index) => makeUser('player', `cricket-xi-${index}`)));
  const team = await Team.create({
    name: 'Cricket XI',
    normalizedName: 'cricket xi',
    sport: 'Cricket',
    creator: users[0]._id,
    guestMembers: Array.from({ length: 4 }, (_, index) => ({
      name: `Reserve ${index + 1}`,
      mobile: `98765432${String(index + 11).padStart(2, '0')}`,
      age: 20 + index,
    })),
  });
  const memberships = await TeamMembership.insertMany(users.map((user, index) => ({
    team: team._id,
    user: user._id,
    role: index === 0 ? 'captain' : 'member',
  })));
  const format = tournament.events[0].configurationSnapshot.format;
  const participants = [
    ...memberships.map((membership, index) => ({
      id: String(membership._id),
      status: 'starter',
      role: format.roles[index % format.roles.length],
      position: format.positions[index % format.positions.length],
      specialization: format.specializations[index % format.specializations.length],
    })),
    ...team.guestMembers.map((member) => ({
      id: String(member._id),
      status: 'reserve',
    })),
  ];

  const result = await callController(createRegistration, {
    user: users[0],
    body: {
      tournament: String(tournament._id),
      eventKey: 'team',
      teamId: String(team._id),
      slotNumber: 1,
      registrationType: 'Team',
      teamLineup: { participants },
    },
  });
  assert.equal(result.statusCode, 201);
  const stored = await Registration.findById(result.body.registration._id).lean();
  assert.equal(stored.teamLineup.participants.filter(({ status }) => status === 'starter').length, 11);
  assert.equal(stored.teamLineup.participants.filter(({ status }) => status === 'reserve').length, 4);

  await Team.updateOne({ _id: team._id }, { $set: { guestMembers: [] } });
  const historical = await Registration.findById(stored._id).lean();
  assert.equal(historical.teamLineup.participants.length, 15);
});

test('swimming medley relay order persists and invalid stroke order is rejected', async () => {
  const owner = await makeUser('turf-owner', 'medley-lineup');
  const turf = await makeTurf(owner);
  turf.sport = 'Swimming';
  turf.sports = ['Swimming'];
  await turf.save();
  const swimming = await SportConfiguration.create(defaultSportsCatalog.find(({ key }) => key === 'swimming'));
  const tournamentResult = await callController(createTournament, {
    user: owner,
    body: tournamentInput(turf._id, {
      name: 'Medley Relay Cup',
      sport: swimming.name,
      sportConfigKey: swimming.key,
      selectedEventKeys: ['medley-relay'],
      registrationType: 'Team',
      teamCapacity: 1,
      entryFee: 100,
    }),
  });
  assert.equal(tournamentResult.statusCode, 201);
  const tournament = tournamentResult.body.tournament;
  const users = await Promise.all(Array.from({ length: 4 }, (_, index) => makeUser('player', `medley-swimmer-${index}`)));
  const team = await Team.create({
    name: 'Medley Four',
    normalizedName: 'medley four',
    sport: 'Swimming',
    creator: users[0]._id,
  });
  const memberships = await TeamMembership.insertMany(users.map((user, index) => ({
    team: team._id,
    user: user._id,
    role: index === 0 ? 'captain' : 'member',
  })));
  const participants = memberships.map((membership, index) => ({
    id: String(membership._id),
    status: 'starter',
    specialization: ['Backstroke', 'Breaststroke', 'Butterfly', 'Freestyle'][index],
    relayOrder: index + 1,
  }));
  const invalid = await callController(createRegistration, {
    user: users[0],
    body: {
      tournament: String(tournament._id),
      eventKey: 'medley-relay',
      teamId: String(team._id),
      slotNumber: 1,
      registrationType: 'Team',
      teamLineup: { participants: participants.map((participant) => ({ ...participant, relayOrder: 1 })) },
    },
  });
  assert.equal(invalid.statusCode, 400);
  assert.match(invalid.body.message, /relay order/i);

  const accepted = await callController(createRegistration, {
    user: users[0],
    body: {
      tournament: String(tournament._id),
      eventKey: 'medley-relay',
      teamId: String(team._id),
      slotNumber: 1,
      registrationType: 'Team',
      teamLineup: { participants },
    },
  });
  assert.equal(accepted.statusCode, 201);
  const saved = await Registration.findById(accepted.body.registration._id).lean();
  assert.deepEqual(
    saved.teamLineup.participants
      .sort((first, second) => first.relayOrder - second.relayOrder)
      .map(({ specialization }) => specialization),
    ['Backstroke', 'Breaststroke', 'Butterfly', 'Freestyle']
  );
});
