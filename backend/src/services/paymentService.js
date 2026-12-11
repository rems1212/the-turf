import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import Payment from '../models/Payment.js';
import Booking from '../models/Booking.js';
import Registration from '../models/Registration.js';
import Team from '../models/Team.js';
import TeamMembership from '../models/TeamMembership.js';
import { getCashfreeConfig, getPublicProviderInfo } from '../config/cashfree.js';
import { createCashfreeOrder, getCashfreeOrder, getCashfreeOrderPayments } from '../utils/cashfreeClient.js';
import { recordAudit } from '../utils/adminActivity.js';

export const PAYMENT_PROVIDER = 'cashfree';
const PAYMENT_INITIATION_LEASE_MS = 60_000;

const httpError = (status, message) => Object.assign(new Error(message), { status });

const withActiveRegistrationClaim = async (registrationId, claimId, operation) => {
  const session = await mongoose.startSession();
  let result;
  try {
    await session.withTransaction(async () => {
      const fenced = await Registration.updateOne(
        {
          _id: registrationId,
          'paymentInitiation.claimId': claimId,
          'paymentInitiation.leaseExpiresAt': { $gt: new Date() },
        },
        { $inc: { 'paymentInitiation.writeFence': 1 } },
        { session },
      );
      if (!fenced.matchedCount) {
        throw httpError(409, 'The payment order claim expired. Retry the request.');
      }
      result = await operation(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
};

// ---------------------------------------------------------------------------
// Normalized status mapping
// ---------------------------------------------------------------------------
// Cashfree order statuses are mapped to our canonical Payment.status. Any status
// we do not recognize stays 'pending' — never 'paid' — so an unknown state can
// never accidentally confirm a payment.
export const normalizeProviderStatus = (providerStatus) => {
  switch (String(providerStatus || '').toUpperCase()) {
    case 'PAID':
      return 'paid';
    case 'ACTIVE':
      return 'pending';
    case 'EXPIRED':
      return 'expired';
    case 'FAILED':
    case 'TERMINATED':
    case 'TERMINATION_REQUESTED':
      return 'failed';
    case 'CANCELLED':
    case 'USER_DROPPED':
      return 'cancelled';
    case 'REFUNDED':
    case 'PARTIALLY_REFUNDED':
      return 'refunded';
    case 'NOT_ATTEMPTED':
    case 'PENDING':
      return 'pending';
    default:
      return 'pending';
  }
};

export const isPaymentProviderConfigured = () => Boolean(getCashfreeConfig());

export { getPublicProviderInfo };

// ---------------------------------------------------------------------------
// Authoritative amount calculation
// ---------------------------------------------------------------------------
// The payable amount is ALWAYS derived from the database record. A client-
// submitted amount is never read. Returns the resolved payable resource plus the
// authoritative amount in minor units.
export const resolvePayable = async (user, { bookingId, registrationId }) => {
  if (bookingId && registrationId) throw httpError(400, 'Provide either a booking or a registration, not both');
  if (!bookingId && !registrationId) throw httpError(400, 'A booking or registration is required');

  if (registrationId) {
    if (!mongoose.isValidObjectId(registrationId)) throw httpError(404, 'Registration not found');
    const registration = await Registration.findById(registrationId);
    // Ownership: a user may only pay for their own registration.
    if (!registration || String(registration.user) !== String(user._id)) {
      throw httpError(404, 'Registration not found');
    }
    if (registration.registrationType === 'Team') {
      const team = await Team.findById(registration.team).select('creator');
      const canManageTeam = team && (
        String(team.creator) === String(user._id)
        || Boolean(await TeamMembership.exists({
          team: team._id,
          user: user._id,
          role: 'captain',
          status: 'active',
        }))
      );
      if (!canManageTeam) throw httpError(404, 'Registration not found');
    }
    if (['cancelled', 'rejected', 'refunded'].includes(registration.status)) {
      throw httpError(409, 'This registration can no longer be paid for');
    }
    if (['confirmed', 'approved'].includes(registration.status)) {
      throw httpError(409, 'This registration is already confirmed');
    }
    if (registration.partnerConfirmations.some(({ status }) => status !== 'confirmed')) {
      throw httpError(409, 'All invited partners must confirm before payment can be initiated');
    }
    if (await Payment.exists({
      registration: registration._id,
      provider: PAYMENT_PROVIDER,
      status: 'paid',
    })) {
      throw httpError(409, 'A verified payment already exists for this registration');
    }
    if (!registration.feeAmountMinor || registration.feeAmountMinor <= 0) {
      throw httpError(400, 'This registration does not require payment');
    }
    return {
      kind: 'registration',
      registration,
      amountMinor: registration.feeAmountMinor,
      currency: registration.currency || 'INR',
      refId: registration._id,
    };
  }

  if (!mongoose.isValidObjectId(bookingId)) throw httpError(404, 'Booking not found');
  const booking = await Booking.findById(bookingId).populate('turf', 'name');
  if (!booking || String(booking.user) !== String(user._id)) throw httpError(404, 'Booking not found');
  if (booking.paymentMethod !== 'online') throw httpError(400, 'This booking is not an online-payment booking');
  if (booking.status === 'cancelled') throw httpError(409, 'This booking was cancelled');
  if (booking.paymentStatus === 'paid') throw httpError(409, 'This booking is already paid');

  // The booking amount was computed server-side at creation from the turf price;
  // we recompute defensively from the stored amount and never from the request.
  const amountMinor = Math.round(Number(booking.amount) * 100);
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
    throw httpError(400, 'This booking does not have a payable amount');
  }
  return {
    kind: 'booking',
    booking,
    amountMinor,
    currency: 'INR',
    refId: booking._id,
  };
};

// ---------------------------------------------------------------------------
// Order initiation (idempotent)
// ---------------------------------------------------------------------------
// Reuses an existing open (non-terminal) payment for the same resource instead of
// creating a duplicate order on every click.
const registrationCheckout = (payment, payable, config) => ({
  provider: PAYMENT_PROVIDER,
  environment: payment.providerEnvironment || config.environment,
  paymentSessionId: payment.paymentSessionId,
  orderId: payment.providerOrderId,
  amount: payable.amountMinor / 100,
  currency: payable.currency,
});

const ensureRegistrationPaymentMatches = (payment, payable, config) => {
  if (payment.amountMinor !== payable.amountMinor || payment.currency !== payable.currency) {
    throw httpError(409, 'The existing payment attempt does not match this registration amount');
  }
  if (payment.providerOrderId
    && payment.providerEnvironment
    && payment.providerEnvironment !== config.environment) {
    throw httpError(409, 'The existing payment attempt belongs to a different Cashfree environment');
  }
};

const initiateRegistrationPayment = async (user, input, payable, config) => {
  const paymentFilter = {
    provider: { $in: [PAYMENT_PROVIDER, null] },
    registration: payable.refId,
    status: { $in: ['created', 'pending', 'authorized'] },
  };
  const openPayment = await Payment.findOne(paymentFilter).sort({ createdAt: -1 });
  if (openPayment) ensureRegistrationPaymentMatches(openPayment, payable, config);
  if (openPayment?.paymentSessionId) {
    return {
      payment: openPayment,
      payable,
      reused: true,
      checkout: registrationCheckout(openPayment, payable, config),
    };
  }

  const now = new Date();
  const claimId = randomUUID();
  const claimedRegistration = await Registration.findOneAndUpdate(
    {
      _id: payable.refId,
      status: { $in: ['pending_payment', 'pending'] },
      paymentStatus: { $nin: ['paid', 'refunded', 'free'] },
      partnerConfirmations: { $not: { $elemMatch: { status: { $ne: 'confirmed' } } } },
      $or: [
        { 'paymentInitiation.leaseExpiresAt': { $exists: false } },
        { 'paymentInitiation.leaseExpiresAt': { $lte: now } },
      ],
    },
    {
      $set: {
        'paymentInitiation.claimId': claimId,
        'paymentInitiation.leaseExpiresAt': new Date(now.getTime() + PAYMENT_INITIATION_LEASE_MS),
      },
    },
    { new: true }
  );
  if (!claimedRegistration) {
    const currentRegistration = await Registration.findById(payable.refId);
    if (currentRegistration?.partnerConfirmations.some(({ status }) => status !== 'confirmed')) {
      throw httpError(409, 'All invited partners must confirm before payment can be initiated');
    }
    const currentPayment = await Payment.findOne(paymentFilter).sort({ createdAt: -1 });
    if (currentPayment?.paymentSessionId) {
      return {
        payment: currentPayment,
        payable,
        reused: true,
        checkout: registrationCheckout(currentPayment, payable, config),
      };
    }
    throw httpError(409, 'A payment order is already being prepared. Retry shortly.');
  }

  const existingOrderId = claimedRegistration.paymentInitiation?.orderId || openPayment?.providerOrderId;
  const recoveringOrder = Boolean(existingOrderId);
  const orderId = existingOrderId
    || `clift_registration_${String(payable.refId)}_${randomUUID().replace(/-/g, '')}`;
  const payment = await withActiveRegistrationClaim(payable.refId, claimId, async (session) => {
    const savedClaim = await Registration.updateOne(
      {
        _id: payable.refId,
        'paymentInitiation.claimId': claimId,
        'paymentInitiation.leaseExpiresAt': { $gt: new Date() },
      },
      { $set: { 'paymentInitiation.orderId': orderId } },
      { session },
    );
    if (!savedClaim.matchedCount) {
      throw httpError(409, 'The payment order claim expired. Retry the request.');
    }

    let claimedPayment = await Payment.findOne({
      provider: PAYMENT_PROVIDER,
      registration: payable.refId,
      providerOrderId: orderId,
    }).session(session);
    if (claimedPayment) ensureRegistrationPaymentMatches(claimedPayment, payable, config);
    if (!claimedPayment && openPayment && !openPayment.providerOrderId) {
      claimedPayment = await Payment.findOneAndUpdate(
        { _id: openPayment._id, status: 'created', providerOrderId: { $exists: false } },
        {
          $set: {
            provider: PAYMENT_PROVIDER,
            providerOrderId: orderId,
            providerEnvironment: config.environment,
            amountMinor: payable.amountMinor,
            currency: payable.currency,
          },
        },
        { new: true, session },
      );
    }
    if (!claimedPayment) {
      [claimedPayment] = await Payment.create([{
        payer: user._id,
        registration: payable.refId,
        provider: PAYMENT_PROVIDER,
        providerOrderId: orderId,
        providerEnvironment: config.environment,
        amountMinor: payable.amountMinor,
        currency: payable.currency,
        status: 'created',
      }], { session });
    }
    return claimedPayment;
  });

  let order;
  if (recoveringOrder) {
    try {
      order = await getCashfreeOrder(orderId, config.environment);
    } catch (error) {
      if (error.providerStatus !== 404) throw error;
    }
  }
  if (!order) {
    order = await createCashfreeOrder({
      orderId,
      amountMinor: payable.amountMinor,
      currency: payable.currency,
      customerId: String(user._id),
      customerPhone: user.phone,
      customerEmail: user.email,
      returnUrl: input.returnUrl,
      notifyUrl: input.notifyUrl,
      note: `CLIFT registration ${String(payable.refId)}`,
    });
  }
  if (order.order_id && order.order_id !== orderId) {
    throw httpError(502, 'Cashfree returned a different order reference');
  }
  const paymentSessionId = order.payment_session_id || payment.paymentSessionId;
  if (!paymentSessionId) throw httpError(502, 'Cashfree did not return checkout details');

  let savedPayment;
  try {
    savedPayment = await withActiveRegistrationClaim(payable.refId, claimId, async (session) => {
      await Payment.updateOne(
        {
          _id: payment._id,
          providerOrderId: orderId,
          status: { $in: ['created', 'pending', 'authorized'] },
        },
        { $set: { paymentSessionId, providerEnvironment: config.environment } },
        { session },
      );
      await Payment.updateOne(
        { _id: payment._id, status: 'created' },
        { $set: { status: 'pending', ...(order.order_status ? { providerStatus: order.order_status } : {}) } },
        { session },
      );
      const currentPayment = await Payment.findById(payment._id).session(session);
      if (!currentPayment) throw new Error('The local payment record could not be reloaded');

      const released = await Registration.updateOne(
        {
          _id: payable.refId,
          'paymentInitiation.claimId': claimId,
          'paymentInitiation.leaseExpiresAt': { $gt: new Date() },
          status: { $in: ['pending_payment', 'pending'] },
          partnerConfirmations: { $not: { $elemMatch: { status: { $ne: 'confirmed' } } } },
        },
        {
          $set: { paymentStatus: 'initiated', currentPayment: currentPayment._id },
          $unset: { paymentInitiation: '' },
        },
        { session },
      );
      if (!released.matchedCount) {
        const currentRegistration = await Registration.findById(payable.refId).session(session);
        if (currentRegistration?.partnerConfirmations.some(({ status }) => status !== 'confirmed')) {
          throw httpError(409, 'All invited partners must confirm before payment can be initiated');
        }
        if (currentRegistration?.status === 'confirmed' && currentRegistration.paymentStatus === 'paid') {
          return currentPayment;
        }
        throw httpError(409, 'This registration can no longer be paid for');
      }
      return currentPayment;
    });
  } catch (error) {
    const currentRegistration = await Registration.findById(payable.refId);
    if (currentRegistration?.partnerConfirmations.some(({ status }) => status !== 'confirmed')) {
      throw httpError(409, 'All invited partners must confirm before payment can be initiated');
    }
    if (currentRegistration?.status === 'confirmed' && currentRegistration.paymentStatus === 'paid') {
      return { payment, payable, reused: true };
    }
    throw error;
  }
  await recordAudit({
    actor: user._id,
    action: 'payment.initiated',
    resourceType: 'Payment',
    resource: payment._id,
    metadata: {
      provider: PAYMENT_PROVIDER,
      environment: config.environment,
      amountMinor: payable.amountMinor,
      registration: String(payable.refId),
    },
  });

  return {
    payment: savedPayment,
    payable,
    reused: recoveringOrder,
    checkout: registrationCheckout(savedPayment, payable, config),
  };
};

// A registration-level lease serializes order creation without adding an index
// over historical Payment records. Expired claims retain their order ID so an
// interrupted provider request can be looked up or retried with the same ID.
export const initiatePayment = async (user, input) => {
  const payable = await resolvePayable(user, input);
  const config = getCashfreeConfig();
  if (!config) {
    throw httpError(503, 'Cashfree is not configured for the selected environment');
  }
  if (payable.kind === 'registration') {
    return initiateRegistrationPayment(user, input, payable, config);
  }

  const filter = payable.kind === 'booking'
    ? { booking: payable.refId }
    : { registration: payable.refId };
  const openPayment = await Payment.findOne({ ...filter, status: { $in: ['created', 'pending', 'authorized'] } })
    .sort({ createdAt: -1 });
  if (openPayment?.providerOrderId) {
    return { payment: openPayment, payable, reused: true };
  }

  // Local order reference doubles as the Cashfree order_id (unique + traceable).
  const orderId = `clift_${payable.kind}_${String(payable.refId)}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const order = await createCashfreeOrder({
    orderId,
    amountMinor: payable.amountMinor,
    currency: payable.currency,
    customerId: String(user._id),
    customerPhone: user.phone,
    customerEmail: user.email,
    returnUrl: input.returnUrl,
    notifyUrl: input.notifyUrl,
    note: `CLIFT ${payable.kind} ${String(payable.refId)}`,
  });
  const providerOrderId = order.order_id || orderId;
  let payment;
  try {
    payment = await Payment.findOneAndUpdate(
      { provider: PAYMENT_PROVIDER, providerOrderId },
      {
        $setOnInsert: {
          payer: user._id,
          ...(payable.kind === 'booking' ? { booking: payable.refId } : { registration: payable.refId }),
          provider: PAYMENT_PROVIDER,
          providerOrderId,
          providerEnvironment: config.environment,
          amountMinor: payable.amountMinor,
          currency: payable.currency,
          status: 'pending',
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
  } catch (error) {
    if (error.code === 11000) {
      payment = await Payment.findOne({ provider: PAYMENT_PROVIDER, providerOrderId });
    } else {
      throw error;
    }
  }

  // Link the payment back to the resource for auditability (no status change).
  if (payable.kind === 'booking' && String(payable.booking.payment) !== String(payment._id)) {
    await Booking.updateOne({ _id: payable.booking._id }, { $set: { payment: payment._id } });
  }

  await recordAudit({
    actor: user._id,
    action: 'payment.initiated',
    resourceType: 'Payment',
    resource: payment._id,
    metadata: {
      provider: PAYMENT_PROVIDER,
      environment: config.environment,
      amountMinor: payable.amountMinor,
      [payable.kind]: String(payable.refId),
    },
  });

  // Only non-secret checkout details are returned.
  return {
    payment,
    payable,
    checkout: {
      provider: 'cashfree',
      environment: config.environment,
      paymentSessionId: order.payment_session_id,
      orderId: providerOrderId,
      amount: payable.amountMinor / 100,
      currency: payable.currency,
    },
  };
};

// ---------------------------------------------------------------------------
// Server-side verification
// ---------------------------------------------------------------------------
const CASHFREE_ORDER_STATUSES = new Set([
  'ACTIVE',
  'PAID',
  'EXPIRED',
  'FAILED',
  'TERMINATED',
  'TERMINATION_REQUESTED',
  'CANCELLED',
  'USER_DROPPED',
  'REFUNDED',
  'PARTIALLY_REFUNDED',
  'NOT_ATTEMPTED',
  'PENDING',
]);
const verifiedProviderResults = new WeakSet();

const invalidProviderVerification = (reason) => ({
  verified: false,
  valid: false,
  status: 'pending',
  reason,
});

const validatePaymentAssociation = async (payment, session) => {
  if (!payment || payment.provider !== PAYMENT_PROVIDER
    || Boolean(payment.registration) === Boolean(payment.booking)) {
    return 'The payment is not linked to exactly one Cashfree payable resource';
  }
  if (!Number.isSafeInteger(payment.amountMinor) || payment.amountMinor <= 0
    || typeof payment.currency !== 'string' || !payment.currency) {
    return 'The local payment amount or currency is invalid';
  }

  if (payment.registration) {
    let query = Registration.findById(payment.registration);
    if (session) query = query.session(session);
    const registration = await query;
    if (!registration) return 'The payment registration does not exist';
    if (registration.feeAmountMinor !== payment.amountMinor
      || (registration.currency || 'INR') !== payment.currency) {
      return 'The payment does not match its registration amount or currency';
    }
    return null;
  }

  let bookingQuery = Booking.findById(payment.booking);
  if (session) bookingQuery = bookingQuery.session(session);
  const booking = await bookingQuery;
  if (!booking) return 'The payment booking does not exist';
  const expectedAmountMinor = Math.round(Number(booking.amount) * 100);
  if (!Number.isSafeInteger(expectedAmountMinor)
    || expectedAmountMinor !== payment.amountMinor
    || payment.currency !== 'INR') {
    return 'The payment does not match its booking amount or currency';
  }
  return null;
};

// Cashfree Get Order returns order_id, order_amount, order_currency, and
// order_status. All four fields are required before any terminal state is used.
export const verifyPaymentWithProvider = async (payment) => {
  if (!payment?.providerOrderId || typeof payment.providerOrderId !== 'string') {
    return invalidProviderVerification('No valid provider order reference is stored for this payment');
  }
  const config = getCashfreeConfig();
  if (!config) {
    return invalidProviderVerification('Cashfree is not configured for the selected environment');
  }
  if (!payment.providerEnvironment || payment.providerEnvironment !== config.environment) {
    return invalidProviderVerification('The payment belongs to a different or unknown Cashfree environment');
  }

  const associationError = await validatePaymentAssociation(payment);
  if (associationError) return invalidProviderVerification(associationError);

  const order = await getCashfreeOrder(payment.providerOrderId, payment.providerEnvironment);
  if (!order || typeof order !== 'object' || Array.isArray(order)) {
    return invalidProviderVerification('Cashfree returned a malformed order response');
  }
  if (typeof order.order_id !== 'string' || order.order_id !== payment.providerOrderId) {
    return invalidProviderVerification('Cashfree returned a different order reference');
  }
  if (typeof order.order_amount !== 'number' || !Number.isFinite(order.order_amount)) {
    return invalidProviderVerification('Cashfree returned a missing or malformed order amount');
  }
  const providerAmountMinor = Math.round(order.order_amount * 100);
  if (!Number.isSafeInteger(providerAmountMinor)
    || Math.abs(order.order_amount * 100 - providerAmountMinor) > 1e-7
    || providerAmountMinor !== payment.amountMinor) {
    return invalidProviderVerification('Provider amount does not match the expected amount');
  }
  if (typeof order.order_currency !== 'string' || order.order_currency !== payment.currency) {
    return invalidProviderVerification('Provider currency does not match the expected currency');
  }
  if (typeof order.order_status !== 'string'
    || !CASHFREE_ORDER_STATUSES.has(order.order_status.toUpperCase())) {
    return invalidProviderVerification('Cashfree returned a missing or unexpected order status');
  }

  const providerStatus = order.order_status;
  const normalized = normalizeProviderStatus(providerStatus);
  let providerPaymentId;
  if (normalized !== 'pending') {
    const payments = await getCashfreeOrderPayments(payment.providerOrderId, payment.providerEnvironment);
    if (Array.isArray(payments)) {
      const providerPayment = payments.find((item) => item && typeof item === 'object'
        && (typeof item.cf_payment_id === 'string' || typeof item.cf_payment_id === 'number'));
      if (providerPayment) providerPaymentId = String(providerPayment.cf_payment_id);
    }
  }

  const verification = {
    valid: true,
    verified: normalized === 'paid',
    status: normalized,
    providerStatus,
    providerPaymentId,
    orderId: order.order_id,
    amountMinor: providerAmountMinor,
    currency: order.order_currency,
    environment: payment.providerEnvironment,
    reason: normalized === 'pending' ? 'Payment is still pending at the provider' : `Provider reported ${providerStatus}`,
  };
  verifiedProviderResults.add(verification);
  return verification;
};

// ---------------------------------------------------------------------------
// Applying a verified status (transaction-safe, monotonic)
// ---------------------------------------------------------------------------
// Every caller must provide an in-process result returned by
// verifyPaymentWithProvider; webhook payload fields alone are never authority.
const applyVerifiedPaymentStatus = async ({ payment, verification, session }) => {
  const terminalStatuses = ['paid', 'failed', 'cancelled', 'expired', 'refunded'];
  if (!verifiedProviderResults.has(verification)
    || !terminalStatuses.includes(verification.status)
    || verification.orderId !== payment?.providerOrderId
    || verification.amountMinor !== payment?.amountMinor
    || verification.currency !== payment?.currency
    || verification.environment !== payment?.providerEnvironment
    || normalizeProviderStatus(verification.providerStatus) !== verification.status) {
    throw httpError(409, 'Payment status has not been validated against its Cashfree order');
  }

  const currentConfig = getCashfreeConfig();
  if (!currentConfig || currentConfig.environment !== verification.environment) {
    throw httpError(409, 'Cashfree environment changed before payment status could be applied');
  }

  const savedPayment = await Payment.findById(payment._id).session(session);
  if (!savedPayment
    || savedPayment.providerOrderId !== verification.orderId
    || savedPayment.provider !== PAYMENT_PROVIDER
    || savedPayment.amountMinor !== verification.amountMinor
    || savedPayment.currency !== verification.currency
    || savedPayment.providerEnvironment !== verification.environment) {
    throw httpError(409, 'The local payment no longer matches the verified Cashfree order');
  }
  const associationError = await validatePaymentAssociation(savedPayment, session);
  if (associationError) throw httpError(409, associationError);

  const { status, providerStatus, providerPaymentId } = verification;
  const update = { status, providerStatus };
  if (providerPaymentId && (status === 'paid' || savedPayment.registration)) {
    update.providerPaymentId = providerPaymentId;
  }
  if (verification.reason && savedPayment.registration && status !== 'paid') {
    update.failureReason = String(verification.reason).slice(0, 500);
  }
  if (status === 'paid') update.paidAt = new Date();
  if (status === 'failed') update.failedAt = new Date();
  if (status === 'refunded') update.refundedAt = new Date();

  const allowedFrom = status === 'refunded'
    ? ['paid']
    : ['created', 'pending', 'authorized', 'failed', 'cancelled', 'expired'];
  const updated = await Payment.findOneAndUpdate(
    { _id: savedPayment._id, status: { $in: allowedFrom } },
    { $set: update },
    { new: true, session }
  );
  const currentPayment = updated || await Payment.findById(savedPayment._id).session(session);
  if (!currentPayment) return { payment: null, transitioned: false };
  const sameVerifiedState = status === currentPayment.status
    && terminalStatuses.includes(status);
  if (!updated && !sameVerifiedState) return { payment: currentPayment, transitioned: false };
  const currentRegistrationPayment = {
    $or: [
      { currentPayment: currentPayment._id },
      { currentPayment: { $in: [null] } },
    ],
  };

  if (status === 'paid' && currentPayment.registration) {
    await Registration.findOneAndUpdate(
      {
        _id: currentPayment.registration,
        status: { $in: ['pending_payment', 'pending'] },
        partnerConfirmations: { $not: { $elemMatch: { status: { $ne: 'confirmed' } } } },
        ...currentRegistrationPayment,
      },
      { $set: { status: 'confirmed', paymentStatus: 'paid' } },
      { new: true, session }
    );
  }
  if (['failed', 'expired', 'cancelled'].includes(status) && currentPayment.registration) {
    await Registration.findOneAndUpdate(
      {
        _id: currentPayment.registration,
        status: { $in: ['pending_payment', 'pending'] },
        paymentStatus: { $nin: ['paid', 'refunded'] },
        ...currentRegistrationPayment,
      },
      { $set: { paymentStatus: 'failed' } },
      { new: true, session }
    );
  }
  if (status === 'paid' && currentPayment.booking) {
    await Booking.findOneAndUpdate(
      { _id: currentPayment.booking, paymentStatus: { $in: ['pending', 'authorized'] } },
      { $set: { paymentStatus: 'paid' } },
      { new: true, session }
    );
  }
  if (status === 'refunded') {
    if (currentPayment.registration) {
      await Registration.updateOne(
        { _id: currentPayment.registration, ...currentRegistrationPayment },
        { $set: { paymentStatus: 'refunded' } },
        { session }
      );
    }
    if (currentPayment.booking) {
      await Booking.updateOne({ _id: currentPayment.booking }, { $set: { paymentStatus: 'refunded' } }, { session });
    }
  }
  return { payment: currentPayment, transitioned: Boolean(updated) };
};

export const applyPaymentStatus = async ({ payment, verification, session }) => {
  if (session) return applyVerifiedPaymentStatus({ payment, verification, session });

  const transactionSession = await mongoose.startSession();
  let result;
  try {
    await transactionSession.withTransaction(async () => {
      result = await applyVerifiedPaymentStatus({
        payment,
        verification,
        session: transactionSession,
      });
    });
    return result;
  } finally {
    await transactionSession.endSession();
  }
};

// Confirm a registration's payment via provider verification (used by the
// registration controller's confirm endpoint).
export const verifyRegistrationPayment = async (registration) => {
  if (registration.partnerConfirmations.some(({ status }) => status !== 'confirmed')) {
    return {
      verified: false,
      status: 'pending',
      reason: 'All invited partners must confirm before payment can be verified',
    };
  }
  const payment = await Payment.findOne({
    registration: registration._id,
    provider: PAYMENT_PROVIDER,
  }).sort({ createdAt: -1 });
  if (!payment) {
    return { verified: false, status: 'pending', reason: 'No payment order has been created for this registration yet' };
  }
  const verification = await verifyPaymentWithProvider(payment).catch((error) => ({
    verified: false,
    status: 'pending',
    reason: error.status === 503 ? error.message : 'Unable to verify the payment with the provider right now',
  }));
  if (verification.valid && ['paid', 'failed', 'cancelled', 'expired', 'refunded'].includes(verification.status)) {
    await applyPaymentStatus({ payment, verification });
  }
  return verification;
};
