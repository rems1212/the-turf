import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../src/app.js';
import AuthChallenge from '../src/models/AuthChallenge.js';
import User from '../src/models/User.js';
import {
  assertEmailConfigured,
  sendAuthEmail,
  setResendFetch,
  setEmailTransportFactory,
} from '../src/utils/email.js';

const testConfigurationVariables = [
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_SECURE',
  'SMTP_USER',
  'SMTP_PASSWORD',
  'SMTP_FROM',
  'EMAIL_TRANSPORT',
  'JWT_SECRET',
];

const withSmtpConfiguration = async (callback) => {
  const previous = Object.fromEntries(testConfigurationVariables.map((name) => [name, process.env[name]]));
  Object.assign(process.env, {
    SMTP_HOST: 'smtp.resend.com',
    SMTP_PORT: '465',
    SMTP_SECURE: 'true',
    SMTP_USER: 'resend',
    SMTP_PASSWORD: 'isolated-test-api-key',
    SMTP_FROM: 'noreply@example.test',
    EMAIL_TRANSPORT: 'smtp',
    JWT_SECRET: 'isolated-test-jwt-secret-that-is-at-least-32-bytes',
  });
  try {
    await callback();
  } finally {
    testConfigurationVariables.forEach((name) => {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    });
    setEmailTransportFactory();
    setResendFetch();
  }
};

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

test('missing SMTP configuration fails clearly without inspecting an account', () => {
  const original = Object.fromEntries(testConfigurationVariables.map((name) => [name, process.env[name]]));
  ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASSWORD'].forEach((name) => { delete process.env[name]; });
  try {
    assert.throws(
      assertEmailConfigured,
      (error) => error.status === 503
        && error.publicMessage.includes('SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD')
    );
  } finally {
    testConfigurationVariables.forEach((name) => {
      if (original[name] === undefined) delete process.env[name];
      else process.env[name] = original[name];
    });
  }
});

test('registration does not query account existence while SMTP is unavailable', async () => {
  const original = Object.fromEntries(testConfigurationVariables.map((name) => [name, process.env[name]]));
  const originalFindOne = User.findOne;
  let existenceWasQueried = false;
  ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASSWORD'].forEach((name) => { delete process.env[name]; });
  User.findOne = async () => {
    existenceWasQueried = true;
    throw new Error('Registration should require SMTP before checking duplicates.');
  };

  try {
    await withServer(async (baseUrl) => {
      const responses = await Promise.all(['first@example.test', 'second@example.test'].map((email) => (
        fetch(`${baseUrl}/api/auth/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fullName: 'Test Player',
            email,
            password: 'Test123!',
            role: 'player',
          }),
        })
      )));
      assert.deepEqual(responses.map((response) => response.status), [503, 503]);
      const bodies = await Promise.all(responses.map((response) => response.json()));
      assert.equal(bodies[0].message, bodies[1].message);
      assert.equal(existenceWasQueried, false);
    });
  } finally {
    User.findOne = originalFindOne;
    testConfigurationVariables.forEach((name) => {
      if (original[name] === undefined) delete process.env[name];
      else process.env[name] = original[name];
    });
  }
});

test('public registration rejects the admin role before looking up an account', async () => {
  const originalFindOne = User.findOne;
  User.findOne = async () => {
    throw new Error('Admin registration must be rejected before account lookup.');
  };
  try {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Unauthorized Admin',
          email: 'admin@example.test',
          password: 'Long-enough-test-password-123',
          role: 'admin',
        }),
      });
      assert.equal(response.status, 400);
      assert.match((await response.json()).message, /unsupported account type/i);
    });
  } finally {
    User.findOne = originalFindOne;
  }
});

test('turf-owner registration validates required details before database or email access', async () => {
  const originalFindOne = User.findOne;
  let accountWasQueried = false;
  User.findOne = async () => {
    accountWasQueried = true;
    throw new Error('Invalid registration must be rejected before account lookup.');
  };

  try {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/auth/register/turf-owner`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ownerName: 'Test Owner',
          ownerEmail: 'owner@example.test',
          ownerMobile: '123',
          password: 'Long-enough-test-password-123',
          ownerHouse: '12',
          ownerStreet: 'Test Street',
          ownerCity: 'Vadodara',
          ownerState: 'Gujarat',
          ownerPincode: '390001',
          turfName: 'Test Turf',
          turfDescription: 'A test sports venue',
          turfType: 'Football',
          sports: ['Football'],
          openingHours: { Monday: { open: true, from: '09:00', to: '17:00' } },
          turfHouse: 'Plot 2',
          turfStreet: 'Test Road',
          turfCity: 'Vadodara',
          turfState: 'Gujarat',
          turfPincode: '390001',
          profilePhoto: 'data:image/jpeg;base64,AA==',
          turfImages: ['data:image/jpeg;base64,AA=='],
          primaryImage: 'data:image/jpeg;base64,AA==',
        }),
      });
      assert.equal(response.status, 400);
      assert.match((await response.json()).message, /valid 10-digit mobile/i);
      assert.equal(accountWasQueried, false);
    });
  } finally {
    User.findOne = originalFindOne;
  }
});

