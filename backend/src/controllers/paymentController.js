import mongoose from 'mongoose';
import Payment from '../models/Payment.js';
import {
  applyPaymentStatus,
  getPublicProviderInfo,
  initiatePayment,
  isPaymentProviderConfigured,
  verifyPaymentWithProvider,
} from '../services/paymentService.js';

// Only non-secret fields are ever serialized.
const serializePayment = (payment) => ({
  id: String(payment._id),
  payer: {
    id: String(payment.payer?._id || payment.payer || ''),
    name: payment.payer?.fullName || '',
    email: payment.payer?.email || '',
  },
  provider: payment.provider,
  providerOrderId: payment.providerOrderId,
  providerPaymentId: payment.providerPaymentId,
  providerStatus: payment.providerStatus,
  providerEnvironment: payment.providerEnvironment,
  amount: payment.amountMinor / 100,
  amountMinor: payment.amountMinor,
  currency: payment.currency,
  status: payment.status,
  booking: payment.booking ? String(payment.booking._id || payment.booking) : null,
  registration: payment.registration ? String(payment.registration._id || payment.registration) : null,
  paidAt: payment.paidAt || null,
  refundedAt: payment.refundedAt || null,
  createdAt: payment.createdAt,
});

export const getPaymentProvider = async (req, res) => {
  return res.json(getPublicProviderInfo());
};

export const listAdminPayments = async (req, res, next) => {
  try {
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 50));
    const allowedStatuses = ['created', 'pending', 'authorized', 'paid', 'failed', 'cancelled', 'expired', 'refunded'];
    const status = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    if (status && !allowedStatuses.includes(status)) {
      return res.status(400).json({ message: 'Payment status filter is invalid' });
    }
    const filter = status ? { status } : {};
    const [payments, total] = await Promise.all([
      Payment.find(filter)
        .populate('payer', 'fullName email')
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
      Payment.countDocuments(filter),
    ]);
    return res.json({
      payments: payments.map(serializePayment),
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    return next(error);
  }
};

// POST /api/payments/initiate
export const initiatePaymentOrder = async (req, res, next) => {
  try {
    const allowed = new Set(['bookingId', 'registrationId', 'returnUrl']);
    if (!req.body || Object.keys(req.body).some((key) => !allowed.has(key))) {
      return res.status(400).json({ message: 'Unsupported payment field' });
    }
    // The amount is intentionally NOT read from the request body at all.
    const result = await initiatePayment(req.user, {
      bookingId: req.body.bookingId,
      registrationId: req.body.registrationId,
      returnUrl: req.body.returnUrl,
    });
    return res.status(result.reused ? 200 : 201).json({
      payment: serializePayment(result.payment),
      checkout: result.checkout,
      reused: Boolean(result.reused),
    });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ message: error.message });
    return next(error);
  }
};

// GET /api/payments/:paymentId
export const getPayment = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.paymentId)) {
      return res.status(404).json({ message: 'Payment not found' });
    }
    const payment = await Payment.findById(req.params.paymentId);
    // Ownership: only the payer (or an admin) may read a payment.
    if (!payment || (String(payment.payer) !== String(req.user._id) && req.user.role !== 'admin')) {
      return res.status(404).json({ message: 'Payment not found' });
    }
    return res.json({ payment: serializePayment(payment) });
  } catch (error) {
    return next(error);
  }
};

// POST /api/payments/:paymentId/verify — server-side verification after checkout.
export const verifyPayment = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.paymentId)) {
      return res.status(404).json({ message: 'Payment not found' });
    }
    const payment = await Payment.findById(req.params.paymentId);
    if (!payment || (String(payment.payer) !== String(req.user._id) && req.user.role !== 'admin')) {
      return res.status(404).json({ message: 'Payment not found' });
    }
    if (['cancelled', 'refunded'].includes(payment.status)) {
      return res.status(409).json({ message: 'This payment can no longer be verified' });
    }
    if (!isPaymentProviderConfigured()) {
      return res.status(503).json({ message: 'Cashfree is not configured for the selected environment' });
    }

    const verification = await verifyPaymentWithProvider(payment);
    if (verification.valid
      && ['paid', 'failed', 'cancelled', 'expired', 'refunded'].includes(verification.status)) {
      await applyPaymentStatus({ payment, verification });
    }
    const refreshed = await Payment.findById(payment._id);
    return res.json({
      verified: Boolean(verification.verified),
      status: refreshed.status,
      ...(!verification.verified && verification.reason ? { reason: verification.reason } : {}),
      payment: serializePayment(refreshed),
    });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ message: error.message });
    return next(error);
  }
};

// POST /api/payments/reconcile — settle payments whose final status is unclear
// (abandoned checkout, delayed webhook). Admin-scoped so it can sweep all
// uncertain payments; a user may reconcile only their own via :paymentId/verify.
export const reconcilePayments = async (req, res, next) => {
  try {
    const candidates = await Payment.find({
      provider: 'cashfree',
      status: { $in: ['created', 'pending', 'authorized'] },
      createdAt: { $lt: new Date(Date.now() - 60_000) },
    })
      .sort({ createdAt: 1 })
      .limit(50);

    const results = [];
    for (const payment of candidates) {
      try {
        const verification = await verifyPaymentWithProvider(payment);
        if (verification.valid
          && ['paid', 'failed', 'cancelled', 'expired', 'refunded'].includes(verification.status)) {
          await applyPaymentStatus({ payment, verification });
        }
        results.push({ id: String(payment._id), status: verification.status, verified: verification.verified });
      } catch (error) {
        results.push({ id: String(payment._id), status: 'unresolved', error: error.message });
      }
    }
    return res.json({ reconciled: results.length, results });
  } catch (error) {
    return next(error);
  }
};
