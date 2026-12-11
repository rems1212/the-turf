import assert from 'node:assert/strict';
import { once } from 'node:events';
import mongoose from 'mongoose';
import test from 'node:test';
import { createApp } from '../src/app.js';
import AuthSession from '../src/models/AuthSession.js';
import Booking from '../src/models/Booking.js';
import Team from '../src/models/Team.js';
import TeamMembership from '../src/models/TeamMembership.js';
import Turf from '../src/models/Turf.js';
import User from '../src/models/User.js';
import { createBooking, updateBookingStatus } from '../src/controllers/bookingController.js';
import { addBlockedSlot, updateTurf } from '../src/controllers/turfController.js';
import { updateTeam } from '../src/controllers/teamController.js';
import { hashValue } from '../src/utils/authSecurity.js';
import { createBookingReference } from '../src/utils/bookingReference.js';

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

test('booking creation rejects client-supplied price or payment state', async () => {
  const req = {
    user: { _id: new mongoose.Types.ObjectId(), role: 'player' },
    body: { turf: new mongoose.Types.ObjectId(), amount: 1, paymentStatus: 'paid' },
  };
  const res = response();
  let nextError;

  await createBooking(req, res, (error) => { nextError = error; });

  assert.equal(res.statusCode, 400);
  assert.match(res.body.message, /Unsupported booking field/);
  assert.equal(nextError, undefined);
});

test('booking references use the turf name and a sequential, padded number', () => {
  assert.equal(createBookingReference('Turf 2000', 1), 'TURF-2000-000001');
  assert.equal(createBookingReference('Turf 2000', 27), 'TURF-2000-000027');
  assert.equal(createBookingReference('Élite Turf', 1234567), 'ELITE-TURF-1234567');
});

test('turf owners can update payment QR and WhatsApp details', async () => {
  const originalFindOneAndUpdate = Turf.findOneAndUpdate;
  const ownerId = new mongoose.Types.ObjectId();
  const turfId = new mongoose.Types.ObjectId();
  const paymentQrCode = 'data:image/png;base64,cGF5bWVudA==';
  const whatsappQrCode = 'data:image/png;base64,d2hhdHNhcHA=';
  let lookup;
  let update;
  Turf.findOneAndUpdate = async (filter, changes) => {
    lookup = filter;
    update = changes;
    return { _id: turfId, ...changes.$set };
  };
  const req = {
    user: { _id: ownerId, role: 'turf-owner' },
    params: { turfId: turfId.toString() },
    body: { paymentQrCode, whatsappQrCode, whatsappNumber: '+91 9876543210' },
  };
  const res = response();
  let nextError;

  try {
    await updateTurf(req, res, (error) => { nextError = error; });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(lookup, { _id: turfId.toString(), owner: ownerId });
    assert.deepEqual(update.$set, {
      paymentQrCode,
      whatsappQrCode,
      whatsappNumber: '+91 9876543210',
    });
    assert.equal(nextError, undefined);
  } finally {
    Turf.findOneAndUpdate = originalFindOneAndUpdate;
  }
});

