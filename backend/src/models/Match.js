import mongoose from 'mongoose';

const matchSchema = new mongoose.Schema(
  {
    tournament: { type: mongoose.Schema.Types.ObjectId, ref: 'Tournament', required: true },
    teamA: { type: mongoose.Schema.Types.ObjectId, ref: 'Team', required: true },
    teamB: { type: mongoose.Schema.Types.ObjectId, ref: 'Team', required: true },
    turf: { type: mongoose.Schema.Types.ObjectId, ref: 'Turf' },
    round: { type: String, required: true, trim: true },
    scheduledAt: { type: Date, required: true },
    status: { type: String, enum: ['upcoming', 'live', 'completed', 'cancelled'], default: 'upcoming' },
    scoreA: { type: Number, min: 0 },
    scoreB: { type: Number, min: 0 },
    winner: { type: mongoose.Schema.Types.ObjectId, ref: 'Team' },
    recordedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

matchSchema.pre('validate', function validateTeams(next) {
  if (this.teamA && this.teamB && this.teamA.equals(this.teamB)) {
    this.invalidate('teamB', 'A match must have two different teams.');
  }
  if (this.winner && !this.winner.equals(this.teamA) && !this.winner.equals(this.teamB)) {
    this.invalidate('winner', 'The winner must be one of the teams in the match.');
  }
  next();
});

matchSchema.index({ tournament: 1, scheduledAt: 1 });
matchSchema.index({ teamA: 1, scheduledAt: 1 });
matchSchema.index({ teamB: 1, scheduledAt: 1 });

const Match = mongoose.model('Match', matchSchema);

export default Match;
