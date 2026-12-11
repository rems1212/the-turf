import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import mongoose from 'mongoose';
import { after, before, beforeEach, test } from 'node:test';
import { initiatePaymentOrder, verifyPayment } from '../src/controllers/paymentController.js';
import { cashfreeWebhook } from '../src/controllers/paymentWebhookController.js';
import {
  applyPaymentStatus,
  initiatePayment,
  verifyPaymentWithProvider,
} from '../src/services/paymentService.js';
import AuditLog from '../src/models/AuditLog.js';
import Payment from '../src/models/Payment.js';
import PaymentEvent from '../src/models/PaymentEvent.js';
import Registration from '../src/models/Registration.js';
import Team from '../src/models/Team.js';
import TeamMembership from '../src/models/TeamMembership.js';
import { setCashfreeTransport } from '../src/utils/cashfreeClient.js';

const originalCashfreeEnvironment = process.env.CASHFREE_ENV;
const originalSandboxAppId = process.env.CASHFREE_SANDBOX_APP_ID;
const originalSandboxSecret = process.env.CASHFREE_SANDBOX_SECRET_KEY;
const originalProductionAppId = process.env.CASHFREE_PRODUCTION_APP_ID;
const originalProductionSecret = process.env.CASHFREE_PRODUCTION_SECRET_KEY;
process.env.CASHFREE_ENV = 'sandbox';
process.env.CASHFREE_SANDBOX_APP_ID = 'isolated-payment-test-app-id';
process.env.CASHFREE_SANDBOX_SECRET_KEY = 'isolated-payment-test-secret';

const { MongoMemoryReplSet } = await import('mongodb-memory-server');
let database;

before(async () => {
  database = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(database.getUri(), { dbName: 'isolated-payment-lifecycle-tests', autoIndex: true });
});

beforeEach(async () => {
  await mongoose.connection.dropDatabase();
  await Promise.all([
    Payment.syncIndexes(),
    PaymentEvent.syncIndexes(),
    Registration.syncIndexes(),
    AuditLog.syncIndexes(),
  ]);
  setCashfreeTransport(async () => {
    throw new Error('Unexpected Cashfree request in this test');
  });
});

after(async () => {
  setCashfreeTransport();
  await mongoose.disconnect();
  if (database) await database.stop();
  if (originalCashfreeEnvironment === undefined) delete process.env.CASHFREE_ENV;
  else process.env.CASHFREE_ENV = originalCashfreeEnvironment;
  if (originalSandboxAppId === undefined) delete process.env.CASHFREE_SANDBOX_APP_ID;
  else process.env.CASHFREE_SANDBOX_APP_ID = originalSandboxAppId;
  if (originalSandboxSecret === undefined) delete process.env.CASHFREE_SANDBOX_SECRET_KEY;
  else process.env.CASHFREE_SANDBOX_SECRET_KEY = originalSandboxSecret;
  if (originalProductionAppId === undefined) delete process.env.CASHFREE_PRODUCTION_APP_ID;
  else process.env.CASHFREE_PRODUCTION_APP_ID = originalProductionAppId;
  if (originalProductionSecret === undefined) delete process.env.CASHFREE_PRODUCTION_SECRET_KEY;
  else process.env.CASHFREE_PRODUCTION_SECRET_KEY = originalProductionSecret;
});

const createPartnerPendingRegistration = async () => {
  const payer = new mongoose.Types.ObjectId();
  const registration = await Registration.create({
    user: payer,
    tournament: new mongoose.Types.ObjectId(),
    player: payer,
    registrationType: 'Individual',
    status: 'pending',
    paymentStatus: 'pending',
    feeAmountMinor: 12000,
    partnerConfirmations: [{ user: new mongoose.Types.ObjectId(), status: 'pending' }],
  });
  const payment = await Payment.create({
    payer,
    registration: registration._id,
    amountMinor: 12000,
    provider: 'cashfree',
    providerOrderId: `isolated-order-${registration._id}`,
    providerEnvironment: 'sandbox',
    status: 'pending',
  });
  await Registration.updateOne(
    { _id: registration._id },
    { $set: { currentPayment: payment._id } },
  );
  return { payer, registration, payment };
};

