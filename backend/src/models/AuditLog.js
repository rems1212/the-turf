import mongoose from 'mongoose';

const auditLogSchema = new mongoose.Schema(
  {
    actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    actorType: { type: String, enum: ['user', 'system'], default: 'user' },
    action: { type: String, required: true, trim: true },
    resourceType: {
      type: String,
      enum: ['User', 'Turf', 'Tournament', 'Team', 'Registration', 'Booking', 'Payment', 'StaffApplication', 'Match', 'SportConfiguration'],
      required: true,
    },
    resource: { type: mongoose.Schema.Types.ObjectId, required: true },
    metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

auditLogSchema.pre('validate', function validateActor(next) {
  if (this.actorType === 'user' && !this.actor) {
    this.invalidate('actor', 'User audit events must reference an actor.');
  }
  if (this.actorType === 'system' && this.actor) {
    this.invalidate('actor', 'System audit events cannot reference a user actor.');
  }
  next();
});

auditLogSchema.index({ actor: 1, createdAt: -1 });
auditLogSchema.index({ resourceType: 1, resource: 1, createdAt: -1 });

const AuditLog = mongoose.model('AuditLog', auditLogSchema);

export default AuditLog;
