import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { after, before, beforeEach, test } from 'node:test';
import Match from '../src/models/Match.js';
import Registration from '../src/models/Registration.js';
import SportConfiguration from '../src/models/SportConfiguration.js';
import Team from '../src/models/Team.js';
import Tournament from '../src/models/Tournament.js';
import Turf from '../src/models/Turf.js';
import User from '../src/models/User.js';
import { reserveActiveSportWrite } from '../src/utils/sportWriteFence.js';
import { defaultSportsCatalog } from '../src/data/sportsCatalog.js';

process.env.MONGOMS_START_TIMEOUT ||= '30000';
const { MongoMemoryReplSet } = await import('mongodb-memory-server');

let replicaSet;

before(async () => {
  replicaSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(replicaSet.getUri(), {
    dbName: 'p1-sport-write-fence-tests',
    autoIndex: true,
    monitorCommands: true,
  });
});

beforeEach(async () => {
  await mongoose.connection.dropDatabase();
  await Promise.all(Object.values(mongoose.connection.models).map((model) => model.syncIndexes()));
});

after(async () => {
  await mongoose.disconnect();
  if (replicaSet) await replicaSet.stop();
});

const createFixture = async () => {
  const admin = await User.create({
    fullName: 'Fence Administrator',
    email: 'fence-admin@example.test',
    password: 'test-hash',
    role: 'admin',
    active: true,
    emailVerifiedAt: new Date(),
  });
  const sport = await SportConfiguration.create(defaultSportsCatalog.find(({ key }) => key === 'cricket'));
  const turf = await Turf.create({
    name: 'Fence Turf',
    city: 'Vadodara',
    sport: sport.name,
    sports: [sport.name],
    owner: admin._id,
    status: 'active',
  });
  const tournament = await Tournament.create({
    name: 'Fence Cup',
    sport: sport.name,
    sportConfigKey: sport.key,
    city: turf.city,
    turf: turf._id,
    organizer: admin._id,
    status: 'open',
    startDate: new Date('2027-01-10T00:00:00.000Z'),
  });
  const [teamA, teamB, teamC] = await Team.create([
    { name: 'Fence A', sport: sport.name, creator: admin._id },
    { name: 'Fence B', sport: sport.name, creator: admin._id },
    { name: 'Fence C', sport: sport.name, creator: admin._id },
  ]);
  return { admin, sport, turf, tournament, teamA, teamB, teamC };
};

const TRANSACTION_TIMEOUT_MS = 8000;
const CLEANUP_TIMEOUT_MS = 5000;