const createPayableRegistration = async () => {
  const payer = new mongoose.Types.ObjectId();
  const registration = await Registration.create({
    user: payer,
    tournament: new mongoose.Types.ObjectId(),
    player: payer,
    registrationType: 'Individual',
    status: 'pending_payment',
    paymentStatus: 'pending',
    feeAmountMinor: 12000,
  });
  const placeholder = await Payment.create({
    payer,
    registration: registration._id,
    amountMinor: 12000,
    status: 'created',
  });
  return { payer, registration, placeholder };
};

const callPaymentInitiation = async (payer, registrationId, role = 'player') => {
  const res = response();
  let nextError;
  await initiatePaymentOrder({
    user: { _id: payer, role, email: 'payer@example.test' },
    body: { registrationId: String(registrationId) },
  }, res, (error) => { nextError = error; });
  if (nextError) throw nextError;
  if (res.statusCode >= 400) {
    const error = new Error(res.body.message);
    error.status = res.statusCode;
    throw error;
  }
  return res;
};

const callPaymentVerification = async (payer, paymentId, role = 'player') => {
  const res = response();
  let nextError;
  await verifyPayment({
    user: { _id: payer, role },
    params: { paymentId: String(paymentId) },
  }, res, (error) => { nextError = error; });
  if (nextError) throw nextError;
  if (res.statusCode >= 400) {
    const error = new Error(res.body.message);
    error.status = res.statusCode;
    throw error;
  }
  return res;
};

const createVerificationAttempt = async () => {
  const { payer, registration } = await createPayableRegistration();
  const payment = await Payment.create({
    payer,
    registration: registration._id,
    provider: 'cashfree',
    providerOrderId: `verify-order-${registration._id}`,
    providerEnvironment: 'sandbox',
    amountMinor: 12000,
    currency: 'INR',
    status: 'pending',
  });
  await Registration.updateOne(
    { _id: registration._id },
    { $set: { currentPayment: payment._id } },
  );
  return { payer, registration, payment };
};

const mockOrderResponse = (order, providerPaymentId = 'isolated-provider-payment') => {
  setCashfreeTransport(async (url) => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify(url.endsWith('/payments')
      ? [{ cf_payment_id: providerPaymentId }]
      : order),
  }));
};

const verifiedStatus = async (payment, status, providerPaymentId = 'isolated-provider-payment') => {
  mockOrderResponse(validProviderOrder(payment, { order_status: status }), providerPaymentId);
  const verification = await verifyPaymentWithProvider(payment);
  assert.equal(verification.valid, true);
  assert.equal(verification.providerPaymentId, providerPaymentId);
  return verification;
};

const response = () => ({
  statusCode: 200,
  body: undefined,
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(body) {
    this.body = body;
    return this;
  },
});

const validProviderOrder = (payment, overrides = {}) => ({
  order_id: payment.providerOrderId,
  order_amount: 120,
  order_currency: 'INR',
  order_status: 'PAID',
  ...overrides,
});

const signedWebhook = (payload) => {
  const timestamp = String(Date.now());
  const rawBody = Buffer.from(JSON.stringify(payload));
  const signature = createHmac('sha256', process.env.CASHFREE_SANDBOX_SECRET_KEY)
    .update(`${timestamp}.${rawBody.toString('utf8')}`)
    .digest('base64');
  return {
    body: rawBody,
    get(name) {
      if (name === 'x-webhook-timestamp') return timestamp;
      if (name === 'x-webhook-signature') return signature;
      return undefined;
    },
  };
};

test('direct API payment initiation rejects a registration with a pending partner', async () => {
  const { payer, registration } = await createPartnerPendingRegistration();
  const res = response();
  let nextError;

  await initiatePaymentOrder({
    user: { _id: payer, role: 'player' },
    body: { registrationId: String(registration._id) },
  }, res, (error) => { nextError = error; });

  assert.equal(res.statusCode, 409);
  assert.match(res.body.message, /partners must confirm/i);
  assert.equal(nextError, undefined);
  assert.equal((await Registration.findById(registration._id)).status, 'pending');
});

test('verified payment waits for partners, then an idempotent status application confirms it', async () => {
  const { registration, payment } = await createPartnerPendingRegistration();

  const verification = await verifiedStatus(payment, 'PAID');
  await applyPaymentStatus({
    payment,
    verification,
  });

  const savedPayment = await Payment.findById(payment._id);
  const savedRegistration = await Registration.findById(registration._id);
  assert.equal(savedPayment.status, 'paid');
  assert.equal(savedRegistration.status, 'pending');
  assert.equal(savedRegistration.paymentStatus, 'pending');

  savedRegistration.partnerConfirmations[0].status = 'confirmed';
  await savedRegistration.save();
  const repeatedVerification = await verifiedStatus(savedPayment, 'PAID');
  await applyPaymentStatus({
    payment: savedPayment,
    verification: repeatedVerification,
  });
  const completedRegistration = await Registration.findById(registration._id);
  assert.equal(completedRegistration.status, 'confirmed');
  assert.equal(completedRegistration.paymentStatus, 'paid');
});

