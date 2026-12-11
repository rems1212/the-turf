import mongoose from 'mongoose';

const bookingSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    turf: { type: mongoose.Schema.Types.ObjectId, ref: 'Turf', required: true },
    date: { type: Date, required: true },
    sport: { type: String, required: true, trim: true },
    fromTime: { type: String, required: true, match: /^([01]\d|2[0-3]):[0-5]\d$/ },
    toTime: { type: String, required: true, match: /^([01]\d|2[0-3]):[0-5]\d$/ },
    customerName: { type: String, required: true, trim: true },
    phone: { type: String, required: true, trim: true },
    email: { type: String, required: true, lowercase: true, trim: true },
    bookingReference: { type: String, trim: true },
    slots: { type: Number, min: 1, validate: Number.isInteger, default: 1 },
    status: { type: String, enum: ['pending', 'approved', 'rejected', 'cancelled', 'completed'], default: 'pending' },
    paymentMethod: { type: String, enum: ['cash', 'online'], required: true },
    paymentStatus: { type: String, enum: ['pending', 'authorized', 'paid', 'failed', 'refunded'], default: 'pending' },
    amount: { type: Number, min: 0, default: 0 },
    // The most recent payment intent created for this booking (online method).
    payment: { type: mongoose.Schema.Types.ObjectId, ref: 'Payment' },
    notes: { type: String, trim: true },
  },
  { timestamps: true }
);

bookingSchema.pre('validate', function validateInterval(next) {
  if (this.fromTime && this.toTime && this.toTime <= this.fromTime) {
    this.invalidate('toTime', 'End time must be after start time.');
  }
  next();
});

bookingSchema.index({ user: 1, createdAt: -1 });
bookingSchema.index({ turf: 1, date: 1, status: 1, fromTime: 1, toTime: 1 });

const Booking = mongoose.model('Booking', bookingSchema);

export default Booking;