test('SMTP settings are passed to Nodemailer and provider failures are classified safely', async () => {
  await withSmtpConfiguration(async () => {
    let smtpOptions;
    let message;
    setEmailTransportFactory((options) => {
      smtpOptions = options;
      return {
        sendMail: async (outgoingMessage) => {
          message = outgoingMessage;
          throw Object.assign(new Error('private provider response'), {
            code: 'EAUTH',
            responseCode: 535,
          });
        },
      };
    });

    await assert.rejects(
      sendAuthEmail({
        to: 'player@example.test',
        subject: 'Verify',
        text: 'Test code',
        attachments: [{
          filename: 'clift-logo.png',
          content: Buffer.from('logo-bytes'),
          contentType: 'image/png',
          contentDisposition: 'inline',
          cid: 'clift-logo',
        }],
      }),
      (error) => error.status === 503
        && error.emailFailureCode === 'SMTP_AUTHENTICATION'
        && error.publicMessage.includes('SMTP_USER and SMTP_PASSWORD')
        && !error.message.includes('private provider response')
        && !error.message.includes('isolated-test-api-key')
    );
    assert.deepEqual(smtpOptions, {
      host: 'smtp.resend.com',
      port: 465,
      secure: true,
      requireTLS: false,
      connectionTimeout: 8000,
      greetingTimeout: 8000,
      socketTimeout: 12000,
      auth: { user: 'resend', pass: 'isolated-test-api-key' },
    });
    assert.deepEqual(message.from, {
      name: 'CLIFT | SPORTS TOURNAMENT PLATFORM',
      address: 'noreply@example.test',
    });
    assert.equal(message.to, 'player@example.test');
    assert.equal(message.attachments[0].filename, 'clift-logo.png');
    assert.equal(message.attachments[0].content.toString(), 'logo-bytes');
    assert.equal(message.attachments[0].contentType, 'image/png');
    assert.equal(message.attachments[0].contentDisposition, 'inline');
    assert.equal(message.attachments[0].cid, 'clift-logo');
  });
});

test('port 587 requires STARTTLS while keeping the Resend SMTP credentials private', async () => {
  await withSmtpConfiguration(async () => {
    process.env.SMTP_PORT = '587';
    process.env.SMTP_SECURE = 'false';
    let smtpOptions;
    setEmailTransportFactory((options) => {
      smtpOptions = options;
      return { sendMail: async () => ({ accepted: ['player@example.test'], rejected: [] }) };
    });

    await sendAuthEmail({ to: 'player@example.test', subject: 'Verify', text: 'Test code' });

    assert.equal(smtpOptions.host, 'smtp.resend.com');
    assert.equal(smtpOptions.port, 587);
    assert.equal(smtpOptions.secure, false);
    assert.equal(smtpOptions.requireTLS, true);
    assert.deepEqual(smtpOptions.auth, { user: 'resend', pass: 'isolated-test-api-key' });
  });
});

