import mongoose from 'mongoose';

const partnerConfirmationSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  status: { type: String, enum: ['pending', 'confirmed', 'rejected'], default: 'pending' },
  confirmedAt: { type: Date },
}, { _id: false });

const teamLineupParticipantSchema = new mongoose.Schema({
  memberId: { type: mongoose.Schema.Types.ObjectId, required: true },
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  name: { type: String, required: true, trim: true },
  age: { type: Number, min: 1, max: 120 },
  gender: { type: String, enum: ['male', 'female', 'other'] },
  role: { type: String, trim: true },
  position: { type: String, trim: true },
  specialization: { type: String, trim: true },
  status: { type: String, enum: ['starter', 'reserve'], required: true },
  relayOrder: { type: Number, min: 1, validate: Number.isInteger },
}, { _id: false });

const teamLineupSchema = new mongoose.Schema({
  formation: { type: String, trim: true },
  participants: { type: [teamLineupParticipantSchema], default: [] },
}, { _id: false });

const paymentInitiationSchema = new mongoose.Schema({
  claimId: { type: String, trim: true },
  orderId: { type: String, trim: true },
  leaseExpiresAt: { type: Date },
  writeFence: { type: Number, default: 0 },
}, { _id: false });

const registrationSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    tournament: { type: mongoose.Schema.Types.ObjectId, ref: 'Tournament', required: true },
    eventKey: { type: String, trim: true, lowercase: true, default: 'default' },
    eventName: { type: String, trim: true },
    specialization: { type: String, trim: true, maxlength: 80 },
    weaponCategory: { type: String, trim: true, maxlength: 80 },
    disciplineKey: { type: String, trim: true, lowercase: true, maxlength: 80 },
    teamName: { type: String, trim: true },
    team: { type: mongoose.Schema.Types.ObjectId, ref: 'Team' },
    teamLineup: { type: teamLineupSchema },
    player: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    partnerConfirmations: { type: [partnerConfirmationSchema], default: [] },
    registrationType: { type: String, enum: ['Team', 'Individual'], default: 'Team' },
    participantCount: { type: Number, min: 1, validate: Number.isInteger, default: 1 },
    slotNumber: { type: Number, min: 1, validate: Number.isInteger },
    status: { type: String, enum: ['pending_payment', 'pending', 'confirmed', 'approved', 'rejected', 'cancelled', 'refunded'], default: 'pending' },
    paymentStatus: { type: String, enum: ['free', 'pending', 'initiated', 'paid', 'failed', 'refunded'], default: 'pending' },
    feeAmountMinor: { type: Number, min: 0, validate: Number.isSafeInteger, default: 0 },
    currency: { type: String, enum: ['INR'], default: 'INR' },
    currentPayment: { type: mongoose.Schema.Types.ObjectId, ref: 'Payment', select: false },
    paymentInitiation: { type: paymentInitiationSchema, default: undefined },
    notes: { type: String, trim: true },
  },
  { timestamps: true }
);

registrationSchema.pre('validate', function validateRegistrant(next) {
  const hasTeam = Boolean(this.team);
  const hasPlayer = Boolean(this.player);
  const validRegistrant = this.registrationType === 'Team'
    ? hasTeam && !hasPlayer
    : hasPlayer && !hasTeam;

  if (!validRegistrant) {
    this.invalidate('team', 'A registration must reference exactly one team or individual player matching its registration type.');
  }
  next();
});

// A registration "occupies" a slot/team/player while it is awaiting payment or is
// confirmed/approved. Cancelled, rejected, and refunded registrations release them.
const activeRegistration = { status: { $in: ['pending_payment', 'pending', 'confirmed', 'approved'] } };
registrationSchema.index(
  { tournament: 1, eventKey: 1, team: 1 },
  { unique: true, partialFilterExpression: { ...activeRegistration, team: { $exists: true } }, name: 'tournament_1_eventKey_1_team_1' }
);
registrationSchema.index(
  { tournament: 1, eventKey: 1, player: 1 },
  { unique: true, partialFilterExpression: { ...activeRegistration, player: { $exists: true } }, name: 'tournament_1_eventKey_1_player_1' }
);
registrationSchema.index(
  { tournament: 1, eventKey: 1, slotNumber: 1 },
  { unique: true, partialFilterExpression: { ...activeRegistration, slotNumber: { $exists: true } }, name: 'tournament_1_eventKey_1_slotNumber_1' }
);
registrationSchema.index({ user: 1, createdAt: -1 });

const Registration = mongoose.model('Registration', registrationSchema);

export default Registration;
