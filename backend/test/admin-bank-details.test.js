import assert from 'node:assert/strict';
import { once } from 'node:events';
import mongoose from 'mongoose';
import test from 'node:test';
import { createApp } from '../src/app.js';
import AuditLog from '../src/models/AuditLog.js';
import AuthSession from '../src/models/AuthSession.js';
import User from '../src/models/User.js';
import { hashValue } from '../src/utils/authSecurity.js';

test('admin bank details lookup requires an admin and exact user identity', async () => {
  const originalFindSession = AuthSession.findOne;
  const originalFindById = User.findById;
  const originalFindOne = User.findOne;
  const originalAuditCreate = AuditLog.create;
  const adminId = new mongoose.Types.ObjectId();
  const playerId = new mongoose.Types.ObjectId();
  const admin = {
    _id: adminId,
    role: 'admin',
    active: true,
    emailVerifiedAt: new Date(),
  };
  const coach = {
    _id: playerId,
    fullName: 'Casey Coach',
    email: 'casey@example.test',
    phone: '+91 98765 43210',
    role: 'coach',
    profile: {
      bankDetails: {
        bankName: 'Example Bank',
        accountHolderName: 'Casey Coach',
        accountNumber: '123456789012',
        ifscCode: 'EXAM0001234',
        mobileNumber: '+91 91234 56789',
      },
    },
  };
  const coachWithoutBankDetails = { ...coach, profile: {} };
  const adminToken = 'admin-bank-details-test-token';
  const userToken = 'user-bank-details-test-token';
  const sessions = new Map([
    [hashValue(adminToken), {
      user: adminId,
      csrfToken: 'admin-csrf',
      expiresAt: new Date(Date.now() + 60_000),
      lastSeenAt: new Date(),
      save: async () => {},
    }],
    [hashValue(userToken), {
      user: playerId,
      csrfToken: 'user-csrf',
      expiresAt: new Date(Date.now() + 60_000),
      lastSeenAt: new Date(),
      save: async () => {},
    }],
  ]);
  const auditRecords = [];
  let lookupCount = 0;

  AuthSession.findOne = (query) => ({
    select: async () => sessions.get(query.tokenHash) || null,
  });
  User.findById = (id) => {
    const user = String(id) === String(adminId) ? admin : String(id) === String(playerId) ? { ...admin, role: 'player', _id: playerId } : null;
    return Object.assign(Promise.resolve(user), { select: async () => user });
  };
  User.findOne = (query) => {
    lookupCount += 1;
    const user = query.role === coach.role && query.email === coach.email
      ? coach
      : query.role === coach.role && query.email === 'no-bank@example.test'
        ? coachWithoutBankDetails
        : null;
    return { select: async () => user };
  };
  AuditLog.create = async (record) => {
    auditRecords.push(record);
    return record;
  };

  const server = createApp({ connection: { readyState: 1 } }).listen(0);
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/admin/bank-details`;
  const request = (token, csrfToken, body) => fetch(baseUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: `turf_session=${token}`,
      'X-CSRF-Token': csrfToken,
    },
    body: JSON.stringify(body),
  });
  const matchingIdentity = { role: 'coach', email: ' CASEY@example.test ' };

  try {
    const unauthenticated = await fetch(baseUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(matchingIdentity),
    });
    assert.equal(unauthenticated.status, 401);

    const forbidden = await request(userToken, 'user-csrf', matchingIdentity);
    assert.equal(forbidden.status, 403);
    assert.equal(lookupCount, 0);

    const invalid = await request(adminToken, 'admin-csrf', { ...matchingIdentity, role: 'admin' });
    assert.equal(invalid.status, 400);
    assert.equal(lookupCount, 0);

    const found = await request(adminToken, 'admin-csrf', matchingIdentity);
    assert.equal(found.status, 200);
    assert.deepEqual(await found.json(), {
      user: { fullName: 'Casey Coach', email: 'casey@example.test', role: 'coach' },
      bankDetails: coach.profile.bankDetails,
    });
    assert.equal(auditRecords.length, 1);
    assert.equal(auditRecords[0].action, 'admin.bank_details.viewed');
    assert.deepEqual(auditRecords[0].metadata, { role: 'coach' });
    assert.equal(JSON.stringify(auditRecords[0]).includes(coach.profile.bankDetails.accountNumber), false);

    const missingBankDetails = await request(adminToken, 'admin-csrf', {
      ...matchingIdentity,
      email: 'no-bank@example.test',
    });
    assert.equal(missingBankDetails.status, 404);
    const missingBankDetailsBody = await missingBankDetails.json();
    assert.equal(missingBankDetailsBody.code, 'BANK_DETAILS_NOT_FOUND');
    assert.match(missingBankDetailsBody.message, /no bank details saved/i);

    const wrongRole = await request(adminToken, 'admin-csrf', { ...matchingIdentity, role: 'scorer' });
    assert.equal(wrongRole.status, 404);
    const missingAccountBody = await wrongRole.json();
    assert.equal(missingAccountBody.code, 'USER_NOT_FOUND');
    assert.match(missingAccountBody.message, /No registered account matches/i);
  } finally {
    AuthSession.findOne = originalFindSession;
    User.findById = originalFindById;
    User.findOne = originalFindOne;
    AuditLog.create = originalAuditCreate;
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});
