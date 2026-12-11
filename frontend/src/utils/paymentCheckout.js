const PENDING_PAYMENTS_KEY = 'cliftPendingTournamentPayments';

const readPendingPayments = (storage) => {
  try {
    const raw = storage.getItem(PENDING_PAYMENTS_KEY);
    if (!raw) return {};
    const value = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('Stored payment references are invalid.');
    }
    return value;
  } catch (error) {
    throw new Error(`Unable to read the saved payment reference: ${error.message}`);
  }
};

export const registrationRequiresTournamentPayment = (registration) => {
  const feeAmountMinor = Number(registration?.feeAmountMinor);
  if (!Number.isSafeInteger(feeAmountMinor) || feeAmountMinor < 0) {
    throw new Error('Registration was saved, but its payment amount is invalid.');
  }
  return feeAmountMinor > 0;
};

export const getPendingTournamentPaymentId = (registrationId, storage = globalThis.sessionStorage) => {
  if (!registrationId) return null;
  const pending = readPendingPayments(storage)[String(registrationId)];
  return typeof pending?.paymentId === 'string' ? pending.paymentId : null;
};

export const clearPendingTournamentPayment = (registrationId, storage = globalThis.sessionStorage) => {
  if (!registrationId) return;
  const pending = readPendingPayments(storage);
  delete pending[String(registrationId)];
  try {
    storage.setItem(PENDING_PAYMENTS_KEY, JSON.stringify(pending));
  } catch (error) {
    throw new Error(`Unable to clear the saved payment reference: ${error.message}`);
  }
};

export const verifyPendingTournamentPayment = async ({
  registrationId,
  verifyPayment,
  storage = globalThis.sessionStorage,
}) => {
  if (!registrationId || typeof verifyPayment !== 'function') {
    throw new Error('A registration and payment verification service are required.');
  }
  const paymentId = getPendingTournamentPaymentId(registrationId, storage);
  if (!paymentId) throw new Error('No saved payment reference was found. Use Pay now to start checkout.');

  const result = await verifyPayment(paymentId);
  if (!result || typeof result !== 'object' || typeof result.status !== 'string') {
    throw new Error('The payment service returned an invalid verification result.');
  }
  let clearError;
  if (result.status === 'paid') {
    try {
      clearPendingTournamentPayment(registrationId, storage);
    } catch (error) {
      clearError = error;
    }
  }
  return { result, clearError };
};

export const buildPaymentReturnUrl = (registrationId, origin, dashboardPath) => {
  if (!registrationId || !origin || !dashboardPath) {
    throw new Error('A registration and dashboard return URL are required.');
  }
  const returnUrl = new URL(dashboardPath, origin);
  returnUrl.searchParams.set('paymentReturn', '1');
  returnUrl.searchParams.set('registrationId', String(registrationId));
  return returnUrl.toString();
};

export const startTournamentCheckout = async ({
  registrationId,
  returnUrl,
  initiatePayment,
  storage = globalThis.sessionStorage,
  loadSdk = async () => (await import('@cashfreepayments/cashfree-js')).load,
}) => {
  if (!registrationId || typeof initiatePayment !== 'function') {
    throw new Error('A registration and payment service are required to start checkout.');
  }

  const result = await initiatePayment(String(registrationId), returnUrl);
  const paymentId = String(result?.payment?.id || '');
  const checkout = result?.checkout;
  if (!paymentId || !checkout?.paymentSessionId || !['sandbox', 'production'].includes(checkout.environment)) {
    throw new Error('The payment service returned incomplete checkout details.');
  }

  const pending = readPendingPayments(storage);
  pending[String(registrationId)] = { paymentId };
  try {
    storage.setItem(PENDING_PAYMENTS_KEY, JSON.stringify(pending));
  } catch (error) {
    throw new Error(`Unable to save the payment reference for return verification: ${error.message}`);
  }

  const load = await loadSdk();
  if (typeof load !== 'function') throw new Error('The Cashfree checkout SDK could not be loaded.');
  const cashfree = await load({ mode: checkout.environment });
  if (!cashfree || typeof cashfree.checkout !== 'function') {
    throw new Error('The Cashfree checkout SDK did not initialize.');
  }

  const checkoutResult = await cashfree.checkout({
    paymentSessionId: checkout.paymentSessionId,
    redirectTarget: '_self',
  });
  if (checkoutResult?.error) {
    throw new Error(checkoutResult.error.message || 'Cashfree checkout could not be opened.');
  }
  return { paymentId, checkoutResult };
};
