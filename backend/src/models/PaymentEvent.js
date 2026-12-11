import mongoose from 'mongoose';

const paymentEventSchema = new mongoose.Schema(
  {
    payment: { type: mongoose.Schema.Types.ObjectId, ref: 'Payment' },
    provider: { type: String, required: true, trim: true },
    providerEventId: { type: String, required: true, trim: true },
    eventType: { type: String, required: true, trim: true },
    // Cashfree's x-webhook-signature for this delivery, recorded so a replay can
    // be recognized. Deliberately NOT the secret key or the full raw body.
    signatureHash: { type: String, trim: true },
    processedAt: { type: Date },
    processingStatus: { type: String, enum: ['received', 'processing', 'processed', 'failed', 'ignored'], default: 'received' },
    lastError: { type: String, trim: true, maxlength: 500 },
  },
  { timestamps: true }
);

paymentEventSchema.index({ provider: 1, providerEventId: 1 }, { unique: true });
paymentEventSchema.index({ payment: 1, createdAt: 1 });

const PaymentEvent = mongoose.model('PaymentEvent', paymentEventSchema);

export default PaymentEvent;
