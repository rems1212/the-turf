import dns from 'node:dns';
import mongoose from 'mongoose';
import { isDeepStrictEqual } from 'node:util';
import { MongoMemoryServer } from 'mongodb-memory-server';
import Registration from '../models/Registration.js';

let memoryServer;

const legacyRegistrationIndexes = new Map([
  ['tournament_1_team_1', { tournament: 1, team: 1 }],
  ['tournament_1_player_1', { tournament: 1, player: 1 }],
  ['tournament_1_slotNumber_1', { tournament: 1, slotNumber: 1 }],
]);
const registrationEventIndexes = [
  {
    name: 'tournament_1_eventKey_1_team_1',
    key: { tournament: 1, eventKey: 1, team: 1 },
    partialFilterExpression: { status: { $in: ['pending_payment', 'pending', 'confirmed', 'approved'] }, team: { $exists: true } },
  },
  {
    name: 'tournament_1_eventKey_1_player_1',
    key: { tournament: 1, eventKey: 1, player: 1 },
    partialFilterExpression: { status: { $in: ['pending_payment', 'pending', 'confirmed', 'approved'] }, player: { $exists: true } },
  },
  {
    name: 'tournament_1_eventKey_1_slotNumber_1',
    key: { tournament: 1, eventKey: 1, slotNumber: 1 },
    partialFilterExpression: { status: { $in: ['pending_payment', 'pending', 'confirmed', 'approved'] }, slotNumber: { $exists: true } },
  },
];

const sameIndexKey = (actual, expected) => (
  Object.keys(actual || {}).length === Object.keys(expected).length
  && Object.entries(expected).every(([field, direction]) => actual[field] === direction)
);

const findDuplicateRegistrationKeys = async (collection) => {
  const activeStatuses = ['pending_payment', 'pending', 'confirmed', 'approved'];
  const duplicateGroups = [];
  for (const field of ['team', 'player', 'slotNumber']) {
    const duplicates = await collection.aggregate([
      { $match: { status: { $in: activeStatuses }, [field]: { $exists: true } } },
      { $group: { _id: { tournament: '$tournament', eventKey: '$eventKey', value: `$${field}` }, count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
      { $limit: 5 },
    ]).toArray();
    if (duplicates.length) duplicateGroups.push({ field, duplicates });
  }
  return duplicateGroups;
};

export const migrateRegistrationEventIndexes = async (collection = Registration.collection) => {
  let indexes = [];
  try {
    indexes = await collection.listIndexes().toArray();
  } catch (error) {
    if (error.code !== 26) throw error;
  }

  const legacyIndexes = indexes.filter((index) => legacyRegistrationIndexes.has(index.name));
  for (const index of legacyIndexes) {
    if (!index.unique || !sameIndexKey(index.key, legacyRegistrationIndexes.get(index.name))) {
      throw new Error(`Refusing to alter unexpected legacy registration index "${index.name}".`);
    }
  }
  const hasLegacyIndex = legacyIndexes.length > 0;
  for (const expected of registrationEventIndexes) {
    const existing = indexes.find((index) => index.name === expected.name);
    if (existing && (!existing.unique
      || !sameIndexKey(existing.key, expected.key)
      || !isDeepStrictEqual(existing.partialFilterExpression, expected.partialFilterExpression))) {
      throw new Error(`Refusing to alter unexpected event registration index "${expected.name}".`);
    }
  }
  const hasCurrentIndexes = registrationEventIndexes.every(({ name }) => indexes.some((index) => index.name === name));
  if (!hasLegacyIndex && hasCurrentIndexes) return;

  await collection.updateMany(
    { $or: [{ eventKey: { $exists: false } }, { eventKey: null }, { eventKey: '' }] },
    { $set: { eventKey: 'default' } }
  );
  const duplicates = await findDuplicateRegistrationKeys(collection);
  if (duplicates.length) {
    const details = duplicates.map(({ field, duplicates: groups }) => (
      `${field}: ${groups.map(({ _id, count }) => `${_id.tournament}/${_id.eventKey}/${_id.value} (${count})`).join(', ')}`
    )).join('; ');
    throw new Error(`Registration index migration stopped because active duplicates must be reviewed: ${details}`);
  }

  for (const index of registrationEventIndexes) {
    if (indexes.some((current) => current.name === index.name)) continue;
    await collection.createIndex(index.key, {
      unique: true,
      name: index.name,
      partialFilterExpression: index.partialFilterExpression,
    });
  }

  for (const index of legacyIndexes) {
    await collection.dropIndex(index.name);
  }
};

const useMemoryDatabase = async () => {
  if (process.env.MONGODB_MEMORY_FALLBACK !== 'true' || process.env.NODE_ENV === 'production') {
    throw new Error('In-memory MongoDB is disabled. Configure MongoDB Atlas for this environment.');
  }

  memoryServer ||= await MongoMemoryServer.create();
  await mongoose.connect(memoryServer.getUri(), { autoIndex: true });
  console.warn('Using temporary in-memory MongoDB; changes will be lost when the process stops.');
};

const connectDB = async ({ runRegistrationEventIndexMigration = true } = {}) => {
  const dnsServers = process.env.MONGODB_DNS_SERVERS
    ?.split(',')
    .map((server) => server.trim())
    .filter(Boolean);
  if (dnsServers?.length) dns.setServers(dnsServers);

  const mongoUri = process.env.MONGODB_URI?.trim();
  if (!mongoUri) {
    if (process.env.MONGODB_MEMORY_FALLBACK === 'true') {
      await useMemoryDatabase();
      return;
    }
    throw new Error('MONGODB_URI is required. Configure backend/.env or explicitly enable the local-only memory fallback.');
  }

  try {
    await mongoose.connect(mongoUri, {
      autoIndex: false,
      dbName: process.env.MONGODB_DB_NAME || undefined,
      serverSelectionTimeoutMS: 10000,
    });
  } catch (error) {
    const message = String(error?.message || '');
    if (error?.code === 8000 || /bad auth|authentication failed/i.test(message)) {
      throw new Error(
        'MongoDB authentication failed. Verify the Atlas database username and password in backend/.env; URL-encode any reserved characters in the password.'
      );
    }
    if (/querySrv|ENOTFOUND|EAI_AGAIN|ECONNREFUSED/i.test(message)) {
      throw new Error(
        'MongoDB SRV DNS lookup failed. Check MONGODB_DNS_SERVERS or configure a reachable DNS resolver.'
      );
    }
    throw new Error(
      'MongoDB connection failed. Check Atlas network access, database permissions, and the configured URI.'
    );
  }
  if (runRegistrationEventIndexMigration
    && process.env.MONGODB_EVENT_INDEX_MIGRATION === 'apply') {
    await migrateRegistrationEventIndexes();
  }
  console.log(`MongoDB connected successfully (${mongoose.connection.name})`);
};

export const connectMigrationDB = async () => connectDB({
  runRegistrationEventIndexMigration: false,
});

export const stopMemoryDatabase = async () => {
  if (!memoryServer) return;
  await memoryServer.stop();
  memoryServer = undefined;
};

export default connectDB;