test('booking routes deny non-player roles from booking records but allow public guest submissions', async () => {
  const originalFindSession = AuthSession.findOne;
  const originalFindUser = User.findById;
  const userId = new mongoose.Types.ObjectId();
  const token = 'phase-five-role-test-session';
  const user = new User({
    _id: userId,
    fullName: 'Coach Example',
    email: 'coach@example.test',
    password: 'not-returned',
    role: 'coach',
    active: true,
    emailVerifiedAt: new Date(),
  });
  const session = {
    _id: new mongoose.Types.ObjectId(),
    user: userId,
    tokenHash: hashValue(token),
    csrfToken: 'phase-five-csrf',
    expiresAt: new Date(Date.now() + 60_000),
    lastSeenAt: new Date(),
    save: async () => {},
  };
  AuthSession.findOne = () => ({ select: async () => session });
  User.findById = () => Object.assign(Promise.resolve(user), { select: async () => user });
  const server = createApp({ connection: { readyState: 1 } }).listen(0);
  await once(server, 'listening');

  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/bookings`, {
      headers: { Cookie: `turf_session=${token}` },
    });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).message, 'Access denied for this role');

    const guestSubmission = await fetch(`http://127.0.0.1:${server.address().port}/api/bookings`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `turf_session=${token}`,
        'X-CSRF-Token': 'phase-five-csrf',
      },
      body: JSON.stringify({}),
    });
    assert.equal(guestSubmission.status, 400);
    assert.equal((await guestSubmission.json()).message, 'A valid turf is required');
  } finally {
    AuthSession.findOne = originalFindSession;
    User.findById = originalFindUser;
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test('booking creation reports unsupported Mongo transaction capability without unsafe fallback', async () => {
  const originalStartSession = mongoose.startSession;
  const session = {
    withTransaction: async () => {
      const error = new Error('Transactions are not supported');
      error.code = 20;
      throw error;
    },
    endSession: async () => {},
  };
  mongoose.startSession = async () => session;
  const date = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const req = {
    user: { _id: new mongoose.Types.ObjectId(), role: 'player' },
    body: {
      turf: new mongoose.Types.ObjectId(),
      date,
      sport: 'Cricket',
      fromTime: '10:00',
      toTime: '11:00',
      customerName: 'Test Player',
      phone: '9876543210',
      email: 'player@example.test',
      paymentMethod: 'online',
    },
  };
  const res = response();
  let nextError;

  try {
    await createBooking(req, res, (error) => { nextError = error; });
    assert.equal(res.statusCode, 503);
    assert.match(res.body.message, /replica set with transaction support/);
    assert.equal(nextError, undefined);
  } finally {
    mongoose.startSession = originalStartSession;
  }
});

test("a player cannot cancel another player's booking", async () => {
  const originalFindById = Booking.findById;
  const bookingOwnerId = new mongoose.Types.ObjectId();
  const currentPlayerId = new mongoose.Types.ObjectId();
  const booking = {
    user: bookingOwnerId,
    turf: { owner: new mongoose.Types.ObjectId() },
    date: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000),
    fromTime: '10:00',
    status: 'pending',
    save: async () => assert.fail('Unauthorized booking must not be saved'),
  };
  Booking.findById = () => ({ populate: async () => booking });
  const req = {
    user: { _id: currentPlayerId, role: 'player' },
    params: { bookingId: new mongoose.Types.ObjectId().toString() },
    body: { status: 'cancelled' },
  };
  const res = response();
  let nextError;

  try {
    await updateBookingStatus(req, res, (error) => { nextError = error; });
    assert.equal(res.statusCode, 404);
    assert.equal(booking.status, 'pending');
    assert.equal(nextError, undefined);
  } finally {
    Booking.findById = originalFindById;
  }
});

test('team updates are hidden from a player who is not the creator or captain', async () => {
  const originalStartSession = mongoose.startSession;
  const originalFindTeam = Team.findOne;
  const originalMembershipExists = TeamMembership.exists;
  const creatorId = new mongoose.Types.ObjectId();
  const team = {
    _id: new mongoose.Types.ObjectId(),
    creator: creatorId,
    status: 'active',
    name: 'Original Team',
    save: async () => assert.fail('Unauthorized team must not be saved'),
  };
  mongoose.startSession = async () => ({
    withTransaction: async (operation) => operation(),
    endSession: async () => {},
  });
  Team.findOne = () => ({ session: async () => team });
  TeamMembership.exists = () => ({ session: async () => null });
  const req = {
    user: { _id: new mongoose.Types.ObjectId(), role: 'player' },
    params: { teamId: team._id.toString() },
    body: { name: 'Changed Team' },
  };
  const res = response();
  let nextError;

  try {
    await updateTeam(req, res, (error) => { nextError = error; });
    assert.equal(res.statusCode, 404);
    assert.equal(team.name, 'Original Team');
    assert.equal(nextError, undefined);
  } finally {
    mongoose.startSession = originalStartSession;
    Team.findOne = originalFindTeam;
    TeamMembership.exists = originalMembershipExists;
  }
});

test('blocked-slot writes scope turf lookup to the authenticated owner', async () => {
  const originalFindOne = Turf.findOne;
  const ownerId = new mongoose.Types.ObjectId();
  const turfId = new mongoose.Types.ObjectId();
  let lookup;
  Turf.findOne = async (query) => {
    lookup = query;
    return null;
  };
  const req = {
    user: { _id: ownerId, role: 'turf-owner' },
    params: { turfId: turfId.toString() },
    body: {
      date: '2030-01-02',
      sport: 'Cricket',
      fromTime: '10:00',
      toTime: '11:00',
      reason: 'Maintenance',
    },
  };
  const res = response();
  let nextError;

  try {
    await addBlockedSlot(req, res, (error) => { nextError = error; });
    assert.equal(res.statusCode, 404);
    assert.equal(String(lookup._id), turfId.toString());
    assert.equal(String(lookup.owner), ownerId.toString());
    assert.equal(nextError, undefined);
  } finally {
    Turf.findOne = originalFindOne;
  }
});
