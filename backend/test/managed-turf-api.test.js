import assert from 'node:assert/strict';
import { once } from 'node:events';
import mongoose from 'mongoose';
import test from 'node:test';
import { createApp } from '../src/app.js';
import AuthSession from '../src/models/AuthSession.js';
import Turf from '../src/models/Turf.js';
import User from '../src/models/User.js';
import { hashValue } from '../src/utils/authSecurity.js';

const withServer = async (callback) => {
  const server = createApp({ connection: { readyState: 1 } }).listen(0);
  await once(server, 'listening');
  try {
    await callback(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
};

test('managed turf details require an owner session and are scoped to that owner', async () => {
  const oldFindSession = AuthSession.findOne;
  const oldFindUser = User.findById;
  const oldFindTurf = Turf.findOne;
  const ownerId = new mongoose.Types.ObjectId();
  const turfId = new mongoose.Types.ObjectId();
  const user = new User({
    _id: ownerId,
    fullName: 'Turf Owner',
    email: 'owner@example.test',
    password: 'not-returned',
    role: 'turf-owner',
    active: true,
    emailVerifiedAt: new Date(),
  });
  const rawSessionToken = 'owner-session-token';
  const session = {
    _id: new mongoose.Types.ObjectId(),
    user: ownerId,
    tokenHash: hashValue(rawSessionToken),
    csrfToken: 'owner-csrf-token',
    expiresAt: new Date(Date.now() + 60_000),
    lastSeenAt: new Date(),
    save: async () => {},
  };
  const turf = {
    _id: turfId,
    owner: ownerId,
    name: 'Owner Venue',
    contactNumber: 'private-contact',
    bookingInstructions: 'Private instructions',
  };
  let turfQuery;
  AuthSession.findOne = () => ({ select: async () => session });
  User.findById = () => Object.assign(Promise.resolve(user), { select: async () => user });
  Turf.findOne = (query) => {
    turfQuery = query;
    return {
      populate: async () => (
        String(query._id) === String(turfId) && String(query.owner) === String(ownerId)
          ? turf
          : null
      ),
    };
  };

  try {
    await withServer(async (baseUrl) => {
      const cookie = `turf_session=${rawSessionToken}`;
      const response = await fetch(`${baseUrl}/api/turfs/manage/${turfId}`, {
        headers: { Cookie: cookie },
      });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).turf.contactNumber, 'private-contact');
      assert.equal(String(turfQuery._id), String(turfId));
      assert.equal(String(turfQuery.owner), String(ownerId));

      const missing = await fetch(`${baseUrl}/api/turfs/manage/${new mongoose.Types.ObjectId()}`, {
        headers: { Cookie: cookie },
      });
      assert.equal(missing.status, 404);

      const unauthenticated = await fetch(`${baseUrl}/api/turfs/manage/${turfId}`);
      assert.equal(unauthenticated.status, 401);
    });
  } finally {
    AuthSession.findOne = oldFindSession;
    User.findById = oldFindUser;
    Turf.findOne = oldFindTurf;
  }
});
