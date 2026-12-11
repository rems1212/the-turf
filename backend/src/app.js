import express from 'express';
import { randomUUID } from 'node:crypto';
import cors from 'cors';
import helmet from 'helmet';
import mongoose from 'mongoose';
import { createAuthRouter } from './routes/authRoutes.js';
import adminRoutes from './routes/adminRoutes.js';
import turfRoutes from './routes/turfRoutes.js';
import tournamentRoutes from './routes/tournamentRoutes.js';
import sportRoutes from './routes/sportRoutes.js';
import bookingRoutes from './routes/bookingRoutes.js';
import registrationRoutes from './routes/registrationRoutes.js';
import playerRoutes from './routes/playerRoutes.js';
import teamRoutes from './routes/teamRoutes.js';
import matchRoutes from './routes/matchRoutes.js';
import staffRoutes from './routes/staffRoutes.js';
import notificationRoutes from './routes/notificationRoutes.js';
import paymentRoutes from './routes/paymentRoutes.js';
import turfPlayerRequestRoutes from './routes/turfPlayerRequestRoutes.js';
import publicRoutes from './routes/publicRoutes.js';
import { cashfreeWebhook } from './controllers/paymentWebhookController.js';
import { streamPlatformEvents } from './controllers/platformEventsController.js';
import { protect } from './middleware/authMiddleware.js';
import { publishPlatformChange } from './utils/platformEvents.js';

export const createApp = ({ connection = mongoose.connection } = {}) => {
  const app = express();
  const developmentOrigins = process.env.NODE_ENV === 'production'
    ? []
    : [
        'http://localhost:5173',
        'http://127.0.0.1:5173',
        'http://172.27.128.1:5173',
        'http://localhost:5174',
        'http://127.0.0.1:5174',
        'http://172.27.128.1:5174',
      ];
  const configuredOrigins = (process.env.CLIENT_URL || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  const allowedOrigins = [...new Set([...developmentOrigins, ...configuredOrigins])];

  app.use(helmet());
  app.use((req, res, next) => {
    const suppliedRequestId = req.get('x-request-id');
    req.requestId = /^[A-Za-z0-9_-]{16,64}$/.test(suppliedRequestId || '')
      ? suppliedRequestId
      : randomUUID();
    req.requestStartedAt = Date.now();
    res.setHeader('X-Request-ID', req.requestId);
    res.on('finish', () => {
      const requestPath = req.originalUrl.split('?')[0];
      if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)
        || !requestPath.startsWith('/api/')
        || res.statusCode < 200
        || res.statusCode >= 400) return;
      const clientId = req.get('x-client-id');
      publishPlatformChange({
        resource: requestPath.split('/')[2] || 'platform',
        method: req.method,
        clientId: /^[A-Za-z0-9_-]{16,64}$/.test(clientId || '') ? clientId : null,
        occurredAt: new Date().toISOString(),
      });
    });
    res.on('finish', () => {
      if (/^\/api\/auth\/(?:register(?:\/turf-owner)?|resend-verification|verify-email)$/.test(req.path)) {
        console.info('Authentication request completed:', {
          requestId: req.requestId,
          method: req.method,
          path: req.path,
          status: res.statusCode,
          elapsedMs: Date.now() - req.requestStartedAt,
        });
      }
    });
    next();
  });
  app.use(cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
      const error = new Error('Origin is not allowed by CORS');
      error.status = 403;
      return callback(error);
    },
    credentials: true,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'X-CSRF-Token', 'X-Request-ID', 'X-Client-ID'],
  }));
  // The Cashfree webhook MUST receive the exact raw body to verify its HMAC
  // signature, so it is mounted with express.raw() BEFORE the global JSON body
  // parser. It is intentionally public (authenticated by signature, not session).
  app.post('/api/payments/webhook/cashfree', express.raw({ type: '*/*', limit: '1mb' }), cashfreeWebhook);

  app.use(express.json({ limit: '10mb' }));

  app.get('/api/health', (req, res) => {
    const databaseState = {
      0: 'disconnected',
      1: 'connected',
      2: 'connecting',
      3: 'disconnecting',
    }[connection.readyState] || 'unavailable';
    const databaseReady = databaseState === 'connected';

    res.status(databaseReady ? 200 : 503).json({
      ok: databaseReady,
      service: 'turf-backend',
      application: 'running',
      database: databaseState,
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/events', protect, streamPlatformEvents);

  app.use('/api/auth', createAuthRouter());
  app.use('/api/public', publicRoutes);
  app.use('/api/admin', adminRoutes);
  app.use('/api/turfs', turfRoutes);
  app.use('/api/tournaments', tournamentRoutes);
  app.use('/api/sports', sportRoutes);
  app.use('/api/bookings', bookingRoutes);
  app.use('/api/registrations', registrationRoutes);
  app.use('/api/players', playerRoutes);
  app.use('/api/teams', teamRoutes);
  app.use('/api/matches', matchRoutes);
  app.use('/api/staff', staffRoutes);
  app.use('/api/notifications', notificationRoutes);
  app.use('/api/payments', paymentRoutes);
  app.use('/api/turf-player-requests', turfPlayerRequestRoutes);

  app.use((err, req, res, next) => {
    const status = Number.isInteger(err.status) ? err.status : 500;
    const failureCode = err.emailFailureCode || err.code;
    console.error('Request failed:', {
      requestId: req.requestId,
      elapsedMs: Date.now() - (req.requestStartedAt || Date.now()),
      status,
      name: err.name || 'Error',
      ...(typeof failureCode === 'string' && /^[A-Z0-9_-]{1,64}$/.test(failureCode)
        ? { code: failureCode }
        : {}),
    });
    res.status(status).json({
      message: err.publicMessage || (status >= 500 ? 'Unexpected server error' : err.message),
      ...(typeof failureCode === 'string' && /^[A-Z0-9_-]{1,64}$/.test(failureCode)
        ? { code: failureCode }
        : {}),
      ...(Number.isInteger(err.retryAfterSeconds) ? { retryAfterSeconds: err.retryAfterSeconds } : {}),
      requestId: req.requestId,
    });
  });

  return app;
};

export default createApp();
