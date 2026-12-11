import mongoose from 'mongoose';

const availabilitySchema = new mongoose.Schema({
  dayOfWeek: { type: Number, min: 0, max: 6, required: true },
  openingTime: { type: String, required: true, match: /^([01]\d|2[0-3]):[0-5]\d$/ },
  closingTime: { type: String, required: true, match: /^([01]\d|2[0-3]):[0-5]\d$/ },
  active: { type: Boolean, default: true },
}, { _id: false });

const blockedSlotSchema = new mongoose.Schema({
  date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
  sport: { type: String, required: true, trim: true },
  fromTime: { type: String, required: true, match: /^([01]\d|2[0-3]):[0-5]\d$/ },
  toTime: { type: String, required: true, match: /^([01]\d|2[0-3]):[0-5]\d$/ },
  reason: { type: String, trim: true, maxlength: 300, default: '' },
}, { timestamps: true });

blockedSlotSchema.pre('validate', function validateBlockedInterval(next) {
  if (this.fromTime && this.toTime && this.toTime <= this.fromTime) {
    this.invalidate('toTime', 'Blocked slot end time must be after start time.');
  }
  next();
});

availabilitySchema.pre('validate', function validateHours(next) {
  if (this.openingTime && this.closingTime && this.closingTime <= this.openingTime) {
    this.invalidate('closingTime', 'Closing time must be after opening time.');
  }
  next();
});

const turfSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    description: { type: String, trim: true, default: '' },
    city: { type: String, required: true, trim: true },
    sport: { type: String, required: true, trim: true },
    sports: [{ type: String, trim: true }],
    area: { type: String, trim: true },
    address: { type: String, trim: true },
    turfType: { type: String, trim: true },
    dimensions: { type: mongoose.Schema.Types.Mixed },
    openingHours: { type: mongoose.Schema.Types.Mixed },
    locationLabel: { type: String, trim: true },
    turfAddress: { type: mongoose.Schema.Types.Mixed },
    contactNumber: { type: String, trim: true },
    pricePerHour: { type: Number, min: 0, default: 0 },
    paymentQrCode: { type: String, default: '' },
    whatsappQrCode: { type: String, default: '' },
    whatsappNumber: { type: String, trim: true, default: '' },
    turfEmail: { type: String, lowercase: true, trim: true },
    bookingInstructions: { type: String, trim: true },
    rules: { type: String, trim: true },
    rating: { type: Number, default: 0 },
    status: { type: String, enum: ['pending', 'active', 'inactive', 'maintenance'], default: 'active' },
    owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    availability: { type: [availabilitySchema], default: [] },
    blockedSlots: { type: [blockedSlotSchema], default: [] },
    bookingRevision: { type: Number, default: 0, select: false },
    bookingSequence: { type: Number, default: 0, select: false },
    images: [{ type: String }],
    features: [{ type: String }],
  },
  { timestamps: true }
);

turfSchema.index({ owner: 1, status: 1 });
turfSchema.index({ status: 1, city: 1, sports: 1 });

const Turf = mongoose.model('Turf', turfSchema);

export default Turf;
