import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import Registration from '../src/models/Registration.js';
import SportConfiguration from '../src/models/SportConfiguration.js';
import Tournament from '../src/models/Tournament.js';
import { migrateShootingConfigurations } from '../src/utils/shootingConfigurationMigration.js';
import {
  parseMigrationFlags,
  validateCliConfirmedExecutionDisabled,
} from '../src/utils/shootingMigrationCli.js';

const setCollectionMocks = ({
  configurations = [],
  tournaments = [],
  registrations = [],
  registrationUpdateHandler,
}) => {
  const originals = {
    sportFind: SportConfiguration.collection.find,
    sportUpdate: SportConfiguration.collection.updateOne,
    tournamentFind: Tournament.collection.find,
    registrationFind: Registration.collection.find,
    registrationUpdate: Registration.collection.updateOne,
  };
  const sportUpdates = [];
  const registrationUpdates = [];

  SportConfiguration.collection.find = (query = {}) => ({
    toArray: async () => configurations.filter((configuration) => {
      if (Object.prototype.hasOwnProperty.call(query, 'key')) {
        return configuration.key === query.key;
      }
      if (Object.prototype.hasOwnProperty.call(query, 'name')) {
        return configuration.name === query.name;
      }
      return true;
    }),
  });
  SportConfiguration.collection.updateOne = async (filter, update) => {
    sportUpdates.push({ filter, update });
    return { matchedCount: 1 };
  };
  Tournament.collection.find = () => ({ toArray: async () => tournaments });
  Registration.collection.find = (query = {}) => ({
    toArray: async () => {
      const allowed = query.tournament?.$in?.map(String);
      return allowed
        ? registrations.filter(({ tournament }) => allowed.includes(String(tournament)))
        : registrations;
    },
  });
  Registration.collection.updateOne = async (filter, update) => {
    registrationUpdates.push({ filter, update });
    if (registrationUpdateHandler) {
      return registrationUpdateHandler(filter, update);
    }
    return { modifiedCount: 1 };
  };

  return {
    sportUpdates,
    registrationUpdates,
    restore() {
      SportConfiguration.collection.find = originals.sportFind;
      SportConfiguration.collection.updateOne = originals.sportUpdate;
      Tournament.collection.find = originals.tournamentFind;
      Registration.collection.find = originals.registrationFind;
      Registration.collection.updateOne = originals.registrationUpdate;
    },
  };
};

