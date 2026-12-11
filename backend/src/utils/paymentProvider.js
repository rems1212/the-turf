// ---------------------------------------------------------------------------
// Payment verification adapter (Cashfree)
// ---------------------------------------------------------------------------
// This module is the stable seam used by the registration controller. It now
// delegates to the Cashfree-backed payment service. The previous behaviour is
// preserved when Cashfree is not configured, and real server-side verification
// is performed when it is.
//
// IMPORTANT: verification is always performed against Cashfree's server-side API.
// A client-supplied "paid" status or a success redirect is never trusted.

export {
  PAYMENT_PROVIDER,
  isPaymentProviderConfigured,
  verifyRegistrationPayment,
  getPublicProviderInfo,
} from '../services/paymentService.js';
