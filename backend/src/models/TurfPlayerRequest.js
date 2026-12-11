import mongoose from 'mongoose';

const turfPlayerRequestSchema = new mongoose.Schema({
  player: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  turf: { type: mongoose.Schema.Types.ObjectId, ref: 'Turf', required: true },
  sportIds: { type: [String], required: true, validate: (values) => values.length > 0 },
  status: { type: String, enum: ['pending', 'accepted', 'rejected'], default: 'pending' },
  respondedAt: { type: Date, default: null },
}, { timestamps: true });

turfPlayerRequestSchema.index({ player: 1, turf: 1 }, { unique: true });
turfPlayerRequestSchema.index({ turf: 1, status: 1, createdAt: -1 });

const TurfPlayerRequest = mongoose.model('TurfPlayerRequest', turfPlayerRequestSchema);

export default TurfPlayerRequest;
