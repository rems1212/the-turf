import crypto from 'node:crypto';
import Payment from '../models/Payment.js';
import PaymentEvent from '../models/PaymentEvent.js';
import { getCashfreeConfig } from '../config/cashfree.js';
import { applyPaymentStatus, PAYMENT_PROVIDER, verifyPaymentWithProvider } from '../services/paymentService.js';
import { recordAudit } from '../utils/adminActivity.js';

// ---------------------------------------------------------------------------
// Cashfree webhook handling
// ---------------------------------------------------------------------------
// Signature scheme (Cashfree Payments, per official docs):
//     signature = base64( HMAC-SHA256( timestamp + "." + rawBody, secretKey ) )
// Headers: `x-webhook-timestamp` and `x-webhook-signature`.
// The EXACT raw request body must be used — so the webhook route is mounted with
// express.raw() *before* the JSON body parser (see app.js).
//
// Reference: https://www.cashfree.com/docs/payments/online/webhooks/signature-verification

const safeEqual = (a, b) => {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
};

/**
 * Verify a Cashfree webhook signature. Returns true only when the computed
 * HMAC matches the supplied signature. Never throws on malformed input.
 */
export const verifyWebhookSignature = ({ rawBody, timestamp, signature, secretKey }) => {
  if (!rawBody || !timestamp || !signature || !secretKey) return false;
  const body = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody);
  const signedPayload = `${timestamp}.${body}`;
  const expected = crypto.createHmac('sha256', secretKey).update(signedPayload).digest('base64');
  return safeEqual(expected, signature);
};

// Stable event identity for idempotency. Cashfree does not guarantee a single
// unique event id across retries, so we derive one from the event type plus the
// order/payment/cf ids in the payload.
const deriveEventId = (type, data) => {
  const order = data?.order?.order_id || data?.order_id || '';
  const paymentId = data?.payment?.cf_payment_id || data?.cf_payment_id || '';
  const eventId = data?.payment?.payment_status || data?.order?.order_status || '';
  return [type, order, paymentId, eventId].filter(Boolean).join(':');
};

export const cashfreeWebhook = async (req, res) => {
  const config = getCashfreeConfig();
  const timestamp = req.get('x-webhook-timestamp');
  const signature = req.get('x-webhook-signature');

  // Signature is verified BEFORE anything else — an invalid signature never
  // touches payment, booking, or registration state.
  if (!config || !verifyWebhookSignature({
    rawBody: req.body,
    timestamp,
    signature,
    secretKey: config.secretKey,
  })) {
    // 401 tells Cashfree the delivery was rejected. No state change occurred.
    return res.status(401).json({ message: 'Invalid webhook signature' });
  }

  let event;
  try {
    event = JSON.parse(Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body || '{}'));
  } catch {
    return res.status(400).json({ message: 'Invalid webhook payload' });
  }

  const type = event?.type;
  const data = event?.data || {};
  const providerOrderId = data?.order?.order_id || data?.order_id;
  const providerStatusRaw = data?.payment?.payment_status || data?.order?.order_status;

  if (!type || !providerOrderId) {
    // Nothing actionable. Acknowledge so Cashfree does not retry forever, but
    // record nothing as processed.
    return res.status(200).json({ received: true, ignored: true });
  }

  const providerEventId = deriveEventId(type, data);

  // Idempotency: a repeated delivery of the same event is acknowledged without
  // reprocessing. The unique index guarantees only one row survives a race.
  let eventRecord;
  try {
    eventRecord = await PaymentEvent.create({
      provider: PAYMENT_PROVIDER,
      providerEventId,
      eventType: String(type),
      signatureHash: crypto.createHash('sha256').update(String(signature)).digest('hex'),
      processingStatus: 'processing',
    });
  } catch (error) {
    if (error.code !== 11000) {
      console.error('Could not record Cashfree webhook event:', { name: error.name || 'Error' });
      return res.status(500).json({ message: 'Webhook event could not be recorded' });
    }

    try {
      const staleProcessingBefore = new Date(Date.now() - 60_000);
      eventRecord = await PaymentEvent.findOneAndUpdate(
        {
          provider: PAYMENT_PROVIDER,
          providerEventId,
          $or: [
            { processingStatus: 'failed' },
            { processingStatus: 'processing', updatedAt: { $lt: staleProcessingBefore } },
          ],
        },
        {
          $set: { processingStatus: 'processing' },
          $unset: { lastError: '', processedAt: '' },
        },
        { new: true }
      );

      if (!eventRecord) {
        const existingEvent = await PaymentEvent.findOne({ provider: PAYMENT_PROVIDER, providerEventId })
          .select('processingStatus');
        if (existingEvent && ['processed', 'ignored'].includes(existingEvent.processingStatus)) {
          return res.status(200).json({ received: true, duplicate: true });
        }
        return res.status(503).json({ received: true, retry: true });
      }
    } catch (claimError) {
      console.error('Could not claim Cashfree webhook retry:', { name: claimError.name || 'Error' });
      return res.status(500).json({ message: 'Webhook retry could not be claimed' });
    }
  }

  try {
    const payment = await Payment.findOne({ provider: PAYMENT_PROVIDER, providerOrderId });
    if (!payment) {
      eventRecord.processingStatus = 'ignored';
      eventRecord.lastError = 'No matching local payment for this order';
      eventRecord.processedAt = new Date();
      await eventRecord.save();
      return res.status(200).json({ received: true, ignored: true });
    }
    eventRecord.payment = payment._id;

    // Signed webhook fields only trigger a server-side lookup. Every applied
    // status, including failure and refund, comes from the validated order.
    const verification = await verifyPaymentWithProvider(payment);
    if (!verification.valid) {
      eventRecord.processingStatus = 'ignored';
      eventRecord.lastError = verification.reason;
      eventRecord.processedAt = new Date();
      await eventRecord.save();
      return res.status(200).json({
        received: true,
        verified: false,
        status: 'pending',
        reason: verification.reason,
      });
    }

    if (['paid', 'failed', 'cancelled', 'expired', 'refunded'].includes(verification.status)) {
      await applyPaymentStatus({ payment, verification });
    }

    eventRecord.processingStatus = 'processed';
    eventRecord.processedAt = new Date();
    await eventRecord.save();

    await recordAudit({
      actorType: 'system',
      action: `payment.webhook.${verification.status}`,
      resourceType: 'Payment',
      resource: payment._id,
      metadata: { providerEventId, providerStatus: verification.providerStatus || providerStatusRaw },
    });

    return res.status(200).json({
      received: true,
      verified: verification.status !== 'pending',
      status: verification.status,
    });
  } catch (error) {
    eventRecord.processingStatus = 'failed';
    eventRecord.lastError = String(error?.message || 'processing error').slice(0, 500);
    eventRecord.processedAt = new Date();
    try {
      await eventRecord.save();
    } catch (saveError) {
      console.error('Could not persist Cashfree webhook failure state:', { name: saveError.name || 'Error' });
    }
    // A 500 asks Cashfree to retry; the unique index keeps the retry idempotent.
    return res.status(500).json({ message: 'Webhook processing failed' });
  }
};