test('shooting migration runner uses the isolated database bootstrap', async () => {
  const runner = await readFile(new URL('../src/scripts/migrateShootingConfigurations.js', import.meta.url), 'utf8');
  const databaseConfig = await readFile(new URL('../src/config/db.js', import.meta.url), 'utf8');
  assert.match(runner, /connectMigrationDB/);
  assert.match(runner, /validateCliConfirmedExecutionDisabled/);
  assert.match(runner, /mode === 'execute'/);
  assert.doesNotMatch(runner, /import connectDB/);
  assert.doesNotMatch(runner, /connectDB\s*\(/);
  assert.match(databaseConfig, /connectMigrationDB[\s\S]*runRegistrationEventIndexMigration:\s*false/);
});

test('migration CLI defaults to dry-run and rejects contradictory or invalid flags', () => {
  assert.equal(parseMigrationFlags([]), 'dry-run');
  assert.equal(parseMigrationFlags(['--dry-run']), 'dry-run');
  assert.equal(parseMigrationFlags(['--confirm']), 'execute');
  assert.throws(() => parseMigrationFlags(['--dry-run', '--confirm']), /Contradictory/);
  assert.throws(() => parseMigrationFlags(['--apply']), /Invalid migration flags/);
  assert.throws(() => parseMigrationFlags(['--dry-run', '--dry-run']), /duplicate/);
});

test('CLI confirmed execution is disabled before database connection for every target', () => {
  for (const target of [
    'mongodb://db.example.test:27017',
    'mongodb://127.0.0.1:27017',
    'mongodb://localhost:27017/Clift',
    'mongodb://127.0.0.1:27017/ShootingConfigurationMigrationTest',
  ]) {
    let connectionAttempts = 0;
    const guardedConnect = () => {
      validateCliConfirmedExecutionDisabled();
      connectionAttempts += 1;
    };
    void target;
    assert.throws(guardedConnect, /CLI --confirm is disabled/);
    assert.equal(connectionAttempts, 0);
  }
});

test('dry-run produces preview decisions and performs zero configuration or registration writes', async () => {
  const configurationId = new mongoose.Types.ObjectId();
  const tournamentId = new mongoose.Types.ObjectId();
  const registrationId = new mongoose.Types.ObjectId();
  const mocks = setCollectionMocks({
    configurations: [{
      _id: configurationId,
      key: 'rifle-pistol-shooting',
      name: 'Rifle / Pistol Shooting',
      formats: [{
        key: 'individual-shooter',
        specializations: ['10m Air Rifle'],
        weaponCategories: [],
        disciplines: [],
      }],
    }],
    tournaments: [{
      _id: tournamentId,
      sport: 'Rifle / Pistol Shooting',
      sportConfigKey: 'rifle-pistol-shooting',
    }],
    registrations: [{
      _id: registrationId,
      tournament: tournamentId,
      specialization: '10m Air Rifle',
    }],
  });
  try {
    const preview = await migrateShootingConfigurations({ dryRun: true });
    assert.equal(preview.dryRun, true);
    assert.ok(preview.wouldChangeConfigurations >= 1);
    assert.ok(preview.wouldChangeRegistrations >= 1);
    assert.equal(mocks.sportUpdates.length, 0);
    assert.equal(mocks.registrationUpdates.length, 0);
  } finally {
    mocks.restore();
  }
});

test('dry-run instrumented write APIs remain untouched', async () => {
  const mocks = setCollectionMocks({});
  const collections = [SportConfiguration.collection, Tournament.collection, Registration.collection];
  const originals = collections.map((collection) => ({
    collection,
    insertOne: collection.insertOne,
    insertMany: collection.insertMany,
    updateOne: collection.updateOne,
    updateMany: collection.updateMany,
    replaceOne: collection.replaceOne,
    deleteOne: collection.deleteOne,
    deleteMany: collection.deleteMany,
    bulkWrite: collection.bulkWrite,
  }));
  const writeCalls = [];
  const instrument = (record) => {
    for (const name of ['insertOne', 'insertMany', 'updateOne', 'updateMany', 'replaceOne', 'deleteOne', 'deleteMany', 'bulkWrite']) {
      record.collection[name] = async (...args) => {
        writeCalls.push({ collection: record.collection.collectionName, method: name, args });
        throw new Error(`Dry-run attempted ${name}`);
      };
    }
  };
  originals.forEach(instrument);
  try {
    await migrateShootingConfigurations({ dryRun: true });
    assert.equal(writeCalls.length, 0);
  } finally {
    for (const record of originals) {
      record.collection.insertOne = record.insertOne;
      record.collection.insertMany = record.insertMany;
      record.collection.updateOne = record.updateOne;
      record.collection.updateMany = record.updateMany;
      record.collection.replaceOne = record.replaceOne;
      record.collection.deleteOne = record.deleteOne;
      record.collection.deleteMany = record.deleteMany;
      record.collection.bulkWrite = record.bulkWrite;
    }
    mocks.restore();
  }
});

test('shooting name plus non-shooting key is reviewed and registration is untouched', async () => {
  const tournamentId = new mongoose.Types.ObjectId();
  const registrationId = new mongoose.Types.ObjectId();
  const mocks = setCollectionMocks({
    tournaments: [{ _id: tournamentId, sport: 'Rifle / Pistol Shooting', sportConfigKey: 'football' }],
    registrations: [{ _id: registrationId, tournament: tournamentId, specialization: '10m Air Rifle' }],
  });
  try {
    const result = await migrateShootingConfigurations();
    assert.equal(mocks.registrationUpdates.length, 0);
    assert.equal(result.registrationsMatched, 0);
    assert.ok(result.review.some(({ documentId, reason }) =>
      documentId === String(tournamentId) && /conflicts/.test(reason)));
  } finally {
    mocks.restore();
  }
});

test('non-shooting name plus shooting key is reviewed and registration is untouched', async () => {
  const tournamentId = new mongoose.Types.ObjectId();
  const mocks = setCollectionMocks({
    tournaments: [{ _id: tournamentId, sport: 'Cricket', sportConfigKey: 'rifle-pistol-shooting' }],
  });
  try {
    const result = await migrateShootingConfigurations();
    assert.equal(result.registrationsMatched, 0);
    assert.ok(result.review.some(({ documentId, reason }) =>
      documentId === String(tournamentId) && /conflicts/.test(reason)));
  } finally {
    mocks.restore();
  }
});

test('missing sport key with exact shooting name maps only matching legacy registration', async () => {
  const tournamentId = new mongoose.Types.ObjectId();
  const matchingId = new mongoose.Types.ObjectId();
  const unrelatedId = new mongoose.Types.ObjectId();
  const mocks = setCollectionMocks({
    configurations: [{
      _id: new mongoose.Types.ObjectId(),
      key: 'rifle-pistol-shooting',
      name: 'Rifle / Pistol Shooting',
      formats: [],
    }],
    tournaments: [{ _id: tournamentId, sport: 'Rifle / Pistol Shooting' }],
    registrations: [
      { _id: matchingId, tournament: tournamentId, specialization: '10m Air Rifle' },
      { _id: unrelatedId, tournament: new mongoose.Types.ObjectId(), specialization: '10m Air Rifle' },
    ],
  });
  try {
    const result = await migrateShootingConfigurations();
    assert.equal(mocks.registrationUpdates.length, 1);
    assert.equal(String(mocks.registrationUpdates[0].filter._id), String(matchingId));
    assert.ok(result.registrationsMatched >= 1);
  } finally {
    mocks.restore();
  }
});

test('discipline key and category conflict with canonical discipline name blocks the format', async () => {
  const configurationId = new mongoose.Types.ObjectId();
  const mocks = setCollectionMocks({
    configurations: [{
      _id: configurationId,
      key: 'rifle-pistol-shooting',
      name: 'Rifle / Pistol Shooting',
      formats: [{
        key: 'individual-shooter',
        specializations: ['10m Air Rifle'],
        weaponCategories: ['Rifle', 'Pistol'],
        disciplines: [{ key: '10m-air-rifle', name: 'Legacy Rifle Name', weaponCategory: 'Rifle' }],
      }],
    }],
  });
  try {
    const result = await migrateShootingConfigurations();
    assert.equal(mocks.sportUpdates.length, 0);
    assert.ok(result.review.some(({ documentId, reason }) =>
      documentId === String(configurationId) && /conflicting name/.test(reason)));
  } finally {
    mocks.restore();
  }
});

test('canonical shooting key with conflicting sport name is preserved and reported', async () => {
  const configurationId = new mongoose.Types.ObjectId();
  const mocks = setCollectionMocks({
    configurations: [{
      _id: configurationId,
      key: 'rifle-pistol-shooting',
      name: 'Cricket',
      formats: [{
        key: 'individual-shooter',
        specializations: ['10m Air Rifle'],
        weaponCategories: [],
        disciplines: [],
      }],
    }],
  });
  try {
    const result = await migrateShootingConfigurations();
    assert.equal(mocks.sportUpdates.length, 0);
    assert.ok(result.review.some(({ documentId, reason }) =>
      documentId === String(configurationId) && /conflicts with the stored sport name/i.test(reason)));
  } finally {
    mocks.restore();
  }
});

test('malformed and invalid tournament sport keys are skipped without legacy fallback', async () => {
  const emptyId = new mongoose.Types.ObjectId();
  const whitespaceId = new mongoose.Types.ObjectId();
  const invalidId = new mongoose.Types.ObjectId();
  const canonicalConfiguration = {
    _id: new mongoose.Types.ObjectId(),
    key: 'rifle-pistol-shooting',
    name: 'Rifle / Pistol Shooting',
    formats: [],
  };
  const mocks = setCollectionMocks({
    configurations: [canonicalConfiguration],
    tournaments: [
      { _id: emptyId, sport: 'Rifle / Pistol Shooting', sportConfigKey: '' },
      { _id: whitespaceId, sport: 'Rifle / Pistol Shooting', sportConfigKey: '   ' },
      { _id: invalidId, sport: 'Rifle / Pistol Shooting', sportConfigKey: 'not-a-sport' },
    ],
  });
  try {
    const result = await migrateShootingConfigurations();
    assert.equal(result.registrationsMatched, 0);
    assert.equal(mocks.registrationUpdates.length, 0);
    assert.ok(result.review.some(({ documentId, reason }) =>
      documentId === String(emptyId) && /Malformed sportConfigKey/i.test(reason)));
    assert.ok(result.review.some(({ documentId, reason }) =>
      documentId === String(whitespaceId) && /Malformed sportConfigKey/i.test(reason)));
    assert.ok(result.review.some(({ documentId, reason }) =>
      documentId === String(invalidId) && /conflicts/i.test(reason)));
  } finally {
    mocks.restore();
  }
});

test('null tournament sport key uses exact canonical legacy name fallback', async () => {
  const tournamentId = new mongoose.Types.ObjectId();
  const registrationId = new mongoose.Types.ObjectId();
  const mocks = setCollectionMocks({
    configurations: [{
      _id: new mongoose.Types.ObjectId(),
      key: 'rifle-pistol-shooting',
      name: 'Rifle / Pistol Shooting',
      formats: [],
    }],
    tournaments: [{ _id: tournamentId, sport: 'Rifle / Pistol Shooting', sportConfigKey: null }],
    registrations: [{ _id: registrationId, tournament: tournamentId, specialization: '10m Air Rifle' }],
  });
  try {
    const result = await migrateShootingConfigurations();
    assert.equal(mocks.registrationUpdates.length, 1);
    assert.ok(result.registrationsMatched >= 1);
  } finally {
    mocks.restore();
  }
});

test('duplicate legacy shooting names are ambiguous and block fallback', async () => {
  const tournamentId = new mongoose.Types.ObjectId();
  const mocks = setCollectionMocks({
    configurations: [
      { _id: new mongoose.Types.ObjectId(), key: 'rifle-pistol-shooting', name: 'Rifle / Pistol Shooting', formats: [] },
      { _id: new mongoose.Types.ObjectId(), key: 'rifle-pistol-shooting', name: 'Rifle / Pistol Shooting', formats: [] },
    ],
    tournaments: [{ _id: tournamentId, sport: 'Rifle / Pistol Shooting' }],
  });
  try {
    const result = await migrateShootingConfigurations();
    assert.equal(result.registrationsMatched, 0);
    assert.ok(result.review.some(({ documentId, reason }) =>
      documentId === String(tournamentId) && /ambiguous/i.test(reason)));
  } finally {
    mocks.restore();
  }
});

test('zero legacy-name matches block fallback', async () => {
  const tournamentId = new mongoose.Types.ObjectId();
  const mocks = setCollectionMocks({
    configurations: [],
    tournaments: [{ _id: tournamentId, sport: 'Rifle / Pistol Shooting' }],
  });
  try {
    const result = await migrateShootingConfigurations();
    assert.equal(result.registrationsMatched, 0);
    assert.ok(result.review.some(({ documentId, reason }) =>
      documentId === String(tournamentId) && /zero canonical/i.test(reason)));
  } finally {
    mocks.restore();
  }
});

test('conflicting legacy-name matches block fallback', async () => {
  const zeroId = new mongoose.Types.ObjectId();
  const conflictId = new mongoose.Types.ObjectId();
  const mocks = setCollectionMocks({
    configurations: [{
      _id: new mongoose.Types.ObjectId(),
      key: 'rifle-pistol-shooting',
      name: 'Rifle / Pistol Shooting',
      formats: [],
    }],
    tournaments: [
      { _id: zeroId, sport: 'Rifle / Pistol Shooting', sportConfigKey: undefined },
      { _id: conflictId, sport: 'Rifle / Pistol Shooting', sportConfigKey: undefined },
    ],
  });
  // Replace the name collection result with a conflicting key for this combined scenario.
  const originalFind = SportConfiguration.collection.find;
  SportConfiguration.collection.find = (query = {}) => ({
    toArray: async () => query.name
      ? [{ _id: new mongoose.Types.ObjectId(), key: 'football', name: 'Rifle / Pistol Shooting', formats: [] }]
      : [],
  });
  try {
    const result = await migrateShootingConfigurations();
    assert.equal(result.registrationsMatched, 0);
    assert.ok(result.review.some(({ documentId, reason }) =>
      documentId === String(conflictId) && /did not resolve/i.test(reason)));
  } finally {
    SportConfiguration.collection.find = originalFind;
    mocks.restore();
  }
});

test('registration reassignment between selection and update prevents stale migration write', async () => {
  const memoryServer = await MongoMemoryServer.create();
  await mongoose.connect(memoryServer.getUri(), {
    dbName: 'shooting-race-test',
    autoIndex: false,
  });

  const tournamentA = new mongoose.Types.ObjectId();
  const tournamentB = new mongoose.Types.ObjectId();
  const registrationId = new mongoose.Types.ObjectId();
  const sportConfigurationId = new mongoose.Types.ObjectId();
  const originalRegistrationUpdateOne = Registration.collection.updateOne.bind(Registration.collection);

  try {
    await SportConfiguration.collection.insertOne({
      _id: sportConfigurationId,
      key: 'rifle-pistol-shooting',
      name: 'Rifle / Pistol Shooting',
      formats: [],
      configVersion: 1,
    });
    await Tournament.collection.insertMany([
      {
        _id: tournamentA,
        name: 'Tournament A',
        sport: 'Rifle / Pistol Shooting',
        sportConfigKey: 'rifle-pistol-shooting',
      },
      {
        _id: tournamentB,
        name: 'Tournament B',
        sport: 'Rifle / Pistol Shooting',
        sportConfigKey: 'rifle-pistol-shooting',
      },
    ]);
    await Registration.collection.insertOne({
      _id: registrationId,
      tournament: tournamentA,
      specialization: '10m Air Rifle',
      eventKey: 'individual-shooter',
      status: 'confirmed',
      slotNumber: 7,
    });

    const nativeUpdateOne = Registration.collection.updateOne.bind(Registration.collection);
    let reassignmentCompleted = false;
    Registration.collection.updateOne = async (filter, update) => {
      if (!reassignmentCompleted) {
        reassignmentCompleted = true;
        await nativeUpdateOne(
          { _id: registrationId },
          { $set: { tournament: tournamentB } },
        );
      }
      return nativeUpdateOne(filter, update);
    };

    const result = await migrateShootingConfigurations();

    assert.equal(reassignmentCompleted, true);
    assert.equal(result.registrationsMatched, 1);
    assert.equal(result.registrationsModified, 0);
    assert.ok(result.review.some(({ documentId, reason }) =>
      documentId === String(registrationId) && /changed during migration/i.test(reason)));

    const persisted = await Registration.collection.findOne({ _id: registrationId });
    assert.equal(String(persisted.tournament), String(tournamentB));
    assert.equal(persisted.specialization, '10m Air Rifle');
    assert.equal(persisted.eventKey, 'individual-shooter');
    assert.equal(persisted.status, 'confirmed');
    assert.equal(persisted.slotNumber, 7);
    assert.equal(persisted.weaponCategory, undefined);
    assert.equal(persisted.disciplineKey, undefined);
    assert.equal(await Registration.collection.countDocuments({
      _id: registrationId,
      tournament: tournamentA,
    }), 0);
  } finally {
    Registration.collection.updateOne = originalRegistrationUpdateOne;
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
    await memoryServer.stop();
  }
});

test('valid canonical mapping is idempotent and unrelated registration is not modified', async () => {
  const tournamentId = new mongoose.Types.ObjectId();
  const registrationId = new mongoose.Types.ObjectId();
  const configurationId = new mongoose.Types.ObjectId();
  const mocks = setCollectionMocks({
    configurations: [{
      _id: configurationId,
      key: 'rifle-pistol-shooting',
      configVersion: 1,
      formats: [{
        key: 'individual-shooter',
        specializations: ['10m Air Rifle'],
        weaponCategories: ['Rifle', 'Pistol'],
        disciplines: [
          { key: '10m-air-rifle', name: '10m Air Rifle', weaponCategory: 'Rifle' },
          { key: '50m-rifle-3-positions', name: '50m Rifle 3 Positions', weaponCategory: 'Rifle' },
          { key: '10m-air-pistol', name: '10m Air Pistol', weaponCategory: 'Pistol' },
          { key: '25m-pistol', name: '25m Pistol', weaponCategory: 'Pistol' },
          { key: '25m-rapid-fire-pistol', name: '25m Rapid Fire Pistol', weaponCategory: 'Pistol' },
        ],
      }],
    }],
    tournaments: [{ _id: tournamentId, sport: 'Rifle / Pistol Shooting', sportConfigKey: 'rifle-pistol-shooting' }],
    registrations: [{
      _id: registrationId,
      tournament: tournamentId,
      specialization: '10m Air Rifle',
      weaponCategory: 'Rifle',
      disciplineKey: '10m-air-rifle',
    }],
  });
  try {
    const first = await migrateShootingConfigurations();
    const second = await migrateShootingConfigurations();
    assert.equal(mocks.sportUpdates.length, 0);
    assert.equal(mocks.registrationUpdates.length, 0);
    assert.equal(first.modified, 0);
    assert.equal(second.modified, 0);
  } finally {
    mocks.restore();
  }
});

test('confirmed execution against MongoMemoryServer applies once and is idempotent', async () => {
  const memoryServer = await MongoMemoryServer.create();
  await mongoose.connect(memoryServer.getUri(), {
    dbName: 'shooting-confirmed-test',
    autoIndex: false,
  });

  const tournamentId = new mongoose.Types.ObjectId();
  const registrationId = new mongoose.Types.ObjectId();
  try {
    await SportConfiguration.collection.insertOne({
      _id: new mongoose.Types.ObjectId(),
      key: 'rifle-pistol-shooting',
      name: 'Rifle / Pistol Shooting',
      formats: [{
        key: 'individual-shooter',
        specializations: ['10m Air Rifle'],
        weaponCategories: [],
        disciplines: [],
      }],
      configVersion: 1,
    });
    await Tournament.collection.insertOne({
      _id: tournamentId,
      sport: 'Rifle / Pistol Shooting',
      sportConfigKey: 'rifle-pistol-shooting',
    });
    await Registration.collection.insertOne({
      _id: registrationId,
      tournament: tournamentId,
      specialization: '10m Air Rifle',
    });

    const first = await migrateShootingConfigurations({ dryRun: false });
    assert.equal(first.modified, 1);
    assert.equal(first.registrationsModified, 1);

    const persistedRegistration = await Registration.collection.findOne({ _id: registrationId });
    assert.equal(persistedRegistration.specialization, '10m Air Rifle');
    assert.equal(persistedRegistration.weaponCategory, 'Rifle');
    assert.equal(persistedRegistration.disciplineKey, '10m-air-rifle');

    const second = await migrateShootingConfigurations({ dryRun: false });
    assert.equal(second.modified, 0);
    assert.equal(second.registrationsModified, 0);

    const afterRepeat = await Registration.collection.findOne({ _id: registrationId });
    assert.equal(afterRepeat.weaponCategory, 'Rifle');
    assert.equal(afterRepeat.disciplineKey, '10m-air-rifle');
    assert.equal(afterRepeat.specialization, '10m Air Rifle');
  } finally {
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
    await memoryServer.stop();
  }
});
