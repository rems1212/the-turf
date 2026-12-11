import mongoose from 'mongoose';

const teamMembershipSchema = new mongoose.Schema(
  {
    team: { type: mongoose.Schema.Types.ObjectId, ref: 'Team', required: true },
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    role: { type: String, enum: ['member', 'captain'], default: 'member' },
    playerRole: { type: String, trim: true, maxlength: 80 },
    position: { type: String, trim: true, maxlength: 80 },
    specialization: { type: String, trim: true, maxlength: 80 },
    lineupStatus: { type: String, enum: ['starter', 'substitute', 'reserve'] },
    status: { type: String, enum: ['active', 'removed'], default: 'active' },
  },
  { timestamps: true }
);

teamMembershipSchema.index(
  { team: 1, user: 1 },
  { unique: true, partialFilterExpression: { status: 'active' } }
);
teamMembershipSchema.index(
  { team: 1 },
  { unique: true, partialFilterExpression: { role: 'captain', status: 'active' } }
);
teamMembershipSchema.index({ user: 1, status: 1 });
teamMembershipSchema.index({ team: 1, status: 1 });

const TeamMembership = mongoose.model('TeamMembership', teamMembershipSchema);

export default TeamMembership;