test('Resend SMTP rejects unsafe TLS, port, or username combinations', async () => {
  await withSmtpConfiguration(async () => {
    const invalidConfigurations = [
      { SMTP_PORT: '465', SMTP_SECURE: 'false', SMTP_USER: 'resend' },
      { SMTP_PORT: '587', SMTP_SECURE: 'true', SMTP_USER: 'resend' },
      { SMTP_PORT: '2525', SMTP_SECURE: 'true', SMTP_USER: 'resend' },
      { SMTP_PORT: '465', SMTP_SECURE: 'true', SMTP_USER: 'not-resend' },
    ];

    for (const configuration of invalidConfigurations) {
      Object.assign(process.env, configuration);
      assert.throws(assertEmailConfigured, (error) => (
        error.status === 503
        && (error.publicMessage.includes('Resend SMTP') || error.publicMessage.includes('SMTP_SECURE'))
      ));
    }
  });
});

test('Resend uses its HTTPS API by default and succeeds only with a provider message ID', async () => {
  await withSmtpConfiguration(async () => {
    delete process.env.EMAIL_TRANSPORT;
    let request;
    setResendFetch(async (url, options) => {
      request = { url, options };
      return new Response(JSON.stringify({ id: 'resend-message-id' }), { status: 200 });
    });

    await sendAuthEmail({
      to: 'player@example.test',
      subject: 'Verify account',
      text: 'Your one-time code is 123456',
      html: '<p>Your one-time code is 123456</p>',
      attachments: [{
        filename: 'clift-logo.png',
        content: Buffer.from('logo-bytes'),
        contentType: 'image/png',
        cid: 'clift-logo',
      }],
    });

    assert.equal(request.url, 'https://api.resend.com/emails');
    assert.equal(request.options.method, 'POST');
    assert.equal(request.options.headers.Authorization, 'Bearer isolated-test-api-key');
    assert.equal(request.options.headers['Content-Type'], 'application/json');
    assert.deepEqual(JSON.parse(request.options.body), {
      from: 'CLIFT | SPORTS TOURNAMENT PLATFORM <noreply@example.test>',
      to: 'player@example.test',
      subject: 'Verify account',
      text: 'Your one-time code is 123456',
      html: '<p>Your one-time code is 123456</p>',
      attachments: [{
        content: Buffer.from('logo-bytes').toString('base64'),
        filename: 'clift-logo.png',
        content_type: 'image/png',
        content_id: 'clift-logo',
      }],
    });
    assert.ok(request.options.signal instanceof AbortSignal);
    assert.equal(request.options.signal.aborted, false);
  });
});

test('Resend API errors are structured and redact credentials, addresses, OTPs, and tokens', async () => {
  await withSmtpConfiguration(async () => {
    delete process.env.EMAIL_TRANSPORT;
    setResendFetch(async () => new Response(JSON.stringify({
      name: 'validation_error',
      message: 'Key isolated-test-api-key rejected player@example.test, code 123456, token opaque-token-value-that-must-not-leak',
    }), { status: 401 }));

    await assert.rejects(
      sendAuthEmail({
        to: 'player@example.test',
        subject: 'Verify account',
        text: 'Your one-time code is 123456',
      }),
      (error) => error.status === 503
        && error.emailFailureCode === 'RESEND_AUTHENTICATION'
        && error.responseCode === 401
        && error.providerCommand === 'HTTPS POST /emails'
        && error.providerCode === 'VALIDATION_ERROR'
        && error.providerMessage.includes('[REDACTED]')
        && error.providerMessage.includes('[REDACTED_EMAIL]')
        && error.providerMessage.includes('[REDACTED_OTP]')
        && error.providerMessage.includes('[REDACTED_TOKEN]')
        && !/isolated-test-api-key|player@example\.test|123456|opaque-token-value/.test(error.providerMessage)
        && !/isolated-test-api-key|player@example\.test|123456|opaque-token-value/.test(error.message)
    );
  });
});

