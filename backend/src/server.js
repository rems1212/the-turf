import 'dotenv/config';
import { once } from 'node:events';
import mongoose from 'mongoose';
import connectDB, { stopMemoryDatabase } from './config/db.js';
import app from './app.js';
import { assertEmailConfigured } from './utils/email.js';

const port = process.env.PORT || 5000;

export let server;
let shutdownPromise;
let databaseReadyToStart = false;

try {
  assertEmailConfigured();
  await connectDB();
  databaseReadyToStart = true;
} catch (error) {
  const missingUriMessage = 'MONGODB_URI is required. Configure backend/.env or explicitly enable the local-only memory fallback.';
  const startupMessage = error.publicMessage || error.message;
  console.error(startupMessage === missingUriMessage
    ? missingUriMessage
    : `${startupMessage} Backend was not started.`);
  process.exitCode = 1;
}

if (databaseReadyToStart) {
  server = app.listen(port);
  try {
    await once(server, 'listening');
    console.log(`Backend server running on http://localhost:${server.address().port}`);
  } catch {
    console.error(`Backend could not listen on port ${port}. Check whether another process is using it.`);
    try {
      await mongoose.disconnect();
      await stopMemoryDatabase();
    } catch {
      console.error('Backend could not close database connections after the listen failure.');
    }
    process.exitCode = 1;
  }
}

const shutdown = () => {
  if (shutdownPromise) return shutdownPromise;
  shutdownPromise = (async () => {
    if (server) {
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
    await mongoose.disconnect();
    await stopMemoryDatabase();
  })();
  return shutdownPromise;
};

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    shutdown().catch(() => {
      console.error('Backend shutdown failed while closing server or database connections.');
      process.exitCode = 1;
    });
  });
}
