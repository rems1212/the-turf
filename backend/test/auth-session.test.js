import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { once } from 'node:events';
import mongoose from 'mongoose';
import test from 'node:test';
import { createApp } from '../src/app.js';
import AuthSession from '../src/models/AuthSession.js';
import User from '../src/models/User.js';
import { hashChallengeCode, hashValue } from '../src/utils/authSecurity.js';
import { setEmailTransportFactory } from '../src/utils/email.js';

const withServer = async (callback) => {
  const configuration = Object.fromEntries(
    ['JWT_SECRET', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASSWORD', 'SMTP_FROM', 'EMAIL_TRANSPORT']
      .map((name) => [name, process.env[name]])
  );
  Object.assign(process.env, {
    JWT_SECRET: 'isolated-test-jwt-secret-that-is-at-least-32-bytes',
    SMTP_HOST: 'smtp.test.invalid',
    SMTP_PORT: '465',
    SMTP_SECURE: 'true',
    SMTP_USER: 'test-user',
    SMTP_PASSWORD: 'isolated-test-password',
    SMTP_FROM: 'noreply@example.test',
    EMAIL_TRANSPORT: 'smtp',
  });
  setEmailTransportFactory(() => ({
    sendMail: async () => ({ accepted: ['player@example.test'] }),
  }));
  const server = createApp({ connection: { readyState: 1 } }).listen(0);
  await once(server, 'listening');
  try {
    await callback(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    setEmailTransportFactory();
    Object.entries(configuration).forEach(([name, value]) => {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    });
  }
};

test('verified email and password login establishes a cookie session, /me is private, and writes require CSRF', async () => {
  const oldFindOne = User.findOne;
  const oldFindById = User.findById;
  const oldCreateSession = AuthSession.create;
  const oldFindSession = AuthSession.findOne;
  const oldDeleteSession = AuthSession.deleteOne;
  const userId = new mongoose.Types.ObjectId();
  const user = new User({
    _id: userId,
    fullName: 'Verified Player',
    email: 'player@example.test',
    password: await bcrypt.hash('Long-enough-test-password-123', 4),
    role: 'player',
    emailVerifiedAt: new Date(),
    mfa: { enabled: false },
    profile: { firstName: 'Verified', bankDetails: { accountNumber: '1234567890' } },
  });
  let sessionRecord;
  let revoked = false;

  User.findOne = () => ({ select: async () => user });
  User.findById = () => Object.assign(Promise.resolve(user), { select: async () => user });
  AuthSession.create = async (record) => {
    sessionRecord = { ...record, _id: new mongoose.Types.ObjectId(), save: async () => {} };
    return sessionRecord;
  };
  AuthSession.findOne = () => ({
    select: async () => ({
      ...sessionRecord,
      save: async () => {},
    }),
  });
  AuthSession.deleteOne = async () => {
    revoked = true;
    return { deletedCount: 1 };
  };

  try {
    await withServer(async (baseUrl) => {
      const loginResponse = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'player@example.test',
          password: 'Long-enough-test-password-123',
          role: 'player',
        }),
      });
      assert.equal(loginResponse.status, 200);
      const loginBody = await loginResponse.json();
      assert.equal(loginBody.user.email, 'player@example.test');
      assert.equal(loginBody.mfaRequired, undefined);
      assert.equal(sessionRecord.mfaVerified, false);
      const cookieHeader = loginResponse.headers.get('set-cookie');
      assert.match(cookieHeader, /HttpOnly/i);
      assert.match(cookieHeader, /SameSite=Lax/i);
      const cookie = cookieHeader.match(/turf_session=([^;]+)/)?.[0];
      assert.ok(cookie);
      assert.equal(loginBody.token, undefined);
      assert.equal(typeof loginBody.csrfToken, 'string');

      const meResponse = await fetch(`${baseUrl}/api/auth/me?userId=${new mongoose.Types.ObjectId()}`, {
        headers: { Cookie: cookie },
      });
      assert.equal(meResponse.status, 200);
      const meBody = await meResponse.json();
      assert.equal(meBody.user.email, 'player@example.test');
      assert.equal(meBody.user.profile.bankDetails, undefined);
      assert.equal(meBody.user.password, undefined);
      assert.equal(String(meBody.user.id), String(userId));

      const forbiddenAdminAccess = await fetch(`${baseUrl}/api/admin/summary`, {
        headers: { Cookie: cookie },
      });
      assert.equal(forbiddenAdminAccess.status, 403);

      const blockedWrite = await fetch(`${baseUrl}/api/auth/logout`, {
        method: 'POST',
        headers: { Cookie: cookie },
      });
      assert.equal(blockedWrite.status, 403);

      const logoutResponse = await fetch(`${baseUrl}/api/auth/logout`, {
        method: 'POST',
        headers: { Cookie: cookie, 'X-CSRF-Token': loginBody.csrfToken },
      });
      assert.equal(logoutResponse.status, 204);
      assert.equal(revoked, true);
    });
  } finally {
    User.findOne = oldFindOne;
    User.findById = oldFindById;
    AuthSession.create = oldCreateSession;
    AuthSession.findOne = oldFindSession;
    AuthSession.deleteOne = oldDeleteSession;
  }
});

