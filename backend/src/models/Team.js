import mongoose from 'mongoose';

const teamSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    normalizedName: { type: String, required: true, trim: true, lowercase: true },
    sport: { type: String, required: true, trim: true },
    rosterFormatKey: { type: String, trim: true, lowercase: true },
    teamFormation: { type: String, trim: true, maxlength: 80 },
    description: { type: String, trim: true, maxlength: 500, default: '' },
    creator: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    turf: { type: mongoose.Schema.Types.ObjectId, ref: 'Turf' },
    logo: { type: String, trim: true },
    guestMembers: [{
      name: { type: String, required: true, trim: true },
      email: { type: String, trim: true, lowercase: true },
      mobile: { type: String, trim: true },
      age: { type: Number, min: 1, max: 120 },
      gender: { type: String, enum: ['male', 'female', 'other'] },
      playerRole: { type: String, trim: true, maxlength: 80 },
      position: { type: String, trim: true, maxlength: 80 },
      specialization: { type: String, trim: true, maxlength: 80 },
      lineupStatus: { type: String, enum: ['starter', 'substitute', 'reserve'] },
    }],
    captainDetails: {
      name: { type: String, trim: true },
      bankDetails: {
        bankName: { type: String, trim: true },
        accountNumber: { type: String, trim: true },
        ifscCode: { type: String, trim: true },
      },
    },
    status: { type: String, enum: ['active', 'archived'], default: 'active' },
  },
  { timestamps: true }
);

teamSchema.pre('validate', function normalizeTeamName(next) {
  this.normalizedName = this.name?.trim().replace(/\s+/g, ' ').toLowerCase() || '';
  next();
});

teamSchema.index({ creator: 1, turf: 1, normalizedName: 1 }, { unique: true });
teamSchema.index({ turf: 1, status: 1 });

const Team = mongoose.model('Team', teamSchema);

export default Team;
