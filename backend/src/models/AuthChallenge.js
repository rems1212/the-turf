import mongoose from 'mongoose';

const authChallengeSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    purpose: {
      type: String,
      enum: ['email-verification', 'password-reset', 'email-mfa-login', 'mfa-login', 'mfa-enrollment'],
      required: true,
    },
    codeHash: { type: String, select: false },
    csrfToken: { type: String, select: false },
    setupSecretCiphertext: { type: String, select: false },
    expiresAt: { type: Date, required: true },
    lastSentAt: { type: Date, default: Date.now },
    attempts: { type: Number, min: 0, default: 0 },
    consumedAt: { type: Date },
  },
  { timestamps: true }
);

authChallengeSchema.index({ user: 1, purpose: 1, createdAt: -1 });
authChallengeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const AuthChallenge = mongoose.model('AuthChallenge', authChallengeSchema);

export default AuthChallenge;
