import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../src/app.js';
import { verifyGoogleCredential } from '../src/utils/googleAuth.js';

const withGoogleClientId = async (callback) => {
  const previous = process.env.GOOGLE_CLIENT_ID;
  process.env.GOOGLE_CLIENT_ID = 'test-client-id.apps.googleusercontent.com';
  try {
    await callback();
  } finally {
    if (previous === undefined) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = previous;
  }
};

test('Google credential verification returns only verified profile identity', async () => {
  await withGoogleClientId(async () => {
    const client = {
      verifyIdToken: async (options) => {
        assert.equal(options.idToken, 'signed-google-token');
        assert.equal(options.audience, process.env.GOOGLE_CLIENT_ID);
        return { getPayload: () => ({
          sub: 'google-subject',
          email: 'PLAYER@EXAMPLE.TEST',
          email_verified: true,
          name: 'Google Player',
        }) };
      },
    };
    assert.deepEqual(await verifyGoogleCredential('signed-google-token', client), {
      email: 'player@example.test',
      fullName: 'Google Player',
    });
  });
});

test('Google credential verification rejects unverified emails and missing server configuration', async () => {
  await withGoogleClientId(async () => {
    const client = { verifyIdToken: async () => ({ getPayload: () => ({
      sub: 'google-subject',
      email: 'player@example.test',
      email_verified: false,
    }) }) };
    await assert.rejects(verifyGoogleCredential('signed-google-token', client), {
      status: 401,
      message: 'Google credential is invalid or expired',
    });
  });

  const previous = process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_ID;
  try {
    await assert.rejects(verifyGoogleCredential('signed-google-token'), { status: 503 });
  } finally {
    if (previous !== undefined) process.env.GOOGLE_CLIENT_ID = previous;
  }
});

test('Google profile and login endpoints reject requests until OAuth is configured', async () => {
  const previous = process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_ID;
  const server = createApp({ connection: { readyState: 1 } }).listen(0);
  await once(server, 'listening');
  try {
    for (const [path, body] of [
      ['/api/auth/google/profile', { idToken: 'untrusted-token' }],
      ['/api/auth/google/login', { idToken: 'untrusted-token', role: 'player' }],
    ]) {
      const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal(response.status, 503);
      assert.match((await response.json()).message, /Google sign-in is not configured/i);
    }
  } finally {
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    if (previous !== undefined) process.env.GOOGLE_CLIENT_ID = previous;
  }
});