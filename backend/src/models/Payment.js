import mongoose from 'mongoose';

const paymentSchema = new mongoose.Schema(
  {
    payer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    booking: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking' },
    registration: { type: mongoose.Schema.Types.ObjectId, ref: 'Registration' },
    provider: { type: String, trim: true },
    providerOrderId: { type: String, trim: true },
    paymentSessionId: { type: String, trim: true },
    providerPaymentId: { type: String, trim: true },
    // Cashfree returns a distinct status string per stage (e.g. ACTIVE, PAID,
    // EXPIRED, FAILED). Stored verbatim for auditing/reconciliation alongside our
    // normalized `status` enum.
    providerStatus: { type: String, trim: true },
    providerEnvironment: { type: String, enum: ['sandbox', 'production'] },
    amountMinor: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
    currency: { type: String, enum: ['INR'], default: 'INR' },
    status: {
      type: String,
      enum: ['created', 'pending', 'authorized', 'paid', 'failed', 'cancelled', 'expired', 'refunded'],
      default: 'created',
    },
    paidAt: { type: Date },
    failedAt: { type: Date },
    refundedAt: { type: Date },
    failureReason: { type: String, trim: true, maxlength: 500 },
  },
  { timestamps: true }
);

paymentSchema.pre('validate', function validatePayable(next) {
  if (Boolean(this.booking) === Boolean(this.registration)) {
    this.invalidate('booking', 'A payment must reference exactly one booking or registration.');
  }
  if ((this.providerOrderId || this.providerPaymentId) && !this.provider) {
    this.invalidate('provider', 'Provider is required when provider payment identifiers are set.');
  }
  next();
});

paymentSchema.index(
  { provider: 1, providerOrderId: 1 },
  { unique: true, partialFilterExpression: { providerOrderId: { $exists: true } } }
);
paymentSchema.index(
  { provider: 1, providerPaymentId: 1 },
  { unique: true, partialFilterExpression: { providerPaymentId: { $exists: true } } }
);
paymentSchema.index({ booking: 1, createdAt: -1 });
paymentSchema.index({ registration: 1, createdAt: -1 });
paymentSchema.index({ payer: 1, createdAt: -1 });

// A single booking/registration may have at most one non-terminal payment intent
// pending at a time, but historical (failed/cancelled/expired/refunded) rows are
// retained for audit. Duplicate *order creation* is prevented in the service
// layer by reusing an existing open payment rather than by this index.

const Payment = mongoose.model('Payment', paymentSchema);

export default Payment;
