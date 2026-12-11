import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { after, before, beforeEach, test } from 'node:test';
import { migrateRegistrationEventIndexes } from '../src/config/db.js';

process.env.MONGOMS_START_TIMEOUT ||= '30000';
const { MongoMemoryServer } = await import('mongodb-memory-server');
let memoryServer;

before(async () => {
  memoryServer = await MongoMemoryServer.create();
  await mongoose.connect(memoryServer.getUri(), {
    dbName: 'registration-index-migration-tests',
    autoIndex: false,
  });
});

beforeEach(async () => {
  await mongoose.connection.dropDatabase();
});

after(async () => {
  await mongoose.disconnect();
  await memoryServer?.stop();
});

test('migration backfills legacy registrations, replaces only known indexes and is idempotent', async () => {
  const collection = mongoose.connection.collection('registrations');
  const tournament = new mongoose.Types.ObjectId();
  const team = new mongoose.Types.ObjectId();
  await collection.insertOne({
    tournament,
    team,
    slotNumber: 1,
    status: 'confirmed',
  });
  await collection.createIndex({ tournament: 1, team: 1 }, { unique: true, name: 'tournament_1_team_1' });
  await collection.createIndex({ tournament: 1, slotNumber: 1 }, { unique: true, name: 'tournament_1_slotNumber_1' });
  await collection.createIndex({ createdAt: -1 }, { name: 'unrelated_createdAt_1' });

  await migrateRegistrationEventIndexes(collection);
  await migrateRegistrationEventIndexes(collection);

  const migrated = await collection.findOne({ tournament, team });
  const indexNames = (await collection.listIndexes().toArray()).map(({ name }) => name);
  assert.equal(migrated.eventKey, 'default');
  assert.equal(await collection.countDocuments({}), 1);
  assert.ok(indexNames.includes('tournament_1_eventKey_1_team_1'));
  assert.ok(indexNames.includes('tournament_1_eventKey_1_player_1'));
  assert.ok(indexNames.includes('tournament_1_eventKey_1_slotNumber_1'));
  assert.ok(indexNames.includes('unrelated_createdAt_1'));
  assert.ok(!indexNames.includes('tournament_1_team_1'));
  assert.ok(!indexNames.includes('tournament_1_slotNumber_1'));
});

test('migration reports event-scoped active duplicates without deleting records', async () => {
  const collection = mongoose.connection.collection('registrations');
  const tournament = new mongoose.Types.ObjectId();
  const team = new mongoose.Types.ObjectId();
  await collection.insertMany([
    { tournament, team, eventKey: 'team-a', slotNumber: 1, status: 'confirmed' },
    { tournament, team, eventKey: 'team-a', slotNumber: 2, status: 'pending' },
  ]);

  await assert.rejects(
    migrateRegistrationEventIndexes(collection),
    /active duplicates.*team:/i
  );
  assert.equal(await collection.countDocuments({}), 2);
  const names = (await collection.listIndexes().toArray()).map(({ name }) => name);
  assert.ok(!names.includes('tournament_1_eventKey_1_team_1'));
});