test('a verified paid webhook cannot confirm a registration with a pending partner', async () => {
  const { registration, payment } = await createPartnerPendingRegistration();
  setCashfreeTransport(async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({
      order_id: payment.providerOrderId,
      order_status: 'PAID',
      order_amount: 120,
      order_currency: 'INR',
      payments: [{ cf_payment_id: 'isolated-webhook-payment' }],
    }),
  }));
  const req = signedWebhook({
    type: 'PAYMENT_SUCCESS',
    data: {
      order: { order_id: payment.providerOrderId, order_status: 'PAID' },
      payment: { cf_payment_id: 'isolated-webhook-payment', payment_status: 'PAID' },
    },
  });
  const res = response();

  await cashfreeWebhook(req, res);

  const savedPayment = await Payment.findById(payment._id);
  const savedRegistration = await Registration.findById(registration._id);
  assert.equal(res.statusCode, 200);
  assert.equal(savedPayment.status, 'paid');
  assert.equal(savedRegistration.status, 'pending');
  assert.equal(savedRegistration.paymentStatus, 'pending');
});

test('concurrent initiation creates only one Cashfree order for a registration', async () => {
  const { payer, registration } = await createPayableRegistration();
  let createCount = 0;
  setCashfreeTransport(async (url, options) => {
    createCount += 1;
    await new Promise((resolve) => setTimeout(resolve, 30));
    const body = JSON.parse(options.body);
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        order_id: body.order_id,
        payment_session_id: 'isolated-concurrent-session',
      }),
    };
  });

  const results = await Promise.allSettled([
    initiatePayment({ _id: payer, role: 'player' }, { registrationId: String(registration._id) }),
    initiatePayment({ _id: payer, role: 'player' }, { registrationId: String(registration._id) }),
  ]);

  assert.equal(createCount, 1);
  assert.equal(await Payment.countDocuments({ registration: registration._id }), 1);
  assert.equal(results.filter(({ status }) => status === 'fulfilled').length, 1);
  assert.equal(results.filter(({ status, reason }) => status === 'rejected' && reason.status === 409).length, 1);
});

test('an expired initiation cannot overwrite payment data saved by a newer claim', async () => {
  const { payer, registration } = await createPayableRegistration();
  let firstStarted;
  const firstStartedPromise = new Promise((resolve) => { firstStarted = resolve; });
  let releaseFirst;
  const firstResponse = new Promise((resolve) => { releaseFirst = resolve; });
  const providerOrders = new Map();
  let createCount = 0;
  setCashfreeTransport(async (url, options) => {
    if (options.method === 'GET') {
      const orderId = decodeURIComponent(url.split('/orders/')[1].split('/')[0]);
      const order = providerOrders.get(orderId);
      return {
        ok: Boolean(order),
        status: order ? 200 : 404,
        text: async () => JSON.stringify(order || { message: 'not found' }),
      };
    }

    createCount += 1;
    const body = JSON.parse(options.body);
    if (createCount === 1) {
      firstStarted();
      await firstResponse;
      const staleOrder = {
        order_id: body.order_id,
        payment_session_id: 'isolated-stale-session',
      };
      providerOrders.set(body.order_id, staleOrder);
      return { ok: true, status: 200, text: async () => JSON.stringify(staleOrder) };
    }
    const currentOrder = {
      order_id: body.order_id,
      payment_session_id: 'isolated-current-session',
    };
    providerOrders.set(body.order_id, currentOrder);
    return { ok: true, status: 200, text: async () => JSON.stringify(currentOrder) };
  });

  const staleRequest = initiatePayment(
    { _id: payer, role: 'player' },
    { registrationId: String(registration._id) },
  );
  await firstStartedPromise;
  await Registration.updateOne(
    { _id: registration._id },
    { $set: { 'paymentInitiation.leaseExpiresAt': new Date(Date.now() - 1) } },
  );

  const currentResult = await initiatePayment(
    { _id: payer, role: 'player' },
    { registrationId: String(registration._id) },
  );
  releaseFirst();
  await assert.rejects(staleRequest, /claim expired/i);

  const savedPayment = await Payment.findById(currentResult.payment._id);
  const savedRegistration = await Registration.findById(registration._id);
  assert.equal(createCount, 2);
  assert.equal(savedPayment.paymentSessionId, 'isolated-current-session');
  assert.equal(currentResult.checkout.paymentSessionId, 'isolated-current-session');
  assert.equal(savedRegistration.paymentStatus, 'initiated');
  assert.equal(savedRegistration.paymentInitiation, undefined);
  assert.equal(await Payment.countDocuments({ registration: registration._id }), 1);
});

