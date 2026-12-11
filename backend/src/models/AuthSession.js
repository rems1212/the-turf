import mongoose from 'mongoose';

const authSessionSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    tokenHash: { type: String, required: true, unique: true, select: false },
    csrfToken: { type: String, required: true, select: false },
    expiresAt: { type: Date, required: true },
    lastSeenAt: { type: Date, required: true },
    mfaVerified: { type: Boolean, default: false },
  },
  { timestamps: true }
);

authSessionSchema.index({ user: 1, expiresAt: 1 });
authSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const AuthSession = mongoose.model('AuthSession', authSessionSchema);

export default AuthSession;