test('Resend classifies a provider validation error for an invalid API key', async () => {
  await withSmtpConfiguration(async () => {
    delete process.env.EMAIL_TRANSPORT;
    setResendFetch(async () => new Response(JSON.stringify({
      name: 'validation_error',
      message: 'API key is invalid or missing',
    }), { status: 400 }));

    await assert.rejects(
      sendAuthEmail({ to: 'player@example.test', subject: 'Verify', text: 'Test code' }),
      (error) => error.emailFailureCode === 'RESEND_AUTHENTICATION'
        && error.responseCode === 400
        && error.publicMessage.includes('rejected the API key')
    );
  });
});

test('SMTP connection, sender, recipient, and rate-limit failures have distinct safe messages', async () => {
  await withSmtpConfiguration(async () => {
    const failures = [
      {
        error: {
          code: 'ESOCKET',
          command: 'CONN',
          message: 'Socket failed for player@example.test with isolated-test-api-key, OTP 123456, and opaque-token-value-that-must-not-leak',
          responseCode: 503,
        },
        failureCode: 'SMTP_CONNECTION',
        message: /could not connect/i,
      },
      {
        error: { code: 'EENVELOPE', command: 'MAIL FROM', responseCode: 550 },
        failureCode: 'SMTP_SENDER_REJECTED',
        message: /rejected the sender/i,
      },
      {
        error: { code: 'EENVELOPE', command: 'RCPT TO', responseCode: 550 },
        failureCode: 'SMTP_ADDRESS_REJECTED',
        message: /rejected an email address/i,
      },
      {
        error: { code: 'ERATELIMIT', responseCode: 429 },
        failureCode: 'SMTP_RATE_LIMITED',
        message: /rate limiting/i,
      },
    ];

    for (const failure of failures) {
      setEmailTransportFactory(() => ({
        sendMail: async () => {
          throw Object.assign(new Error(failure.error.message || 'private SMTP response'), failure.error);
        },
      }));
      await assert.rejects(
        sendAuthEmail({ to: 'player@example.test', subject: 'Verify', text: 'Test code' }),
        (error) => error.emailFailureCode === failure.failureCode
          && failure.message.test(error.publicMessage)
          && !error.message.includes('private SMTP response')
          && (failure.failureCode !== 'SMTP_CONNECTION'
            || (error.providerCode === 'ESOCKET'
              && error.providerCommand === 'CONN'
              && error.providerMessage.includes('[REDACTED]')
              && error.providerMessage.includes('[REDACTED_EMAIL]')
              && error.providerMessage.includes('[REDACTED_OTP]')
              && error.providerMessage.includes('[REDACTED_TOKEN]')
              && !error.providerMessage.includes('isolated-test-api-key')
              && !error.providerMessage.includes('player@example.test')
              && !error.providerMessage.includes('123456')
              && !error.providerMessage.includes('opaque-token-value-that-must-not-leak')
              && error.responseCode === 503))
      );
    }
  });
});