test('repeated initiation reuses its open payment and the placeholder record', async () => {
  const { payer, registration, placeholder } = await createPayableRegistration();
  let createCount = 0;
  setCashfreeTransport(async (url, options) => {
    createCount += 1;
    const body = JSON.parse(options.body);
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        order_id: body.order_id,
        payment_session_id: 'isolated-reused-session',
      }),
    };
  });

  const first = await initiatePayment({ _id: payer, role: 'player' }, { registrationId: String(registration._id) });
  const second = await initiatePayment({ _id: payer, role: 'player' }, { registrationId: String(registration._id) });

  assert.equal(first.payment._id.toString(), placeholder._id.toString());
  assert.equal(second.payment._id.toString(), placeholder._id.toString());
  assert.equal(second.reused, true);
  assert.equal(second.checkout.paymentSessionId, 'isolated-reused-session');
  assert.equal(createCount, 1);
  assert.equal(await Payment.countDocuments({ registration: registration._id }), 1);
});

test('an interrupted order creation recovers the same provider order after its claim expires', async () => {
  const { payer, registration, placeholder } = await createPayableRegistration();
  const providerOrders = new Map();
  let createCount = 0;
  let lookupCount = 0;
  setCashfreeTransport(async (url, options) => {
    if (options.method === 'GET') {
      lookupCount += 1;
      const orderId = decodeURIComponent(url.split('/').pop());
      const order = providerOrders.get(orderId);
      return {
        ok: Boolean(order),
        status: order ? 200 : 404,
        text: async () => JSON.stringify(order || { message: 'not found' }),
      };
    }

    createCount += 1;
    const body = JSON.parse(options.body);
    const order = {
      order_id: body.order_id,
      payment_session_id: 'isolated-recovered-session',
    };
    providerOrders.set(body.order_id, order);
    if (createCount === 1) throw new Error('Simulated process interruption after provider acceptance');
    return { ok: true, status: 200, text: async () => JSON.stringify(order) };
  });

  await assert.rejects(
    initiatePayment({ _id: payer, role: 'player' }, { registrationId: String(registration._id) }),
    /Simulated process interruption/,
  );
  const claimed = await Registration.findById(registration._id);
  const firstOrderId = claimed.paymentInitiation.orderId;
  assert.ok(firstOrderId);
  await Registration.updateOne(
    { _id: registration._id },
    { $set: { 'paymentInitiation.leaseExpiresAt': new Date(Date.now() - 1) } },
  );

  const recovered = await initiatePayment({ _id: payer, role: 'player' }, { registrationId: String(registration._id) });

  assert.equal(recovered.payment._id.toString(), placeholder._id.toString());
  assert.equal(recovered.payment.providerOrderId, firstOrderId);
  assert.equal(recovered.checkout.paymentSessionId, 'isolated-recovered-session');
  assert.equal(createCount, 1);
  assert.equal(lookupCount, 1);
  assert.equal(await Payment.countDocuments({ registration: registration._id }), 1);
});

