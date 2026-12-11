import mongoose from 'mongoose';

const tournamentEventSchema = new mongoose.Schema({
  key: { type: String, required: true, trim: true, lowercase: true },
  name: { type: String, required: true, trim: true },
  registrationType: { type: String, enum: ['Team', 'Individual'], required: true },
  eventType: { type: String, enum: ['team', 'individual', 'doubles', 'relay', 'mixed-team'], required: true },
  capacity: { type: Number, min: 0, validate: Number.isInteger, default: 0 },
  entryFee: { type: Number, min: 0, default: 0 },
  configurationSnapshot: { type: mongoose.Schema.Types.Mixed, required: true },
}, { _id: false });

const tournamentSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 160 },
    sport: { type: String, required: true, trim: true },
    sportConfigKey: { type: String, trim: true, lowercase: true },
    events: { type: [tournamentEventSchema], default: [] },
    city: { type: String, required: true, trim: true },
    format: { type: String, default: 'Knockout' },
    registrationType: { type: String, enum: ['Team', 'Individual'], default: 'Team' },
    teamCapacity: { type: Number, min: 0, validate: Number.isInteger, default: 0 },
    registeredTeams: { type: Number, default: 0 },
    teamSize: { type: Number, min: 1, validate: Number.isInteger, default: 1 },
    entryFee: { type: Number, default: 0, min: 0 },
    prizePool: { type: String, trim: true, default: '' },
    description: { type: String, trim: true, default: '' },
    image: { type: String, trim: true, default: '' },
    status: { type: String, enum: ['draft', 'open', 'closed', 'live', 'completed', 'cancelled'], default: 'draft' },
    registrationStart: { type: Date },
    registrationDeadline: { type: Date },
    startDate: { type: Date },
    endDate: { type: Date },
    turf: { type: mongoose.Schema.Types.ObjectId, ref: 'Turf', required: true },
    organizer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true }
);

tournamentSchema.pre('validate', function validateTournamentBusinessRules(next) {
  const invalidate = (path, message) => this.invalidate(path, message);

  if (this.teamCapacity !== undefined && this.teamCapacity !== null
    && (!Number.isInteger(this.teamCapacity) || this.teamCapacity < 0)) {
    invalidate('teamCapacity', 'Tournament capacity must be a non-negative integer.');
  }
  if (this.teamSize !== undefined && this.teamSize !== null
    && (!Number.isInteger(this.teamSize) || this.teamSize < 1)) {
    invalidate('teamSize', 'Team size must be an integer of at least 1.');
  }
  if (this.entryFee !== undefined && this.entryFee !== null
    && (!Number.isFinite(this.entryFee) || this.entryFee < 0)) {
    invalidate('entryFee', 'Registration fee cannot be negative.');
  }
  if (this.startDate && this.endDate && this.endDate < this.startDate) {
    invalidate('endDate', 'Tournament end date must be on or after the start date.');
  }
  if (this.registrationStart && this.registrationDeadline && this.registrationDeadline < this.registrationStart) {
    invalidate('registrationDeadline', 'Registration deadline must be on or after the registration start.');
  }
  const registrationCloses = this.registrationDeadline || this.registrationStart;
  if (registrationCloses && this.startDate && this.startDate <= registrationCloses) {
    invalidate('registrationDeadline', 'Registration must close before the tournament starts.');
  }
  next();
});

tournamentSchema.index({ status: 1, startDate: 1 });
tournamentSchema.index({ organizer: 1, status: 1 });
tournamentSchema.index({ turf: 1, startDate: 1 });

const Tournament = mongoose.model('Tournament', tournamentSchema);

export default Tournament;
