import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildPaymentReturnUrl,
  clearPendingTournamentPayment,
  getPendingTournamentPaymentId,
  registrationRequiresTournamentPayment,
  startTournamentCheckout,
  verifyPendingTournamentPayment,
} from '../src/utils/paymentCheckout.js';

const createStorage = () => {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
  };
};

test('payment return URL targets the player dashboard and identifies the registration', () => {
  assert.equal(
    buildPaymentReturnUrl('registration-1', 'https://clift.example', '/the-turfs/player/dashboard'),
    'https://clift.example/the-turfs/player/dashboard?paymentReturn=1&registrationId=registration-1',
  );
});

test('payment return URL can target the turf owner dashboard', () => {
  assert.equal(
    buildPaymentReturnUrl('owner-registration-1', 'https://clift.example', '/the-turfs/turf-owner/dashboard'),
    'https://clift.example/the-turfs/turf-owner/dashboard?paymentReturn=1&registrationId=owner-registration-1',
  );
});

test('checkout requirement uses the saved registration fee snapshot', () => {
  assert.equal(registrationRequiresTournamentPayment({ feeAmountMinor: 12000 }), true);
  assert.equal(registrationRequiresTournamentPayment({ feeAmountMinor: 0 }), false);
  assert.throws(() => registrationRequiresTournamentPayment({ feeAmountMinor: 'invalid' }), /payment amount is invalid/i);
});

test('Cashfree checkout uses backend session details and persists the reference before opening', async () => {
  const storage = createStorage();
  const calls = [];
  const result = await startTournamentCheckout({
    registrationId: 'registration-1',
    returnUrl: 'https://clift.example/the-turfs/player/dashboard?paymentReturn=1',
    storage,
    initiatePayment: async (registrationId, returnUrl) => {
      calls.push(['initiate', registrationId, returnUrl]);
      return {
        payment: { id: 'payment-1' },
        checkout: { paymentSessionId: 'session-1', environment: 'sandbox' },
      };
    },
    loadSdk: async () => async ({ mode }) => {
      calls.push(['load', mode]);
      return {
        checkout: async (options) => {
          assert.equal(getPendingTournamentPaymentId('registration-1', storage), 'payment-1');
          calls.push(['checkout', options]);
          return {};
        },
      };
    },
  });

  assert.equal(result.paymentId, 'payment-1');
  assert.deepEqual(calls, [
    ['initiate', 'registration-1', 'https://clift.example/the-turfs/player/dashboard?paymentReturn=1'],
    ['load', 'sandbox'],
    ['checkout', { paymentSessionId: 'session-1', redirectTarget: '_self' }],
  ]);
});

test('checkout reports provider errors without trying to open the SDK', async () => {
  const storage = createStorage();
  let sdkLoaded = false;

  await assert.rejects(startTournamentCheckout({
    registrationId: 'registration-1',
    returnUrl: 'https://clift.example/return',
    storage,
    initiatePayment: async () => { throw new Error('Cashfree is not configured'); },
    loadSdk: async () => { sdkLoaded = true; },
  }), /Cashfree is not configured/);

  assert.equal(sdkLoaded, false);
  assert.equal(getPendingTournamentPaymentId('registration-1', storage), null);
});

test('checkout cancellation reports the SDK error and preserves the payment reference', async () => {
  const storage = createStorage();

  await assert.rejects(startTournamentCheckout({
    registrationId: 'registration-1',
    returnUrl: 'https://clift.example/return',
    storage,
    initiatePayment: async () => ({
      payment: { id: 'payment-1' },
      checkout: { paymentSessionId: 'session-1', environment: 'sandbox' },
    }),
    loadSdk: async () => async () => ({
      checkout: async () => ({ error: { message: 'Checkout was closed.' } }),
    }),
  }), /Checkout was closed/);

  assert.equal(getPendingTournamentPaymentId('registration-1', storage), 'payment-1');
});

test('pending verification retains the reference so the player or owner can check again', async () => {
  const storage = createStorage();
  storage.setItem('cliftPendingTournamentPayments', JSON.stringify({
    'registration-1': { paymentId: 'payment-1' },
  }));
  const calls = [];

  const { result, clearError } = await verifyPendingTournamentPayment({
    registrationId: 'registration-1',
    storage,
    verifyPayment: async (paymentId) => {
      calls.push(paymentId);
      return { status: 'pending', verified: false };
    },
  });

  assert.deepEqual(calls, ['payment-1']);
  assert.equal(result.status, 'pending');
  assert.equal(clearError, undefined);
  assert.equal(getPendingTournamentPaymentId('registration-1', storage), 'payment-1');
});

test('successful verification clears the reference, while failed verification remains retryable', async () => {
  const storage = createStorage();
  storage.setItem('cliftPendingTournamentPayments', JSON.stringify({
    'registration-1': { paymentId: 'payment-1' },
    'registration-2': { paymentId: 'payment-2' },
  }));

  const success = await verifyPendingTournamentPayment({
    registrationId: 'registration-1',
    storage,
    verifyPayment: async () => ({ status: 'paid', verified: true }),
  });
  assert.equal(success.result.status, 'paid');
  assert.equal(getPendingTournamentPaymentId('registration-1', storage), null);

  const failed = await verifyPendingTournamentPayment({
    registrationId: 'registration-2',
    storage,
    verifyPayment: async () => ({ status: 'failed', verified: false }),
  });
  assert.equal(failed.result.status, 'failed');
  assert.equal(getPendingTournamentPaymentId('registration-2', storage), 'payment-2');

  await assert.rejects(verifyPendingTournamentPayment({
    registrationId: 'registration-2',
    storage,
    verifyPayment: async () => { throw new Error('Verification unavailable'); },
  }), /Verification unavailable/);
  assert.equal(getPendingTournamentPaymentId('registration-2', storage), 'payment-2');
});

test('verified payment references can be cleared after successful reconciliation', () => {
  const storage = createStorage();
  storage.setItem('cliftPendingTournamentPayments', JSON.stringify({
    'registration-1': { paymentId: 'payment-1' },
    'registration-2': { paymentId: 'payment-2' },
  }));

  clearPendingTournamentPayment('registration-1', storage);

  assert.equal(getPendingTournamentPaymentId('registration-1', storage), null);
  assert.equal(getPendingTournamentPaymentId('registration-2', storage), 'payment-2');
});
