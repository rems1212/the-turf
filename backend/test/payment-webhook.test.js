import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import mongoose from 'mongoose';
import { after, before, beforeEach, test } from 'node:test';
import { cashfreeWebhook } from '../src/controllers/paymentWebhookController.js';
import { verifyPayment as verifyPaymentEndpoint } from '../src/controllers/paymentController.js';
import AuditLog from '../src/models/AuditLog.js';
import Booking from '../src/models/Booking.js';
import Payment from '../src/models/Payment.js';
import PaymentEvent from '../src/models/PaymentEvent.js';
import Registration from '../src/models/Registration.js';
import { applyPaymentStatus, verifyPaymentWithProvider } from '../src/services/paymentService.js';
import { setCashfreeTransport } from '../src/utils/cashfreeClient.js';

const originalCashfreeEnvironment = process.env.CASHFREE_ENV;
const originalSandboxAppId = process.env.CASHFREE_SANDBOX_APP_ID;
const originalSandboxSecret = process.env.CASHFREE_SANDBOX_SECRET_KEY;
process.env.CASHFREE_ENV = 'sandbox';
process.env.CASHFREE_SANDBOX_APP_ID = 'isolated-test-app-id';
process.env.CASHFREE_SANDBOX_SECRET_KEY = 'isolated-test-webhook-secret';

const { MongoMemoryReplSet } = await import('mongodb-memory-server');
let database;

before(async () => {
  database = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(database.getUri(), { dbName: 'isolated-payment-webhook-tests', autoIndex: true });
});

beforeEach(async () => {
  await mongoose.connection.dropDatabase();
  await Promise.all([
    Payment.syncIndexes(),
    PaymentEvent.syncIndexes(),
    AuditLog.syncIndexes(),
  ]);
});

after(async () => {
  await mongoose.disconnect();
  if (database) await database.stop();
  if (originalCashfreeEnvironment === undefined) delete process.env.CASHFREE_ENV;
  else process.env.CASHFREE_ENV = originalCashfreeEnvironment;
  if (originalSandboxAppId === undefined) delete process.env.CASHFREE_SANDBOX_APP_ID;
  else process.env.CASHFREE_SANDBOX_APP_ID = originalSandboxAppId;
  if (originalSandboxSecret === undefined) delete process.env.CASHFREE_SANDBOX_SECRET_KEY;
  else process.env.CASHFREE_SANDBOX_SECRET_KEY = originalSandboxSecret;
});

const signedWebhook = (payload) => {
  const timestamp = String(Date.now());
  const rawBody = Buffer.from(JSON.stringify(payload));
  const signature = createHmac('sha256', process.env.CASHFREE_SANDBOX_SECRET_KEY)
    .update(`${timestamp}.${rawBody.toString('utf8')}`)
    .digest('base64');
  return {
    req: {
      body: rawBody,
      get(name) {
        if (name === 'x-webhook-timestamp') return timestamp;
        if (name === 'x-webhook-signature') return signature;
        return undefined;
      },
    },
  };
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

const failedPaymentWebhook = (providerOrderId) => signedWebhook({
  type: 'PAYMENT_FAILED',
  data: {
    order: { order_id: providerOrderId },
    payment: { cf_payment_id: 'cashfree-test-payment', payment_status: 'FAILED' },
  },
});

const deliverWebhook = async ({ req }) => {
  const res = response();
  await cashfreeWebhook(req, res);
  return res;
};

const createBookingPayment = async (providerOrderId) => {
  const booking = await Booking.create({
    turf: new mongoose.Types.ObjectId(),
    date: new Date('2030-01-01T00:00:00.000Z'),
    sport: 'Cricket',
    fromTime: '10:00',
    toTime: '11:00',
    customerName: 'Test Player',
    phone: '9999999999',
    email: 'player@example.test',
    paymentMethod: 'online',
    paymentStatus: 'pending',
    amount: 120,
  });
  return Payment.create({
    payer: new mongoose.Types.ObjectId(),
    booking: booking._id,
    provider: 'cashfree',
    providerOrderId,
    providerEnvironment: 'sandbox',
    amountMinor: 12000,
    currency: 'INR',
    status: 'pending',
  });
};

const createRegistrationPayment = async (providerOrderId) => {
  const user = new mongoose.Types.ObjectId();
  const registration = await Registration.create({
    user,
    tournament: new mongoose.Types.ObjectId(),
    player: user,
    registrationType: 'Individual',
    status: 'pending_payment',
    paymentStatus: 'initiated',
    feeAmountMinor: 12000,
  });
  const payment = await Payment.create({
    payer: user,
    registration: registration._id,
    provider: 'cashfree',
    providerOrderId,
    providerEnvironment: 'sandbox',
    amountMinor: 12000,
    currency: 'INR',
    status: 'pending',
  });
  await Registration.updateOne({ _id: registration._id }, { $set: { currentPayment: payment._id } });
  return { payment, registration };
};

const mockProviderOrder = (payment, orderStatus, providerPaymentId) => {
  setCashfreeTransport(async (url) => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify(url.endsWith('/payments')
      ? [{ cf_payment_id: providerPaymentId, payment_status: orderStatus }]
      : {
        order_id: payment.providerOrderId,
        order_amount: 120,
        order_currency: 'INR',
        order_status: orderStatus,
      }),
  }));
};

