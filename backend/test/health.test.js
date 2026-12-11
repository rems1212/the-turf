import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../src/app.js';

const readHealth = async (readyState) => {
  const app = createApp({ connection: { readyState } });
  const server = app.listen(0);
  await once(server, 'listening');

  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/health`);
    return { status: response.status, body: await response.json() };
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
};

test('health reports application and database ready when MongoDB is connected', async () => {
  const { status, body } = await readHealth(1);

  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.application, 'running');
  assert.equal(body.database, 'connected');
});

test('health reports service unavailable when MongoDB is disconnected', async () => {
  const { status, body } = await readHealth(0);

  assert.equal(status, 503);
  assert.equal(body.ok, false);
  assert.equal(body.application, 'running');
  assert.equal(body.database, 'disconnected');
});

test('health reports service unavailable while MongoDB is connecting', async () => {
  const { status, body } = await readHealth(2);

  assert.equal(status, 503);
  assert.equal(body.ok, false);
  assert.equal(body.database, 'connecting');
});
