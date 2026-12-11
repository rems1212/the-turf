import assert from 'node:assert/strict';
import { once } from 'node:events';
import mongoose from 'mongoose';
import test from 'node:test';
import { createApp } from '../src/app.js';
import AuthChallenge from '../src/models/AuthChallenge.js';
import AuthSession from '../src/models/AuthSession.js';
import Turf from '../src/models/Turf.js';
import User from '../src/models/User.js';
import { hashChallengeCode } from '../src/utils/authSecurity.js';
import { setEmailTransportFactory } from '../src/utils/email.js';

const emailConfigurationVariables = [
  'SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASSWORD', 'SMTP_FROM', 'EMAIL_TRANSPORT',
];

const withServer = async (callback) => {
  const previousEmailConfiguration = Object.fromEntries(
    emailConfigurationVariables.map((name) => [name, process.env[name]])
  );
  Object.assign(process.env, {
    SMTP_HOST: 'smtp.test.invalid',
    SMTP_PORT: '587',
    SMTP_SECURE: 'false',
    SMTP_USER: 'test-user',
    SMTP_PASSWORD: 'isolated-test-password',
    SMTP_FROM: 'noreply@example.test',
    EMAIL_TRANSPORT: 'smtp',
  });
  const sentEmails = [];
  setEmailTransportFactory(() => ({
    sendMail: async (message) => {
      sentEmails.push(message);
      return { accepted: [message.to], rejected: [] };
    },
  }));
  const server = createApp({ connection: { readyState: 1 } }).listen(0);
  try {
    await once(server, 'listening');
    await callback(`http://127.0.0.1:${server.address().port}`, sentEmails);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    setEmailTransportFactory();
    emailConfigurationVariables.forEach((name) => {
      const value = previousEmailConfiguration[name];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    });
  }
};

const withJwtSecret = async (callback) => {
  const previous = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'isolated-test-jwt-secret-that-is-at-least-32-bytes';
  try {
    await callback();
  } finally {
    if (previous === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previous;
  }
};

test('valid email OTP verifies the account without automatically creating a login session', async () => {
  await withJwtSecret(async () => {
    const oldUserFindOne = User.findOne;
    const oldUserFindOneAndUpdate = User.findOneAndUpdate;
    const oldChallengeFindOne = AuthChallenge.findOne;
    const oldChallengeFindOneAndUpdate = AuthChallenge.findOneAndUpdate;
    const oldChallengeUpdateMany = AuthChallenge.updateMany;
    const oldTurfUpdateMany = Turf.updateMany;
    const oldSessionCreate = AuthSession.create;
    let sessionCreated = false;
    let verificationUpdateMatched = false;
    let verificationUpdates = 0;
    let consumed = false;
    const user = {
      _id: new mongoose.Types.ObjectId(),
      fullName: 'Alex Player',
      email: 'player@example.test',
      role: 'player',
      active: true,
      emailVerifiedAt: null,
    };
    const challenge = {
      _id: new mongoose.Types.ObjectId(),
      user: user._id,
      codeHash: hashChallengeCode('123456'),
      expiresAt: new Date(Date.now() + 10 * 60 * 1000),
      attempts: 0,
      consumedAt: null,
    };

    User.findOne = async () => user;
    User.findOneAndUpdate = async (filter, update) => {
      assert.equal(String(filter._id), String(user._id));
      assert.equal(filter.active, true);
      assert.equal(filter.emailVerifiedAt, null);
      assert.ok(update.$set.emailVerifiedAt instanceof Date);
      user.emailVerifiedAt = update.$set.emailVerifiedAt;
      verificationUpdateMatched = true;
      verificationUpdates += 1;
      return user;
    };
    AuthChallenge.findOne = () => ({
      select() { return this; },
      sort: async () => (challenge.consumedAt ? null : challenge),
    });
    AuthChallenge.findOneAndUpdate = async () => {
      challenge.consumedAt = new Date();
      consumed = true;
      return challenge;
    };
    AuthChallenge.updateMany = async () => ({ modifiedCount: 0 });
    Turf.updateMany = async () => ({ modifiedCount: 0 });
    AuthSession.create = async () => { sessionCreated = true; };

    try {
      await withServer(async (baseUrl, sentEmails) => {
        const response = await fetch(`${baseUrl}/api/auth/verify-email`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'player@example.test', code: '123456' }),
        });
        assert.equal(response.status, 200);
        const responseBody = await response.json();
        assert.match(responseBody.message, /email verified/i);
        assert.equal(responseBody.welcomeEmailSent, true);
        assert.equal(sentEmails.length, 1);
        assert.equal(sentEmails[0].to, user.email);
        assert.deepEqual(sentEmails[0].from, {
          name: 'CLIFT | SPORTS TOURNAMENT PLATFORM',
          address: 'noreply@example.test',
        });
        assert.equal(sentEmails[0].subject, 'Welcome to CLIFT!');
        assert.match(sentEmails[0].text, /Hi Alex,/);
        assert.match(sentEmails[0].text, /Player account/);
        assert.match(sentEmails[0].html, /WELCOME TO CLIFT!/i);
        assert.equal(sentEmails[0].attachments[0].cid, 'clift-logo');
        assert.equal(verificationUpdateMatched, true);
        assert.ok(user.emailVerifiedAt instanceof Date);
        assert.equal(consumed, true);
        assert.equal(sessionCreated, false);
        assert.equal(response.headers.get('set-cookie'), null);

        const reusedCodeResponse = await fetch(`${baseUrl}/api/auth/verify-email`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'player@example.test', code: '123456' }),
        });
        assert.equal(reusedCodeResponse.status, 400);
        assert.equal(verificationUpdates, 1);
        assert.equal(sentEmails.length, 1);
      });
    } finally {
      User.findOne = oldUserFindOne;
      User.findOneAndUpdate = oldUserFindOneAndUpdate;
      AuthChallenge.findOne = oldChallengeFindOne;
      AuthChallenge.findOneAndUpdate = oldChallengeFindOneAndUpdate;
      AuthChallenge.updateMany = oldChallengeUpdateMany;
      Turf.updateMany = oldTurfUpdateMany;
      AuthSession.create = oldSessionCreate;
    }
  });
});

