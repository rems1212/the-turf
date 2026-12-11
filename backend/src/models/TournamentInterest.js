import mongoose from 'mongoose';

const tournamentInterestSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    tournament: { type: mongoose.Schema.Types.ObjectId, ref: 'Tournament', required: true },
    response: { type: String, enum: ['interested', 'not_interested'], default: 'interested', required: true },
  },
  { timestamps: true }
);

tournamentInterestSchema.index({ user: 1, tournament: 1 }, { unique: true });
tournamentInterestSchema.index({ tournament: 1, createdAt: 1 });

const TournamentInterest = mongoose.model('TournamentInterest', tournamentInterestSchema);

export default TournamentInterest;