test('webhook retries a failed event processing attempt and remains idempotent afterward', async () => {
  const payment = await createBookingPayment('isolated-order-retry');
  mockProviderOrder(payment, 'FAILED', 'cashfree-test-payment');
  const webhook = failedPaymentWebhook(payment.providerOrderId);
  const originalFindOne = Payment.findOne;
  let failOnce = true;

  Payment.findOne = function findOneWithOneTransientFailure(...args) {
    if (failOnce) {
      failOnce = false;
      return Promise.reject(new Error('isolated transient database failure'));
    }
    return originalFindOne.apply(this, args);
  };

  let firstDelivery;
  try {
    firstDelivery = await deliverWebhook(webhook);
  } finally {
    Payment.findOne = originalFindOne;
  }

  assert.equal(firstDelivery.statusCode, 500);
  assert.equal((await PaymentEvent.findOne()).processingStatus, 'failed');

  const retry = await deliverWebhook(webhook);
  assert.equal(retry.statusCode, 200);
  assert.equal(retry.body.status, 'failed');
  assert.equal((await Payment.findById(payment._id)).status, 'failed');
  assert.equal((await Payment.findById(payment._id)).failureReason, undefined);
  assert.equal((await Booking.findById(payment.booking)).paymentStatus, 'pending');

  const duplicate = await deliverWebhook(webhook);
  assert.equal(duplicate.statusCode, 200);
  assert.equal(duplicate.body.duplicate, true);
  assert.equal(await PaymentEvent.countDocuments(), 1);
});

test('invalid webhook signatures do not create events or mutate payments', async () => {
  const payment = await createBookingPayment('isolated-order-invalid-signature');
  const { req } = failedPaymentWebhook(payment.providerOrderId);
  req.get = (name) => (name === 'x-webhook-timestamp' ? '1' : 'invalid');

  const result = await deliverWebhook({ req });

  assert.equal(result.statusCode, 401);
  assert.equal(await PaymentEvent.countDocuments(), 0);
  assert.equal((await Payment.findById(payment._id)).status, 'pending');
});

test('duplicate successful webhook confirms a registration only once', async () => {
  const { payment, registration } = await createRegistrationPayment('isolated-order-success');
  mockProviderOrder(payment, 'PAID', 'cashfree-success-payment');
  const webhook = signedWebhook({
    type: 'PAYMENT_SUCCESS',
    data: {
      order: { order_id: payment.providerOrderId, order_status: 'PAID' },
      payment: { cf_payment_id: 'cashfree-success-payment', payment_status: 'SUCCESS' },
    },
  });

  const first = await deliverWebhook(webhook);
  const duplicate = await deliverWebhook(webhook);

  assert.equal(first.statusCode, 200);
  assert.equal(first.body.status, 'paid');
  assert.equal(duplicate.statusCode, 200);
  assert.equal(duplicate.body.duplicate, true);
  assert.equal((await Payment.findById(payment._id)).status, 'paid');
  const savedRegistration = await Registration.findById(registration._id);
  assert.equal(savedRegistration.status, 'confirmed');
  assert.equal(savedRegistration.paymentStatus, 'paid');
  assert.equal(await PaymentEvent.countDocuments(), 1);
});

test('frontend verification and success webhook converge on one paid registration state', async () => {
  const { payment, registration } = await createRegistrationPayment('isolated-order-concurrent-success');
  mockProviderOrder(payment, 'PAID', 'cashfree-concurrent-payment');
  const webhook = signedWebhook({
    type: 'PAYMENT_SUCCESS',
    data: {
      order: { order_id: payment.providerOrderId, order_status: 'PAID' },
      payment: { cf_payment_id: 'cashfree-concurrent-payment', payment_status: 'SUCCESS' },
    },
  });
  const frontendVerification = (async () => {
    const res = response();
    await verifyPaymentEndpoint({
      user: { _id: payment.payer, role: 'player' },
      params: { paymentId: String(payment._id) },
    }, res, (error) => { throw error; });
    return res;
  })();

  const [webhookResult, frontendResult] = await Promise.all([
    deliverWebhook(webhook),
    frontendVerification,
  ]);

  assert.equal(webhookResult.statusCode, 200);
  assert.equal(frontendResult.statusCode, 200);
  assert.equal(frontendResult.body.status, 'paid');
  assert.equal((await Payment.findById(payment._id)).status, 'paid');
  const savedRegistration = await Registration.findById(registration._id);
  assert.equal(savedRegistration.status, 'confirmed');
  assert.equal(savedRegistration.paymentStatus, 'paid');
});

test('a failed transaction cannot persist only the payment half of a success transition', async () => {
  const { payment, registration } = await createRegistrationPayment('isolated-order-transaction-rollback');
  mockProviderOrder(payment, 'PAID', 'cashfree-transaction-payment');
  const verification = await verifyPaymentWithProvider(payment);
  const originalFindOneAndUpdate = Registration.findOneAndUpdate;
  Registration.findOneAndUpdate = function failRegistrationConfirmation(filter, update, ...args) {
    if (update?.$set?.status === 'confirmed') {
      return Promise.reject(new Error('isolated registration write failure'));
    }
    return originalFindOneAndUpdate.call(this, filter, update, ...args);
  };

  try {
    await assert.rejects(
      applyPaymentStatus({ payment, verification }),
      /isolated registration write failure/,
    );
  } finally {
    Registration.findOneAndUpdate = originalFindOneAndUpdate;
  }

  assert.equal((await Payment.findById(payment._id)).status, 'pending');
  const savedRegistration = await Registration.findById(registration._id);
  assert.equal(savedRegistration.status, 'pending_payment');
  assert.equal(savedRegistration.paymentStatus, 'initiated');
});