test('verification resend preserves the previous code on SMTP failure and reserves one concurrent delivery', async () => {
  await withSmtpConfiguration(async () => {
    const originals = {
      userFindOne: User.findOne,
      userFindOneAndUpdate: User.findOneAndUpdate,
      userUpdateOne: User.updateOne,
      challengeFindOne: AuthChallenge.findOne,
      challengeCreate: AuthChallenge.create,
      challengeDeleteOne: AuthChallenge.deleteOne,
      challengeUpdateMany: AuthChallenge.updateMany,
    };
    const originalConsoleError = console.error;
    const deliveryLogs = [];
    console.error = (...args) => deliveryLogs.push(args);
    const account = {
      _id: 'pending-account',
      email: 'pending@example.test',
      active: true,
      emailVerifiedAt: null,
    };
    const previousChallenge = {
      _id: 'previous-challenge',
      createdAt: new Date(Date.now() - 2 * 60 * 1000),
      consumedAt: null,
    };
    let challengeNumber = 0;
    let deletedChallenges = 0;
    let sentMessages = 0;
    let failDelivery = true;

    User.findOne = async () => account;
    User.findOneAndUpdate = async (_filter, update) => {
      const reservation = account.emailVerificationLastSentAt;
      if (reservation && Date.now() - reservation.getTime() < 60 * 1000) return null;
      account.emailVerificationLastSentAt = update.$set.emailVerificationLastSentAt;
      return account;
    };
    User.updateOne = async (filter) => {
      if (account.emailVerificationLastSentAt?.getTime() === filter.emailVerificationLastSentAt.getTime()) {
        delete account.emailVerificationLastSentAt;
      }
      return { modifiedCount: 1 };
    };
    AuthChallenge.findOne = () => ({ sort: async () => previousChallenge });
    AuthChallenge.create = async (details) => ({
      ...details,
      _id: `challenge-${++challengeNumber}`,
      consumedAt: null,
    });
    AuthChallenge.deleteOne = async () => {
      deletedChallenges += 1;
      return { deletedCount: 1 };
    };
    AuthChallenge.updateMany = async () => {
      previousChallenge.consumedAt = new Date();
      return { modifiedCount: 1 };
    };
    setEmailTransportFactory(() => ({
      sendMail: async (message) => {
        sentMessages += 1;
        if (failDelivery) {
          throw Object.assign(new Error('SMTP connection failed'), {
            code: 'ESOCKET',
            command: 'CONN',
            responseCode: 503,
          });
        }
        return { accepted: [message.to], rejected: [] };
      },
    }));

    const resend = (baseUrl) => fetch(`${baseUrl}/api/auth/resend-verification`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: account.email }),
    });

    try {
      await withServer(async (baseUrl) => {
        const failedDelivery = await resend(baseUrl);
        assert.equal(failedDelivery.status, 503);
        assert.equal(previousChallenge.consumedAt, null);
        assert.equal(account.emailVerificationLastSentAt, undefined);
        assert.equal(deletedChallenges, 1);

        failDelivery = false;
        const retryResponses = await Promise.all([resend(baseUrl), resend(baseUrl)]);
        assert.deepEqual(retryResponses.map((response) => response.status), [202, 202]);
        assert.equal(sentMessages, 2);
        assert.ok(previousChallenge.consumedAt instanceof Date);
        assert.ok(account.emailVerificationLastSentAt instanceof Date);
      });
    } finally {
      User.findOne = originals.userFindOne;
      User.findOneAndUpdate = originals.userFindOneAndUpdate;
      User.updateOne = originals.userUpdateOne;
      AuthChallenge.findOne = originals.challengeFindOne;
      AuthChallenge.create = originals.challengeCreate;
      AuthChallenge.deleteOne = originals.challengeDeleteOne;
      AuthChallenge.updateMany = originals.challengeUpdateMany;
      console.error = originalConsoleError;
    }
    assert.equal(deliveryLogs[0][0], 'Authentication email delivery failed:');
  });
});

test('email send succeeds only after the transport confirms message acceptance', async () => {
  await withSmtpConfiguration(async () => {
    setEmailTransportFactory(() => ({
      sendMail: async () => ({ accepted: ['player@example.test'], rejected: [] }),
    }));
    await assert.doesNotReject(
      sendAuthEmail({ to: 'player@example.test', subject: 'Verify', text: 'Test code' })
    );

    setEmailTransportFactory(() => ({
      sendMail: async () => ({ accepted: [], rejected: ['player@example.test'] }),
    }));
    await assert.rejects(
      sendAuthEmail({ to: 'player@example.test', subject: 'Verify', text: 'Test code' }),
      (error) => error.emailFailureCode === 'SMTP_ADDRESS_REJECTED'
    );
  });
});