test('login rejects an unverified account without creating a session', async () => {
  const oldFindOne = User.findOne;
  const oldCreateSession = AuthSession.create;
  const password = 'Long-enough-test-password-123';
  const users = new Map();
  for (const role of ['player', 'turf-owner']) {
    const email = `pending-${role}@example.test`;
    users.set(email, new User({
      fullName: `Pending ${role}`,
      email,
      password: await bcrypt.hash(password, 4),
      role,
    }));
  }
  let sessionsCreated = false;
  User.findOne = ({ email }) => ({ select: async () => users.get(email) });
  AuthSession.create = async () => { sessionsCreated = true; };

  try {
    await withServer(async (baseUrl) => {
      for (const role of ['player', 'turf-owner']) {
        const response = await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: `pending-${role}@example.test`,
            password,
            role,
          }),
        });
        assert.equal(response.status, 403);
        assert.equal((await response.json()).message, 'Verify your email before signing in.');
      }
      assert.equal(sessionsCreated, false);
    });
  } finally {
    User.findOne = oldFindOne;
    AuthSession.create = oldCreateSession;
  }
});

test('disabled accounts cannot sign in', async () => {
  const oldFindOne = User.findOne;
  const user = new User({
    fullName: 'Disabled Player',
    email: 'disabled@example.test',
    password: await bcrypt.hash('Long-enough-test-password-123', 4),
    role: 'player',
    emailVerifiedAt: new Date(),
    active: false,
  });
  User.findOne = () => ({ select: async () => user });

  try {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'disabled@example.test',
          password: 'Long-enough-test-password-123',
        }),
      });
      assert.equal(response.status, 401);
      assert.equal((await response.json()).message, 'Invalid email or password');
    });
  } finally {
    User.findOne = oldFindOne;
  }
});

test('login accepts matching roles, rejects mismatched roles, and logs no credentials', async () => {
  const oldFindOne = User.findOne;
  const oldCreateSession = AuthSession.create;
  const oldConsoleInfo = console.info;
  const roles = ['player', 'turf-owner', 'coach', 'scorer', 'admin'];
  const password = 'Long-enough-test-password-123';
  const users = new Map();
  const queriedEmails = [];
  const logEntries = [];
  const createdSessions = [];

  for (const role of roles) {
    const email = `${role}@example.test`;
    users.set(email, new User({
      _id: new mongoose.Types.ObjectId(),
      fullName: `Verified ${role}`,
      email,
      password: await bcrypt.hash(password, 4),
      role,
      emailVerifiedAt: new Date(),
      mfa: { enabled: true },
    }));
  }

  User.findOne = ({ email }) => {
    queriedEmails.push(email);
    return { select: async () => users.get(email) || null };
  };
  AuthSession.create = async (record) => {
    createdSessions.push(record);
    return record;
  };
  console.info = (message, details) => logEntries.push({ message, details });

  try {
    await withServer(async (baseUrl) => {
      for (const role of roles) {
        const email = `${role}@example.test`;
        const response = await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: ` ${email.toUpperCase()} `,
            password,
            role,
          }),
        });
        assert.equal(response.status, 200, `stored ${role} account should sign in with credentials`);
        const result = await response.json();
        assert.equal(result.user.role, role);
        assert.equal(result.mfaRequired, undefined);
        assert.equal(typeof result.csrfToken, 'string');
        assert.ok(response.headers.get('x-request-id'));
      }
      assert.deepEqual(createdSessions.map((session) => session.mfaVerified), roles.map(() => false));

      const adminAsPlayer = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'admin@example.test',
          password,
          role: 'player',
        }),
      });
      assert.equal(adminAsPlayer.status, 401);
      const adminAsPlayerBody = await adminAsPlayer.json();
      assert.equal(adminAsPlayerBody.code, 'ACCOUNT_TYPE_MISMATCH');
      assert.match(adminAsPlayerBody.message, /account type used when this account was created/);

      const playerAsTurfOwner = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'player@example.test',
          password,
          role: 'turf-owner',
        }),
      });
      assert.equal(playerAsTurfOwner.status, 401);
      const playerAsTurfOwnerBody = await playerAsTurfOwner.json();
      assert.equal(playerAsTurfOwnerBody.code, 'ACCOUNT_TYPE_MISMATCH');
      assert.match(playerAsTurfOwnerBody.message, /account type used when this account was created/);

      const playerAsAdmin = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'player@example.test',
          password,
          role: 'admin',
        }),
      });
      assert.equal(playerAsAdmin.status, 401);
      const playerAsAdminBody = await playerAsAdmin.json();
      assert.equal(playerAsAdminBody.code, 'ACCOUNT_TYPE_MISMATCH');
      assert.match(playerAsAdminBody.message, /account type used when this account was created/);

      const incorrectTurfOwnerPassword = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'turf-owner@example.test',
          password: 'Incorrect-test-password',
          role: 'turf-owner',
        }),
      });
      assert.equal(incorrectTurfOwnerPassword.status, 401);
      assert.equal((await incorrectTurfOwnerPassword.json()).message, 'Invalid email or password');

      const unknownTurfOwner = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'unknown-turf-owner@example.test',
          password,
          role: 'turf-owner',
        }),
      });
      assert.equal(unknownTurfOwner.status, 401);
      assert.equal((await unknownTurfOwner.json()).message, 'Invalid email or password');
    });

    assert.deepEqual(queriedEmails.slice(0, roles.length), roles.map((role) => `${role}@example.test`));
    assert.ok(logEntries.some(({ details }) => details.reason === 'account_type_mismatch'));
    const serializedLogs = JSON.stringify(logEntries);
    assert.equal(serializedLogs.includes(password), false);
    assert.equal(serializedLogs.includes('admin@example.test'), false);
  } finally {
    User.findOne = oldFindOne;
    AuthSession.create = oldCreateSession;
    console.info = oldConsoleInfo;
  }
});