const deferred = () => {
  let resolve;
  const promise = new Promise((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
};

const withTimeout = async (promise, label, timeoutMs = TRANSACTION_TIMEOUT_MS) => {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Timed out waiting for ${label} after ${timeoutMs}ms`)),
          timeoutMs
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

const abortAndEnd = async (session) => {
  if (session.inTransaction()) {
    try {
      await withTimeout(session.abortTransaction(), 'transaction abort', CLEANUP_TIMEOUT_MS);
    } catch {}
  }
  try {
    await withTimeout(session.endSession(), 'session end', CLEANUP_TIMEOUT_MS);
  } catch {}
};

const sessionKey = (lsid) => {
  const bytes = lsid?.id?.buffer;
  return bytes ? Buffer.from(bytes).toString('hex') : '';
};

const classifySportUpdate = (command) => {
  const updates = command.updates || [];
  if (updates.some(({ q, u }) => q?.active === true && u?.$inc?.operationFence !== undefined)) {
    return 'fence';
  }
  if (updates.some(({ u }) => u?.$set?.active === false)) return 'deactivation';
  return '';
};

const createCommandObserver = (sessions) => {
  const roles = new Map(sessions.map(({ role, session }) => [sessionKey(session.id), role]));
  const events = [];
  const waiters = new Set();
  const pendingRequests = new Map();
  const publish = (event) => {
    events.push(event);
    for (const waiter of waiters) {
      if (waiter.predicate(event)) {
        waiters.delete(waiter);
        waiter.resolve(event);
      }
    }
  };
  const roleFor = (event) => roles.get(sessionKey(event.command?.lsid));
  const onStarted = (event) => {
    const role = roleFor(event);
    if (!role) return;
    const kind = event.commandName === 'update' ? classifySportUpdate(event.command) : '';
    const request = {
      role,
      kind,
      commandName: event.commandName,
      txnNumber: event.command?.txnNumber?.toString(),
    };
    pendingRequests.set(event.requestId, request);
    publish({
      phase: 'started',
      ...request,
    });
  };
  const onSucceeded = (event) => {
    const request = pendingRequests.get(event.requestId);
    if (!request) return;
    pendingRequests.delete(event.requestId);
    publish({
      phase: 'succeeded',
      ...request,
    });
  };
  const onFailed = (event) => {
    const request = pendingRequests.get(event.requestId);
    if (!request) return;
    pendingRequests.delete(event.requestId);
    const failure = event.failure;
    publish({
      phase: 'failed',
      ...request,
      code: failure?.code,
      errorLabels: failure?.errorLabels || [],
    });
  };
  const client = mongoose.connection.getClient();
  client.on('commandStarted', onStarted);
  client.on('commandSucceeded', onSucceeded);
  client.on('commandFailed', onFailed);

  return {
    events,
    async waitFor(predicate, label) {
      const existing = events.find(predicate);
      if (existing) return Promise.resolve(existing);
      let waiter;
      try {
        return await withTimeout(new Promise((resolve) => {
          waiter = { predicate, resolve };
          waiters.add(waiter);
        }), label);
      } finally {
        if (waiter) waiters.delete(waiter);
      }
    },
    stop() {
      client.removeListener('commandStarted', onStarted);
      client.removeListener('commandSucceeded', onSucceeded);
      client.removeListener('commandFailed', onFailed);
      waiters.clear();
    },
  };
};

const assertWriteConflict = (event, description) => {
  assert.ok(event, `${description} command failure was observed`);
  assert.ok(
    event.code === 112 || event.errorLabels.includes('TransientTransactionError'),
    `${description} failed as a write conflict/transient transaction error; got code ${event.code} and labels ${event.errorLabels.join(', ')}`
  );
};

const assertTransactionCommit = (events, role) => {
  assert.ok(events.some((event) => (
    event.role === role
    && event.commandName === 'commitTransaction'
    && event.phase === 'succeeded'
  )), `${role} transaction committed successfully`);
};

const overlapProtectedBeforeDeactivation = async (sport, targetWrite) => {
  const protectedSession = await mongoose.startSession();
  const deactivationSession = await mongoose.startSession();
  const observer = createCommandObserver([
    { role: 'protected', session: protectedSession },
    { role: 'deactivation', session: deactivationSession },
  ]);
  const retryDeactivation = deferred();
  const protectedAttempts = { count: 0 };
  const deactivationAttempts = { count: 0 };
  const releaseProtected = deferred();
  let protectedPromise;
  let deactivationPromise;
  try {
    protectedPromise = protectedSession.withTransaction(async () => {
      protectedAttempts.count += 1;
      const liveSport = await SportConfiguration.findById(sport._id).session(protectedSession);
      await reserveActiveSportWrite({ sport: liveSport, session: protectedSession });
      if (protectedAttempts.count === 1) {
        await observer.waitFor((event) => (
          event.role === 'protected' && event.kind === 'fence' && event.phase === 'succeeded'
        ), 'protected fence update success');
      }
      await withTimeout(releaseProtected.promise, 'protected-operation release');
      await targetWrite(protectedSession);
    }).catch((error) => error);

    await observer.waitFor((event) => (
      event.role === 'protected' && event.kind === 'fence' && event.phase === 'succeeded'
    ), 'protected fence acquisition');

    deactivationPromise = deactivationSession.withTransaction(async () => {
      deactivationAttempts.count += 1;
      if (deactivationAttempts.count > 1) {
        await withTimeout(retryDeactivation.promise, 'deactivation retry release');
      }
      const liveSport = await SportConfiguration.findById(sport._id).session(deactivationSession);
      liveSport.active = false;
      liveSport.configVersion += 1;
      await liveSport.save({ session: deactivationSession });
    }).catch((error) => error);

    const conflict = await observer.waitFor((event) => (
      event.role === 'deactivation'
      && event.kind === 'deactivation'
      && event.phase === 'failed'
    ), 'deactivation write conflict');
    assertWriteConflict(conflict, 'deactivation');
    assert.ok(observer.events.some((event) => (
      event.role === 'deactivation'
      && event.kind === 'deactivation'
      && event.phase === 'started'
    )), 'deactivation update was submitted to MongoDB');
    releaseProtected.resolve();

    const protectedOutcome = await withTimeout(protectedPromise, 'protected transaction');
    retryDeactivation.resolve();
    const deactivationOutcome = await withTimeout(deactivationPromise, 'deactivation transaction');
    assert.ok(deactivationAttempts.count > 1, 'withTransaction retried the deactivation callback after the conflict');
    assertTransactionCommit(observer.events, 'protected');
    assertTransactionCommit(observer.events, 'deactivation');
    return {
      protectedOutcome,
      deactivationOutcome,
      protectedAttempts: protectedAttempts.count,
      deactivationAttempts: deactivationAttempts.count,
      events: observer.events,
    };
  } finally {
    releaseProtected.resolve();
    retryDeactivation.resolve();
    const pending = [protectedPromise, deactivationPromise].filter(Boolean);
    if (pending.length) {
      try {
        await withTimeout(Promise.allSettled(pending), 'overlap transaction cleanup', CLEANUP_TIMEOUT_MS);
      } catch {}
    }
    observer.stop();
    await abortAndEnd(protectedSession);
    await abortAndEnd(deactivationSession);
  }
};

const overlapDeactivationBeforeProtected = async (sport, targetWrite) => {
  const protectedSession = await mongoose.startSession();
  const deactivationSession = await mongoose.startSession();
  const observer = createCommandObserver([
    { role: 'protected', session: protectedSession },
    { role: 'deactivation', session: deactivationSession },
  ]);
  const retryProtected = deferred();
  const protectedAttempts = { count: 0 };
  const deactivationAttempts = { count: 0 };
  const releaseDeactivation = deferred();
  let protectedPromise;
  let deactivationPromise;
  try {
    deactivationPromise = deactivationSession.withTransaction(async () => {
      deactivationAttempts.count += 1;
      const liveSport = await SportConfiguration.findById(sport._id).session(deactivationSession);
      liveSport.active = false;
      liveSport.configVersion += 1;
      await liveSport.save({ session: deactivationSession });
      await observer.waitFor((event) => (
        event.role === 'deactivation'
        && event.kind === 'deactivation'
        && event.phase === 'succeeded'
      ), 'deactivation update success');
      await withTimeout(releaseDeactivation.promise, 'deactivation release');
    }).catch((error) => error);

    await observer.waitFor((event) => (
      event.role === 'deactivation'
      && event.kind === 'deactivation'
      && event.phase === 'succeeded'
    ), 'deactivation update before commit');

    protectedPromise = protectedSession.withTransaction(async () => {
      protectedAttempts.count += 1;
      if (protectedAttempts.count > 1) {
        await withTimeout(retryProtected.promise, 'protected retry release');
      }
      const liveSport = await SportConfiguration.findById(sport._id).session(protectedSession);
      await reserveActiveSportWrite({ sport: liveSport, session: protectedSession });
      await targetWrite(protectedSession);
    }).catch((error) => error);

    const conflict = await observer.waitFor((event) => (
      event.role === 'protected' && event.kind === 'fence' && event.phase === 'failed'
    ), 'protected fence write conflict');
    assertWriteConflict(conflict, 'protected fence');
    assert.ok(observer.events.some((event) => (
      event.role === 'protected'
      && event.kind === 'fence'
      && event.phase === 'started'
    )), 'conditional fence update was submitted to MongoDB');
    releaseDeactivation.resolve();

    const deactivationOutcome = await withTimeout(deactivationPromise, 'deactivation transaction');
    retryProtected.resolve();
    const protectedOutcome = await withTimeout(protectedPromise, 'protected transaction');
    assert.ok(protectedAttempts.count > 1, 'withTransaction retried the protected callback after the conflict');
    assertTransactionCommit(observer.events, 'deactivation');
    assert.equal(observer.events.some((event) => (
      event.role === 'protected'
      && event.commandName === 'commitTransaction'
      && event.phase === 'succeeded'
    )), false, 'rejected protected transaction did not commit');
    return {
      protectedOutcome,
      deactivationOutcome,
      protectedAttempts: protectedAttempts.count,
      deactivationAttempts: deactivationAttempts.count,
      events: observer.events,
    };
  } finally {
    releaseDeactivation.resolve();
    retryProtected.resolve();
    const pending = [protectedPromise, deactivationPromise].filter(Boolean);
    if (pending.length) {
      try {
        await withTimeout(Promise.allSettled(pending), 'overlap transaction cleanup', CLEANUP_TIMEOUT_MS);
      } catch {}
    }
    observer.stop();
    await abortAndEnd(protectedSession);
    await abortAndEnd(deactivationSession);
  }
};

test('overlap A: match creation commits with active fence before deactivation', { timeout: 30000 }, async () => {
  const fixture = await createFixture();
  const { protectedOutcome, deactivationOutcome } = await overlapProtectedBeforeDeactivation(
    fixture.sport,
    async (session) => {
      await Match.create([{
        tournament: fixture.tournament._id,
        turf: fixture.turf._id,
        teamA: fixture.teamA._id,
        teamB: fixture.teamB._id,
        round: 'Protected-First',
        scheduledAt: new Date('2027-01-11T10:00:00.000Z'),
      }], { session });
    }
  );
  assert.equal(protectedOutcome instanceof Error, false);
  assert.equal(deactivationOutcome instanceof Error, false);
  assert.equal(await Match.countDocuments({ tournament: fixture.tournament._id }), 1);
  assert.equal((await SportConfiguration.findById(fixture.sport._id)).active, false);
});

test('overlap B: deactivation wins before match creation fence can commit', { timeout: 30000 }, async () => {
  const fixture = await createFixture();
  const { protectedOutcome, deactivationOutcome } = await overlapDeactivationBeforeProtected(
    fixture.sport,
    async (session) => {
      await Match.create([{
        tournament: fixture.tournament._id,
        turf: fixture.turf._id,
        teamA: fixture.teamA._id,
        teamB: fixture.teamB._id,
        round: 'Deactivation-First',
        scheduledAt: new Date('2027-01-11T10:00:00.000Z'),
      }], { session });
    }
  );
  assert.equal(deactivationOutcome instanceof Error, false);
  assert.equal(protectedOutcome instanceof Error, true);
  assert.equal(await Match.countDocuments({ tournament: fixture.tournament._id }), 0);
  assert.equal((await SportConfiguration.findById(fixture.sport._id)).active, false);
});

test('overlap A: match rescheduling commits before deactivation', { timeout: 30000 }, async () => {
  const fixture = await createFixture();
  const original = await Match.create({
    tournament: fixture.tournament._id,
    turf: fixture.turf._id,
    teamA: fixture.teamA._id,
    teamB: fixture.teamB._id,
    round: 'Original',
    scheduledAt: new Date('2027-01-11T10:00:00.000Z'),
  });
  const { protectedOutcome, deactivationOutcome } = await overlapProtectedBeforeDeactivation(
    fixture.sport,
    async (session) => {
      await Match.updateOne(
        { _id: original._id },
        { $set: { scheduledAt: new Date('2027-01-12T10:00:00.000Z') } },
        { session }
      );
    }
  );
  assert.equal(protectedOutcome instanceof Error, false);
  assert.equal(deactivationOutcome instanceof Error, false);
  assert.equal((await Match.findById(original._id)).scheduledAt.toISOString(), '2027-01-12T10:00:00.000Z');
  assert.equal((await SportConfiguration.findById(fixture.sport._id)).active, false);
});

test('overlap B: deactivation wins before match rescheduling fence can commit', { timeout: 30000 }, async () => {
  const fixture = await createFixture();
  const original = await Match.create({
    tournament: fixture.tournament._id,
    turf: fixture.turf._id,
    teamA: fixture.teamA._id,
    teamB: fixture.teamB._id,
    round: 'Original',
    scheduledAt: new Date('2027-01-11T10:00:00.000Z'),
  });
  const { protectedOutcome, deactivationOutcome } = await overlapDeactivationBeforeProtected(
    fixture.sport,
    async (session) => {
      await Match.updateOne(
        { _id: original._id },
        { $set: { scheduledAt: new Date('2027-01-12T10:00:00.000Z') } },
        { session }
      );
    }
  );
  assert.equal(deactivationOutcome instanceof Error, false);
  assert.equal(protectedOutcome instanceof Error, true);
  assert.equal((await Match.findById(original._id)).scheduledAt.toISOString(), '2027-01-11T10:00:00.000Z');
});

test('overlap A: match team reassignment commits before deactivation', { timeout: 30000 }, async () => {
  const fixture = await createFixture();
  const original = await Match.create({
    tournament: fixture.tournament._id,
    turf: fixture.turf._id,
    teamA: fixture.teamA._id,
    teamB: fixture.teamB._id,
    round: 'Original',
    scheduledAt: new Date('2027-01-11T10:00:00.000Z'),
  });
  const { protectedOutcome, deactivationOutcome } = await overlapProtectedBeforeDeactivation(
    fixture.sport,
    async (session) => {
      await Match.updateOne({ _id: original._id }, { $set: { teamA: fixture.teamC._id } }, { session });
    }
  );
  assert.equal(protectedOutcome instanceof Error, false);
  assert.equal(deactivationOutcome instanceof Error, false);
  assert.equal(String((await Match.findById(original._id)).teamA), String(fixture.teamC._id));
});

test('overlap B: deactivation wins before match team reassignment fence can commit', { timeout: 30000 }, async () => {
  const fixture = await createFixture();
  const original = await Match.create({
    tournament: fixture.tournament._id,
    turf: fixture.turf._id,
    teamA: fixture.teamA._id,
    teamB: fixture.teamB._id,
    round: 'Original',
    scheduledAt: new Date('2027-01-11T10:00:00.000Z'),
  });
  const { protectedOutcome, deactivationOutcome } = await overlapDeactivationBeforeProtected(
    fixture.sport,
    async (session) => {
      await Match.updateOne({ _id: original._id }, { $set: { teamA: fixture.teamC._id } }, { session });
    }
  );
  assert.equal(deactivationOutcome instanceof Error, false);
  assert.equal(protectedOutcome instanceof Error, true);
  assert.equal(String((await Match.findById(original._id)).teamA), String(fixture.teamA._id));
});

test('overlap A: tournament reassignment commits before deactivation', { timeout: 30000 }, async () => {
  const fixture = await createFixture();
  const otherTournament = await Tournament.create({
    name: 'Other Fence Cup',
    sport: fixture.sport.name,
    sportConfigKey: fixture.sport.key,
    city: fixture.turf.city,
    turf: fixture.turf._id,
    organizer: fixture.admin._id,
    status: 'open',
    startDate: new Date('2027-02-10T00:00:00.000Z'),
  });
  const original = await Match.create({
    tournament: fixture.tournament._id,
    turf: fixture.turf._id,
    teamA: fixture.teamA._id,
    teamB: fixture.teamB._id,
    round: 'Original',
    scheduledAt: new Date('2027-01-11T10:00:00.000Z'),
  });
  const { protectedOutcome, deactivationOutcome } = await overlapProtectedBeforeDeactivation(
    fixture.sport,
    async (session) => {
      await Match.updateOne(
        { _id: original._id },
        { $set: { tournament: otherTournament._id, turf: fixture.turf._id } },
        { session }
      );
    }
  );
  assert.equal(protectedOutcome instanceof Error, false);
  assert.equal(deactivationOutcome instanceof Error, false);
  assert.equal(String((await Match.findById(original._id)).tournament), String(otherTournament._id));
});

test('overlap B: deactivation wins before tournament reassignment fence can commit', { timeout: 30000 }, async () => {
  const fixture = await createFixture();
  const otherTournament = await Tournament.create({
    name: 'Other Fence Cup',
    sport: fixture.sport.name,
    sportConfigKey: fixture.sport.key,
    city: fixture.turf.city,
    turf: fixture.turf._id,
    organizer: fixture.admin._id,
    status: 'open',
    startDate: new Date('2027-02-10T00:00:00.000Z'),
  });
  const original = await Match.create({
    tournament: fixture.tournament._id,
    turf: fixture.turf._id,
    teamA: fixture.teamA._id,
    teamB: fixture.teamB._id,
    round: 'Original',
    scheduledAt: new Date('2027-01-11T10:00:00.000Z'),
  });
  const { protectedOutcome, deactivationOutcome } = await overlapDeactivationBeforeProtected(
    fixture.sport,
    async (session) => {
      await Match.updateOne(
        { _id: original._id },
        { $set: { tournament: otherTournament._id, turf: fixture.turf._id } },
        { session }
      );
    }
  );
  assert.equal(deactivationOutcome instanceof Error, false);
  assert.equal(protectedOutcome instanceof Error, true);
  assert.equal(String((await Match.findById(original._id)).tournament), String(fixture.tournament._id));
});

test('overlap A: registration commits with active fence before deactivation', { timeout: 30000 }, async () => {
  const fixture = await createFixture();
  const { protectedOutcome, deactivationOutcome } = await overlapProtectedBeforeDeactivation(
    fixture.sport,
    async (session) => {
      await Registration.create([{
        user: fixture.admin._id,
        tournament: fixture.tournament._id,
        team: fixture.teamA._id,
        registrationType: 'Team',
        status: 'confirmed',
        paymentStatus: 'free',
      }], { session });
    }
  );
  assert.equal(protectedOutcome instanceof Error, false);
  assert.equal(deactivationOutcome instanceof Error, false);
  assert.equal(await Registration.countDocuments({ tournament: fixture.tournament._id }), 1);
  assert.equal((await SportConfiguration.findById(fixture.sport._id)).active, false);
});

test('overlap B: deactivation wins before registration fence can commit', { timeout: 30000 }, async () => {
  const fixture = await createFixture();
  const { protectedOutcome, deactivationOutcome } = await overlapDeactivationBeforeProtected(
    fixture.sport,
    async (session) => {
      await Registration.create([{
        user: fixture.admin._id,
        tournament: fixture.tournament._id,
        team: fixture.teamA._id,
        registrationType: 'Team',
        status: 'confirmed',
        paymentStatus: 'free',
      }], { session });
    }
  );
  assert.equal(deactivationOutcome instanceof Error, false);
  assert.equal(protectedOutcome instanceof Error, true);
  assert.equal(await Registration.countDocuments({ tournament: fixture.tournament._id }), 0);
  assert.equal((await SportConfiguration.findById(fixture.sport._id)).active, false);
});