test('registration retries email for its existing unverified account after a delivery failure', async () => {
  await withSmtpConfiguration(async () => {
    const originals = {
      userFindOne: User.findOne,
      userFindOneAndUpdate: User.findOneAndUpdate,
      userUpdateOne: User.updateOne,
      userCreate: User.create,
      challengeFindOne: AuthChallenge.findOne,
      challengeUpdateMany: AuthChallenge.updateMany,
      challengeCreate: AuthChallenge.create,
      challengeDeleteOne: AuthChallenge.deleteOne,
    };
    let account;
    let createdAccounts = 0;
    let deletedChallenges = 0;
    let failDelivery = true;
    let acceptedMessage;
    const originalConsoleError = console.error;
    const deliveryLogs = [];
    console.error = (...args) => deliveryLogs.push(args);

    User.findOne = async ({ email }) => (account?.email === email ? account : null);
    User.findOneAndUpdate = async (_filter, update) => {
      if (account.emailVerificationLastSentAt
        && Date.now() - account.emailVerificationLastSentAt.getTime() < 60 * 1000) return null;
      account.emailVerificationLastSentAt = update.$set.emailVerificationLastSentAt;
      return account;
    };
    User.updateOne = async (filter) => {
      if (account.emailVerificationLastSentAt?.getTime() === filter.emailVerificationLastSentAt.getTime()) {
        delete account.emailVerificationLastSentAt;
      }
      return { modifiedCount: 1 };
    };
    User.create = async (details) => {
      createdAccounts += 1;
      account = {
        ...details,
        _id: 'isolated-unverified-account',
        active: true,
        emailVerifiedAt: null,
      };
      return account;
    };
    AuthChallenge.findOne = () => ({ sort: async () => null });
    AuthChallenge.updateMany = async () => ({ modifiedCount: 0 });
    AuthChallenge.create = async (details) => ({ ...details, _id: 'isolated-challenge' });
    AuthChallenge.deleteOne = async () => {
      deletedChallenges += 1;
      return { deletedCount: 1 };
    };

    try {
      await withServer(async (baseUrl) => {
        const register = () => fetch(`${baseUrl}/api/auth/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fullName: 'Test Player',
            email: 'player@example.test',
            password: 'Test123!',
            role: 'player',
          }),
        });

        setEmailTransportFactory(() => ({
          sendMail: async () => {
            if (failDelivery) {
              throw Object.assign(new Error('SMTP auth failed for player@example.test with isolated-test-api-key OTP 123456 opaque-token-value-that-must-not-leak'), {
                code: 'EAUTH',
                command: 'AUTH PLAIN',
                responseCode: 535,
              });
            }
            acceptedMessage = true;
            return { accepted: ['player@example.test'], rejected: [] };
          },
        }));
        const firstResponse = await register();
        assert.equal(firstResponse.status, 503);
        const failureBody = await firstResponse.json();
        assert.match(failureBody.message, /provider rejected SMTP authentication/i);
        assert.equal(failureBody.code, 'SMTP_AUTHENTICATION');
        assert.ok(failureBody.requestId);
        assert.equal(firstResponse.headers.get('x-request-id'), failureBody.requestId);
        const deliveryLog = deliveryLogs.find(([message]) => message === 'Authentication email delivery failed:');
        assert.ok(deliveryLog);
        assert.equal(deliveryLog[1].requestId, failureBody.requestId);
        assert.equal(deliveryLog[1].providerCode, 'EAUTH');
        assert.equal(deliveryLog[1].providerCommand, 'AUTH PLAIN');
        assert.equal(
          deliveryLog[1].providerMessage,
          'SMTP auth failed for [REDACTED_EMAIL] with [REDACTED] OTP [REDACTED_OTP] [REDACTED_TOKEN]'
        );
        assert.doesNotMatch(deliveryLog[1].providerMessage, /player@example.test|isolated-test-api-key|123456|opaque-token-value/);
        assert.equal(deliveryLog[1].responseCode, 535);
        assert.equal(deletedChallenges, 1);
        assert.equal(account.emailVerifiedAt, null);
        assert.equal(account.emailVerificationLastSentAt, undefined);

        failDelivery = false;
        const retryResponse = await register();
        assert.equal(retryResponse.status, 202);
        assert.equal(acceptedMessage, true);
        assert.equal(createdAccounts, 1);
        assert.equal(deletedChallenges, 1);
      });
    } finally {
      User.findOne = originals.userFindOne;
      User.findOneAndUpdate = originals.userFindOneAndUpdate;
      User.updateOne = originals.userUpdateOne;
      User.create = originals.userCreate;
      AuthChallenge.findOne = originals.challengeFindOne;
      AuthChallenge.updateMany = originals.challengeUpdateMany;
      AuthChallenge.create = originals.challengeCreate;
      AuthChallenge.deleteOne = originals.challengeDeleteOne;
      console.error = originalConsoleError;
    }
  });
});

test('CORS allows only configured origins with credentials and Helmet headers are present', async () => {
  const originalClientUrl = process.env.CLIENT_URL;
  const originalNodeEnv = process.env.NODE_ENV;
  process.env.CLIENT_URL = 'https://frontend.example';
  process.env.NODE_ENV = 'test';
  try {
    await withServer(async (baseUrl) => {
      const preflight = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'OPTIONS',
        headers: {
          Origin: 'http://172.27.128.1:5173',
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'content-type,x-request-id',
        },
      });
      assert.equal(preflight.status, 204);
      assert.equal(preflight.headers.get('access-control-allow-origin'), 'http://172.27.128.1:5173');
      assert.equal(preflight.headers.get('access-control-allow-credentials'), 'true');
      assert.match(preflight.headers.get('access-control-allow-methods'), /POST/);
      assert.match(preflight.headers.get('access-control-allow-headers'), /content-type/i);
      assert.match(preflight.headers.get('access-control-allow-headers'), /x-request-id/i);

      const loopbackPreflight = await fetch(`${baseUrl}/api/auth/register/turf-owner`, {
        method: 'OPTIONS',
        headers: {
          Origin: 'http://127.0.0.1:5174',
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'content-type,x-request-id',
        },
      });
      assert.equal(loopbackPreflight.status, 204);
      assert.equal(loopbackPreflight.headers.get('access-control-allow-origin'), 'http://127.0.0.1:5174');
      assert.equal(loopbackPreflight.headers.get('access-control-allow-credentials'), 'true');

      const unauthenticatedMe = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Origin: 'http://172.27.128.1:5173' },
      });
      assert.equal(unauthenticatedMe.status, 401);
      assert.equal(unauthenticatedMe.headers.get('access-control-allow-origin'), 'http://172.27.128.1:5173');
      assert.ok(unauthenticatedMe.headers.get('x-request-id'));

      const accepted = await fetch(`${baseUrl}/api/health`, {
        headers: { Origin: 'https://frontend.example' },
      });
      assert.equal(accepted.headers.get('access-control-allow-origin'), 'https://frontend.example');
      assert.equal(accepted.headers.get('access-control-allow-credentials'), 'true');
      assert.equal(accepted.headers.get('x-content-type-options'), 'nosniff');

      const rejected = await fetch(`${baseUrl}/api/health`, {
        headers: { Origin: 'https://unapproved.example' },
      });
      assert.equal(rejected.status, 403);

      const rejectedPreflight = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'OPTIONS',
        headers: {
          Origin: 'https://unapproved.example',
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'content-type,x-request-id',
        },
      });
      assert.equal(rejectedPreflight.status, 403);
      assert.equal(rejectedPreflight.headers.get('access-control-allow-origin'), null);
    });
  } finally {
    if (originalClientUrl === undefined) delete process.env.CLIENT_URL;
    else process.env.CLIENT_URL = originalClientUrl;
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
  }
});

test('authentication endpoints apply an IP rate limit', async () => {
  await withServer(async (baseUrl) => {
    let lastResponse;
    for (let attempt = 0; attempt < 11; attempt += 1) {
      lastResponse = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
    }
    assert.equal(lastResponse.status, 429);
  });
});
