import { getCashfreeConfig } from '../config/cashfree.js';

// ---------------------------------------------------------------------------
// Cashfree server-side API client
// ---------------------------------------------------------------------------
// Uses the Cashfree Payments Orders API (version 2023-08-01). Signature/status
// calls here are the ONLY trusted source of payment truth — a browser redirect or
// a client-supplied status is never treated as proof of payment.
//
// The transport is injectable so tests can substitute a fake `fetch` without any
// network access. No secret is ever logged or returned.

let transport = globalThis.fetch;
export const setCashfreeTransport = (next) => { transport = next || globalThis.fetch; };

const request = async ({ path, method = 'GET', body, expectedEnvironment }) => {
  const config = getCashfreeConfig();
  if (!config) {
    const error = new Error('Cashfree is not configured for the selected environment');
    error.status = 503;
    error.providerUnavailable = true;
    throw error;
  }
  if (expectedEnvironment && config.environment !== expectedEnvironment) {
    const error = new Error('The active Cashfree environment does not match this payment');
    error.status = 409;
    throw error;
  }
  const response = await transport(`${config.baseUrl}${path}`, {
    method,
    headers: {
      'x-client-id': config.appId,
      'x-client-secret': config.secretKey,
      'x-api-version': config.apiVersion,
      'Content-Type': 'application/json',
      accept: 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

  const text = await response.text();
  let payload = {};
  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    // A non-JSON provider response is treated as an upstream failure. The raw
    // body is NOT logged because it may contain sensitive provider data.
    payload = {};
  }

  if (!response.ok) {
    const error = new Error(payload?.message || `Cashfree request failed with status ${response.status}`);
    error.status = response.status >= 500 ? 502 : 400;
    error.providerStatus = response.status;
    error.providerCode = payload?.code;
    throw error;
  }
  return payload;
};

/**
 * Create a Cashfree order. `orderId` is the unique local order reference and is
 * how we link the provider order back to our payment record.
 */
export const createCashfreeOrder = async ({ orderId, amountMinor, currency = 'INR', customerId, customerPhone, customerEmail, returnUrl, notifyUrl, note }) => {
  return request({
    path: '/orders',
    method: 'POST',
    body: {
      order_id: orderId,
      order_amount: amountMinor / 100, // Cashfree expects major units
      order_currency: currency,
      customer_details: {
        customer_id: String(customerId),
        ...(customerPhone ? { customer_phone: String(customerPhone) } : {}),
        ...(customerEmail ? { customer_email: String(customerEmail) } : {}),
      },
      order_meta: {
        ...(returnUrl ? { return_url: returnUrl } : {}),
        ...(notifyUrl ? { notify_url: notifyUrl } : {}),
      },
      ...(note ? { order_note: note } : {}),
    },
  });
};

/** Read an order's authoritative status (amount, currency, status). */
export const getCashfreeOrder = async (orderId, expectedEnvironment) => request({
  path: `/orders/${encodeURIComponent(orderId)}`,
  expectedEnvironment,
});

/** Read the payments recorded against an order. */
export const getCashfreeOrderPayments = async (orderId, expectedEnvironment) => request({
  path: `/orders/${encodeURIComponent(orderId)}/payments`,
  expectedEnvironment,
});

/** Read a single payment's authoritative status (used for refunds/verification). */
export const getCashfreePayment = async (orderId, paymentId) => request({
  path: `/orders/${encodeURIComponent(orderId)}/payments/${encodeURIComponent(paymentId)}`,
});