test('provider-verified failure updates payment and registration, then retry can succeed', async () => {
  const { payer, registration } = await createPayableRegistration();
  const providerOrders = new Map();
  let createCount = 0;
  setCashfreeTransport(async (url, options) => {
    if (options.method === 'GET') {
      const orderId = decodeURIComponent(url.split('/orders/')[1].split('/')[0]);
      const order = providerOrders.get(orderId);
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify(url.endsWith('/payments') ? order?.payments || [] : order),
      };
    }

    createCount += 1;
    const body = JSON.parse(options.body);
    const order = {
      order_id: body.order_id,
      order_amount: body.order_amount,
      order_currency: body.order_currency,
      order_status: createCount === 1 ? 'FAILED' : 'PAID',
      payment_session_id: `isolated-retry-session-${createCount}`,
      payments: createCount === 1
        ? [{ cf_payment_id: 'isolated-failure-payment' }]
        : [{ cf_payment_id: 'isolated-success-payment' }],
    };
    providerOrders.set(body.order_id, order);
    return { ok: true, status: 200, text: async () => JSON.stringify({
      order_id: order.order_id,
      payment_session_id: order.payment_session_id,
    }) };
  });

  const firstInitiation = await callPaymentInitiation(payer, registration._id);
  const failed = await callPaymentVerification(payer, firstInitiation.body.payment.id);
  const failedRegistration = await Registration.findById(registration._id);
  assert.equal(failed.body.status, 'failed');
  assert.equal(failedRegistration.status, 'pending_payment');
  assert.equal(failedRegistration.paymentStatus, 'failed');
  const firstPayment = await Payment.findById(firstInitiation.body.payment.id);
  assert.equal(firstPayment.status, 'failed');
  assert.equal(firstPayment.providerPaymentId, 'isolated-failure-payment');

  const retry = await callPaymentInitiation(payer, registration._id);
  assert.equal((await Registration.findById(registration._id)).paymentStatus, 'initiated');
  const succeeded = await callPaymentVerification(payer, retry.body.payment.id);

  assert.notEqual(retry.body.payment.id, firstInitiation.body.payment.id);
  assert.equal(succeeded.body.status, 'paid');
  assert.equal((await Payment.findById(firstInitiation.body.payment.id)).status, 'failed');
  assert.equal((await Payment.findById(retry.body.payment.id)).providerPaymentId, 'isolated-success-payment');
  const successfulRegistration = await Registration.findById(registration._id);
  assert.equal(successfulRegistration.status, 'confirmed');
  assert.equal(successfulRegistration.paymentStatus, 'paid');
  assert.equal(createCount, 2);
});

test('a later failure cannot overwrite a previously verified payment', async () => {
  const { registration, payer } = await createPayableRegistration();
  const payment = await Payment.create({
    payer,
    registration: registration._id,
    amountMinor: 12000,
    provider: 'cashfree',
    providerOrderId: 'isolated-already-paid-order',
    providerEnvironment: 'sandbox',
    providerPaymentId: 'isolated-already-paid-provider-id',
    status: 'paid',
  });

  const lateFailure = await verifiedStatus(payment, 'FAILED');
  await applyPaymentStatus({
    payment,
    verification: lateFailure,
  });

  const saved = await Payment.findById(payment._id);
  assert.equal(saved.status, 'paid');
  assert.equal(saved.providerPaymentId, 'isolated-already-paid-provider-id');
});

test('an authorized turf owner can initiate Cashfree for their team registration', async () => {
  const ownerId = new mongoose.Types.ObjectId();
  const team = await Team.create({
    name: 'Owner Team',
    sport: 'Cricket',
    creator: ownerId,
  });
  const registration = await Registration.create({
    user: ownerId,
    tournament: new mongoose.Types.ObjectId(),
    team: team._id,
    registrationType: 'Team',
    status: 'pending_payment',
    paymentStatus: 'pending',
    feeAmountMinor: 12000,
  });
  await Payment.create({
    payer: ownerId,
    registration: registration._id,
    amountMinor: 12000,
    status: 'created',
  });
  setCashfreeTransport(async (url, options) => {
    const body = JSON.parse(options.body);
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        order_id: body.order_id,
        payment_session_id: 'isolated-owner-session',
      }),
    };
  });

  const result = await callPaymentInitiation(ownerId, registration._id, 'turf-owner');

  assert.equal(result.statusCode, 201);
  assert.equal(result.body.checkout.paymentSessionId, 'isolated-owner-session');
  assert.equal(result.body.payment.registration, String(registration._id));
});

test('an active team captain can initiate payment for their team registration', async () => {
  const captainId = new mongoose.Types.ObjectId();
  const team = await Team.create({
    name: 'Captain Team',
    sport: 'Cricket',
    creator: new mongoose.Types.ObjectId(),
  });
  await TeamMembership.create({
    team: team._id,
    user: captainId,
    role: 'captain',
    status: 'active',
  });
  const registration = await Registration.create({
    user: captainId,
    tournament: new mongoose.Types.ObjectId(),
    team: team._id,
    registrationType: 'Team',
    status: 'pending_payment',
    paymentStatus: 'pending',
    feeAmountMinor: 12000,
  });
  await Payment.create({
    payer: captainId,
    registration: registration._id,
    amountMinor: 12000,
    status: 'created',
  });
  setCashfreeTransport(async (url, options) => {
    const body = JSON.parse(options.body);
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        order_id: body.order_id,
        payment_session_id: 'isolated-captain-session',
      }),
    };
  });

  const result = await callPaymentInitiation(captainId, registration._id);

  assert.equal(result.statusCode, 201);
  assert.equal(result.body.checkout.paymentSessionId, 'isolated-captain-session');
});