test('valid Turf Owner verification persists the account before activating its linked turf', async () => withJwtSecret(async () => {
  const oldUserFindOne = User.findOne;
  const oldUserFindOneAndUpdate = User.findOneAndUpdate;
  const oldChallengeFindOne = AuthChallenge.findOne;
  const oldChallengeFindOneAndUpdate = AuthChallenge.findOneAndUpdate;
  const oldTurfUpdateMany = Turf.updateMany;
  const user = {
    _id: new mongoose.Types.ObjectId(),
    fullName: 'Taylor Turf',
    email: 'owner@example.test',
    role: 'turf-owner',
    active: true,
    emailVerifiedAt: null,
  };
  const challenge = {
    _id: new mongoose.Types.ObjectId(),
    user: user._id,
    codeHash: hashChallengeCode('123456'),
    expiresAt: new Date(Date.now() + 10 * 60 * 1000),
    attempts: 0,
    consumedAt: null,
  };
  let activatedOwnerId;

  User.findOne = async ({ email }) => {
    assert.equal(email, 'owner@example.test');
    return user;
  };
  User.findOneAndUpdate = async (filter, update) => {
    assert.equal(String(filter._id), String(challenge.user));
    assert.equal(filter.active, true);
    assert.equal(filter.emailVerifiedAt, null);
    user.emailVerifiedAt = update.$set.emailVerifiedAt;
    return user;
  };
  AuthChallenge.findOne = () => ({
    select() { return this; },
    sort: async () => challenge,
  });
  AuthChallenge.findOneAndUpdate = async () => {
    challenge.consumedAt = new Date();
    return challenge;
  };
  Turf.updateMany = async (filter, update) => {
    activatedOwnerId = filter.owner;
    assert.equal(update.$set.status, 'active');
    return { matchedCount: 1, modifiedCount: 1 };
  };

  try {
    await withServer(async (baseUrl, sentEmails) => {
      const response = await fetch(`${baseUrl}/api/auth/verify-email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: ' OWNER@EXAMPLE.TEST ', code: '123456' }),
      });
      const responseBody = await response.json();
      assert.equal(response.status, 200, JSON.stringify(responseBody));
      assert.match(responseBody.message, /email verified/i);
      assert.equal(responseBody.welcomeEmailSent, true);
      assert.ok(user.emailVerifiedAt instanceof Date);
      assert.equal(String(activatedOwnerId), String(user._id));
      assert.equal(sentEmails.length, 1);
      assert.equal(sentEmails[0].to, user.email);
      assert.match(sentEmails[0].text, /Your email address has been verified for your Turf Owner account/);
    });
  } finally {
    User.findOne = oldUserFindOne;
    User.findOneAndUpdate = oldUserFindOneAndUpdate;
    AuthChallenge.findOne = oldChallengeFindOne;
    AuthChallenge.findOneAndUpdate = oldChallengeFindOneAndUpdate;
    Turf.updateMany = oldTurfUpdateMany;
  }
}));

test('verification does not report success when the account update matches no user', async () => withJwtSecret(async () => {
  const oldUserFindOne = User.findOne;
  const oldUserFindOneAndUpdate = User.findOneAndUpdate;
  const oldChallengeFindOne = AuthChallenge.findOne;
  const oldChallengeFindOneAndUpdate = AuthChallenge.findOneAndUpdate;
  const oldTurfUpdateMany = Turf.updateMany;
  const user = { _id: new mongoose.Types.ObjectId(), active: true, emailVerifiedAt: null };
  const challenge = {
    _id: new mongoose.Types.ObjectId(),
    user: user._id,
    codeHash: hashChallengeCode('123456'),
    expiresAt: new Date(Date.now() + 10 * 60 * 1000),
    attempts: 0,
    consumedAt: null,
  };
  let turfWasActivated = false;
  User.findOne = async () => user;
  User.findOneAndUpdate = async () => null;
  AuthChallenge.findOne = () => ({
    select() { return this; },
    sort: async () => challenge,
  });
  AuthChallenge.findOneAndUpdate = async () => {
    challenge.consumedAt = new Date();
    return challenge;
  };
  Turf.updateMany = async () => { turfWasActivated = true; };

  try {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/auth/verify-email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'player@example.test', code: '123456' }),
      });
      const responseBody = await response.json();
      assert.equal(response.status, 400, JSON.stringify(responseBody));
      assert.equal(turfWasActivated, false);
    });
  } finally {
    User.findOne = oldUserFindOne;
    User.findOneAndUpdate = oldUserFindOneAndUpdate;
    AuthChallenge.findOne = oldChallengeFindOne;
    AuthChallenge.findOneAndUpdate = oldChallengeFindOneAndUpdate;
    Turf.updateMany = oldTurfUpdateMany;
  }
}));

test('email OTP attempts are capped and an expired code cannot be consumed', async () => {
  await withJwtSecret(async () => {
    const oldUserFindOne = User.findOne;
    const oldChallengeFindOne = AuthChallenge.findOne;
    const oldChallengeFindOneAndUpdate = AuthChallenge.findOneAndUpdate;
    const oldChallengeUpdateOne = AuthChallenge.updateOne;
    const oldUserFindById = User.findById;
    const user = { _id: new mongoose.Types.ObjectId(), active: true, emailVerifiedAt: null };
    const challenge = {
      _id: new mongoose.Types.ObjectId(),
      user: user._id,
      codeHash: hashChallengeCode('123456'),
      expiresAt: new Date(Date.now() + 10 * 60 * 1000),
      attempts: 0,
      consumedAt: null,
    };
    let attemptUpdates = 0;
    let userLoads = 0;
    let expiredChallenge = false;

    User.findOne = async () => user;
    User.findById = async () => {
      userLoads += 1;
      return user;
    };
    AuthChallenge.findOne = () => ({
      select() { return this; },
      sort: async () => (expiredChallenge
        || challenge.consumedAt
        || challenge.expiresAt <= new Date()
        ? null
        : challenge),
    });
    AuthChallenge.findOneAndUpdate = (filter, update) => ({
      select: async () => {
        assert.ok(filter.attempts.$lt <= 5);
        assert.equal(update.$inc.attempts, 1);
        challenge.attempts += 1;
        attemptUpdates += 1;
        return challenge;
      },
    });
    AuthChallenge.updateOne = async () => {
      challenge.consumedAt = new Date();
      return { modifiedCount: 1 };
    };

    try {
      await withServer(async (baseUrl) => {
        for (let attempt = 0; attempt < 5; attempt += 1) {
          const response = await fetch(`${baseUrl}/api/auth/verify-email`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: 'player@example.test', code: '000000' }),
          });
          assert.equal(response.status, 400);
        }
        assert.equal(challenge.attempts, 5);
        assert.ok(challenge.consumedAt instanceof Date);

        const responseAfterLimit = await fetch(`${baseUrl}/api/auth/verify-email`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'player@example.test', code: '123456' }),
        });
        assert.equal(responseAfterLimit.status, 400);
        assert.equal(attemptUpdates, 5);
        assert.equal(userLoads, 0);

        challenge.consumedAt = null;
        challenge.attempts = 0;
        challenge.expiresAt = new Date(Date.now() - 1000);
        expiredChallenge = true;
        const expiredResponse = await fetch(`${baseUrl}/api/auth/verify-email`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'player@example.test', code: '123456' }),
        });
        assert.equal(expiredResponse.status, 400);
        assert.equal(attemptUpdates, 5);
        assert.equal(userLoads, 0);
      });
    } finally {
      User.findOne = oldUserFindOne;
      User.findById = oldUserFindById;
      AuthChallenge.findOne = oldChallengeFindOne;
      AuthChallenge.findOneAndUpdate = oldChallengeFindOneAndUpdate;
      AuthChallenge.updateOne = oldChallengeUpdateOne;
    }
  });
});
