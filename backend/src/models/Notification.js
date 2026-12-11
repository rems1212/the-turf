import mongoose from 'mongoose';

const notificationSchema = new mongoose.Schema(
  {
    recipient: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    type: { type: String, required: true, trim: true },
    message: { type: String, required: true, trim: true, maxlength: 2000 },
    resourceModel: {
      type: String,
      enum: ['User', 'Turf', 'Tournament', 'Team', 'Registration', 'Booking', 'Payment', 'StaffApplication', 'Match'],
    },
    resource: { type: mongoose.Schema.Types.ObjectId, refPath: 'resourceModel' },
    // Optional idempotency key so a retried business operation (webhook retry,
    // repeated request) cannot create duplicate notifications for one recipient.
    dedupeKey: { type: String, trim: true },
    readAt: { type: Date },
  },
  { timestamps: true }
);

notificationSchema.pre('validate', function validateResource(next) {
  if (Boolean(this.resource) !== Boolean(this.resourceModel)) {
    this.invalidate('resource', 'Resource ID and resource model must be provided together.');
  }
  next();
});

notificationSchema.index({ recipient: 1, readAt: 1, createdAt: -1 });
notificationSchema.index(
  { recipient: 1, dedupeKey: 1 },
  { unique: true, partialFilterExpression: { dedupeKey: { $exists: true, $type: 'string' } } }
);

const Notification = mongoose.model('Notification', notificationSchema);

export default Notification;
