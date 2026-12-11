import mongoose from 'mongoose';

const staffApplicationSchema = new mongoose.Schema(
  {
    applicant: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    role: { type: String, enum: ['coach', 'scorer'], required: true },
    tournament: { type: mongoose.Schema.Types.ObjectId, ref: 'Tournament' },
    status: { type: String, enum: ['pending', 'approved', 'rejected', 'withdrawn'], default: 'pending' },
    details: { type: String, trim: true, maxlength: 5000 },
    decisionReason: { type: String, trim: true, maxlength: 1000 },
    reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    reviewedAt: { type: Date },
  },
  { timestamps: true }
);

staffApplicationSchema.index(
  { applicant: 1, role: 1, tournament: 1 },
  { unique: true, partialFilterExpression: { status: 'pending' } }
);
staffApplicationSchema.index({ tournament: 1, status: 1 });

const StaffApplication = mongoose.model('StaffApplication', staffApplicationSchema);

export default StaffApplication;
