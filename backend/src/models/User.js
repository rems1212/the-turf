import mongoose from 'mongoose';

const userSchema = new mongoose.Schema(
  {
    fullName: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    password: { type: String, required: true },
    phone: { type: String, trim: true },
    role: {
      type: String,
      enum: ['player', 'turf-owner', 'scorer', 'coach', 'admin'],
      default: 'player',
    },
    profile: { type: mongoose.Schema.Types.Mixed, default: {} },
    active: { type: Boolean, default: true },
    emailVerifiedAt: { type: Date },
    emailVerificationLastSentAt: { type: Date, select: false },
    mfa: {
      enabled: { type: Boolean, default: false },
      secretCiphertext: { type: String, select: false },
      pendingSecretCiphertext: { type: String, select: false },
      recoveryCodeHashes: { type: [String], select: false, default: [] },
    },
  },
  { timestamps: true }
);

userSchema.index({ role: 1, active: 1 });

const User = mongoose.model('User', userSchema);

export default User;
