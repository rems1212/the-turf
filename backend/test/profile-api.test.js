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

test('profile updates are self-scoped, CSRF-protected, and redact private fields from /me', async () => {
  const oldFindSession = AuthSession.findOne;
  const oldFindUser = User.findById;
  const user = new User({
    _id: new mongoose.Types.ObjectId(),
    fullName: 'Player Example',
    email: 'player@example.test',
    password: 'not-returned',
    role: 'player',
    active: true,
    emailVerifiedAt: new Date(),
    profile: {
      firstName: 'Player',
      surname: 'Example',
      bankDetails: { accountNumber: 'private-account-number' },
    },
  });
  user.save = async () => user;
  const rawSessionToken = 'test-session-token';
  const session = {
    _id: new mongoose.Types.ObjectId(),
    user: user._id,
    tokenHash: hashValue(rawSessionToken),
    csrfToken: 'test-csrf-token',
    expiresAt: new Date(Date.now() + 60_000),
    lastSeenAt: new Date(),
    save: async () => {},
  };
  AuthSession.findOne = () => ({ select: async () => session });
  User.findById = () => Object.assign(Promise.resolve(user), { select: async () => user });

  try {
    await withServer(async (baseUrl) => {
      const cookie = `turf_session=${rawSessionToken}`;
      const meResponse = await fetch(`${baseUrl}/api/auth/me?userId=${new mongoose.Types.ObjectId()}`, {
        headers: { Cookie: cookie },
      });
      assert.equal(meResponse.status, 200);
      const meBody = await meResponse.json();
      assert.equal(meBody.user.id, String(user._id));
      assert.equal(meBody.user.password, undefined);
      assert.equal(meBody.user.profile.bankDetails, undefined);

      const privateResponse = await fetch(`${baseUrl}/api/auth/me/private-profile`, {
        headers: { Cookie: cookie },
      });
      assert.equal(privateResponse.status, 200);
      assert.equal((await privateResponse.json()).profile.bankDetails, undefined);

      const blockedWrite = await fetch(`${baseUrl}/api/auth/me`, {
        method: 'PATCH',
        headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ fullName: 'Not Updated' }),
      });
      assert.equal(blockedWrite.status, 403);

      const updateResponse = await fetch(`${baseUrl}/api/auth/me`, {
        method: 'PATCH',
        headers: {
          Cookie: cookie,
          'Content-Type': 'application/json',
          'X-CSRF-Token': session.csrfToken,
        },
        body: JSON.stringify({
          profile: { firstName: 'Updated', surname: 'Player', city: 'Vadodara' },
        }),
      });
      assert.equal(updateResponse.status, 200);
      const updatedBody = await updateResponse.json();
      assert.equal(updatedBody.user.fullName, 'Updated Player');
      assert.equal(user.profile.city, 'Vadodara');

      const unauthorizedUpdate = await fetch(`${baseUrl}/api/auth/me`, {
        method: 'PATCH',
        headers: {
          Cookie: cookie,
          'Content-Type': 'application/json',
          'X-CSRF-Token': session.csrfToken,
        },
        body: JSON.stringify({ userId: new mongoose.Types.ObjectId(), fullName: 'Other User' }),
      });
      assert.equal(unauthorizedUpdate.status, 400);
      assert.equal(user.fullName, 'Updated Player');
    });
  } finally {
    AuthSession.findOne = oldFindSession;
    User.findById = oldFindUser;
  }
});

test('turf owners can update and privately retrieve bank details without exposing them from /me', async () => {
  const oldFindSession = AuthSession.findOne;
  const oldFindUser = User.findById;
  const oldTurfFindOne = Turf.findOne;
  const user = new User({
    _id: new mongoose.Types.ObjectId(),
    fullName: 'Owner Example',
    email: 'owner@example.test',
    password: 'not-returned',
    role: 'turf-owner',
    active: true,
    emailVerifiedAt: new Date(),
    profile: {},
  });
  user.save = async () => user;
  const rawSessionToken = 'owner-bank-session-token';
  const session = {
    _id: new mongoose.Types.ObjectId(),
    user: user._id,
    tokenHash: hashValue(rawSessionToken),
    csrfToken: 'owner-bank-csrf-token',
    expiresAt: new Date(Date.now() + 60_000),
    lastSeenAt: new Date(),
    save: async () => {},
  };
  AuthSession.findOne = () => ({ select: async () => session });
  User.findById = () => Object.assign(Promise.resolve(user), { select: async () => user });
  Turf.findOne = () => ({ select: async () => null });

  try {
    await withServer(async (baseUrl) => {
      const cookie = `turf_session=${rawSessionToken}`;
      const headers = {
        Cookie: cookie,
        'Content-Type': 'application/json',
        'X-CSRF-Token': session.csrfToken,
      };
      const bankDetails = {
        bankName: 'Example Bank',
        accountHolderName: 'Owner Example',
        accountNumber: '123456789012',
        ifscCode: 'sbin0001234',
        mobileNumber: '9876543210',
      };
      const updateResponse = await fetch(`${baseUrl}/api/auth/me`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ profile: { bankDetails } }),
      });
      assert.equal(updateResponse.status, 200);
      const updateBody = await updateResponse.json();
      const normalizedBankDetails = { ...bankDetails, ifscCode: 'SBIN0001234' };
      assert.deepEqual(updateBody.user.profile.bankDetails, normalizedBankDetails);

      const privateResponse = await fetch(`${baseUrl}/api/auth/me/private-profile`, { headers: { Cookie: cookie } });
      assert.equal(privateResponse.status, 200);
      assert.deepEqual((await privateResponse.json()).profile.bankDetails, normalizedBankDetails);

      const meResponse = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: cookie } });
      assert.equal(meResponse.status, 200);
      assert.equal((await meResponse.json()).user.profile.bankDetails, undefined);

      const invalidResponse = await fetch(`${baseUrl}/api/auth/me`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ profile: { bankDetails: { ...bankDetails, accountNumber: '1234' } } }),
      });
      assert.equal(invalidResponse.status, 400);
      assert.equal(user.profile.bankDetails.accountNumber, bankDetails.accountNumber);
    });
  } finally {
    AuthSession.findOne = oldFindSession;
    User.findById = oldFindUser;
    Turf.findOne = oldTurfFindOne;
  }
});