test('a turf owner cannot initiate payment for another team registration', async () => {
  const { registration } = await createPayableRegistration();
  const otherOwner = new mongoose.Types.ObjectId();
  let nextError;
  const res = response();

  await initiatePaymentOrder({
    user: { _id: otherOwner, role: 'turf-owner' },
    body: { registrationId: String(registration._id) },
  }, res, (error) => { nextError = error; });

  assert.equal(res.statusCode, 404);
  assert.match(res.body.message, /Registration not found/);
  assert.equal(nextError, undefined);
  assert.equal(await Payment.countDocuments({ registration: registration._id, provider: 'cashfree' }), 0);
});

const invalidProviderOrderCases = [
  ['missing amount', (payment) => {
    const order = validProviderOrder(payment);
    delete order.order_amount;
    return order;
  }],
  ['malformed amount', (payment) => validProviderOrder(payment, { order_amount: '120.00' })],
  ['wrong amount', (payment) => validProviderOrder(payment, { order_amount: 121 })],
  ['missing currency', (payment) => {
    const order = validProviderOrder(payment);
    delete order.order_currency;
    return order;
  }],
  ['wrong currency', (payment) => validProviderOrder(payment, { order_currency: 'USD' })],
  ['wrong order ID', (payment) => validProviderOrder(payment, { order_id: 'another-order' })],
  ['missing status', (payment) => {
    const order = validProviderOrder(payment);
    delete order.order_status;
    return order;
  }],
  ['malformed response', () => null],
];

for (const [label, makeOrder] of invalidProviderOrderCases) {
  test(`provider verification rejects ${label} without changing payment or registration`, async () => {
    const { payer, registration, payment } = await createVerificationAttempt();
    mockOrderResponse(makeOrder(payment));
    const res = response();
    let nextError;

    await verifyPayment({
      user: { _id: payer, role: 'player' },
      params: { paymentId: String(payment._id) },
    }, res, (error) => { nextError = error; });

    assert.equal(nextError, undefined);
    assert.equal(res.body.verified, false);
    assert.equal(res.body.status, 'pending');
    assert.equal((await Payment.findById(payment._id)).status, 'pending');
    const savedRegistration = await Registration.findById(registration._id);
    assert.equal(savedRegistration.status, 'pending_payment');
    assert.equal(savedRegistration.paymentStatus, 'pending');
  });
}

test('provider verification rejects an order from a different Cashfree environment', async () => {
  const { payer, registration, payment } = await createVerificationAttempt();
  let providerCalls = 0;
  setCashfreeTransport(async () => {
    providerCalls += 1;
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify(validProviderOrder(payment)),
    };
  });
  process.env.CASHFREE_ENV = 'production';
  process.env.CASHFREE_PRODUCTION_APP_ID = 'isolated-production-app-id';
  process.env.CASHFREE_PRODUCTION_SECRET_KEY = 'isolated-production-secret';

  const res = await callPaymentVerification(payer, payment._id);

  assert.equal(providerCalls, 0);
  assert.equal(res.body.verified, false);
  assert.equal(res.body.status, 'pending');
  assert.equal((await Payment.findById(payment._id)).status, 'pending');
  assert.equal((await Registration.findById(registration._id)).status, 'pending_payment');
  process.env.CASHFREE_ENV = 'sandbox';
});

test('provider verification applies success only for a valid Cashfree order response', async () => {
  const { payer, registration, payment } = await createVerificationAttempt();
  mockOrderResponse(validProviderOrder(payment));

  const res = await callPaymentVerification(payer, payment._id);

  assert.equal(res.body.verified, true);
  assert.equal(res.body.status, 'paid');
  const savedPayment = await Payment.findById(payment._id);
  const savedRegistration = await Registration.findById(registration._id);
  assert.equal(savedPayment.status, 'paid');
  assert.equal(savedRegistration.status, 'confirmed');
  assert.equal(savedRegistration.paymentStatus, 'paid');
});
