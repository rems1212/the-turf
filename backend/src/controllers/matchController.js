import mongoose from 'mongoose';
import Match from '../models/Match.js';
import Registration from '../models/Registration.js';
import Team from '../models/Team.js';
import TeamMembership from '../models/TeamMembership.js';
import Tournament from '../models/Tournament.js';
import { notifyUser, recordAudit } from '../utils/adminActivity.js';
import { resolveTournamentSportConfiguration } from '../utils/tournamentSportConfiguration.js';
import { reserveActiveSportWrite } from '../utils/sportWriteFence.js';

const httpError = (status, message) => Object.assign(new Error(message), { status });
const activeRegistrationStatuses = ['confirmed', 'approved'];
const editableFields = new Set([
  'tournamentId', 'teamA', 'teamB', 'round', 'scheduledAt',
  'status', 'scoreA', 'scoreB', 'winner',
]);

const populateMatch = (query) => query
  .populate('tournament', 'name sport')
  .populate('teamA', 'name sport')
  .populate('teamB', 'name sport')
  .populate('turf', 'name city area');

const serializeMatch = (match) => ({
  id: String(match._id),
  tournament: match.tournament,
  tournamentId: String(match.tournament?._id || match.tournament),
  teamA: match.teamA,
  teamB: match.teamB,
  turf: match.turf,
  round: match.round,
  scheduledAt: match.scheduledAt,
  status: match.status,
  scoreA: match.scoreA ?? null,
  scoreB: match.scoreB ?? null,
  winner: match.winner,
});

const notifyMatchParticipants = async (match, actorId, action) => {
  const teamIds = [match.teamA, match.teamB]
    .map((team) => team?._id || team)
    .filter(Boolean);
  const [memberIds, creatorIds] = await Promise.all([
    TeamMembership.distinct('user', { team: { $in: teamIds }, status: 'active' }),
    Team.distinct('creator', { _id: { $in: teamIds } }),
  ]);
  const recipients = [...new Set([...memberIds, ...creatorIds].map(String))];
  const matchName = `${match.teamA?.name || 'Team A'} vs ${match.teamB?.name || 'Team B'}`;
  const message = action === 'match.cancelled'
    ? `${matchName} in ${match.tournament?.name || 'your tournament'} was cancelled by an administrator.`
    : `${matchName} in ${match.tournament?.name || 'your tournament'} was ${action === 'match.scheduled' ? 'scheduled' : 'updated'} by an administrator.`;
  await Promise.all([
    recordAudit({
      actor: actorId,
      action,
      resourceType: 'Match',
      resource: match._id,
      metadata: { status: match.status },
    }),
    ...recipients.map((recipient) => notifyUser({
      recipient,
      type: action.replace('.', '-'),
      message,
      resourceModel: 'Match',
      resource: match._id,
    })),
  ]);
};

const validateSchedule = async ({ tournamentId, teamAId, teamBId, session }) => {
  if (![tournamentId, teamAId, teamBId].every(mongoose.isValidObjectId)) {
    throw httpError(400, 'Select a valid tournament and two registered teams.');
  }
  if (String(teamAId) === String(teamBId)) {
    throw httpError(400, 'A match must have two different teams.');
  }
  let tournamentQuery = Tournament.findById(tournamentId)
    .select('_id sport sportConfigKey events turf status');
  if (session) tournamentQuery = tournamentQuery.session(session);
  const tournament = await tournamentQuery;
  if (!tournament || ['cancelled', 'completed'].includes(tournament.status)) {
    throw httpError(400, 'Select an active tournament.');
  }
  const sport = await resolveTournamentSportConfiguration(tournament, { session });
  if (!sport.active) {
    throw httpError(400, 'The tournament sport is inactive; new match scheduling and rescheduling are unavailable.');
  }
  const teams = await Team.find({
    _id: { $in: [teamAId, teamBId] },
    status: 'active',
  }).select('_id sport');
  if (teams.length !== 2 || teams.some((team) => team.sport.toLowerCase() !== tournament.sport.toLowerCase())) {
    throw httpError(400, 'Both teams must be active and match the tournament sport.');
  }
  const registeredTeams = await Registration.distinct('team', {
    tournament: tournament._id,
    team: { $in: [teamAId, teamBId] },
    status: { $in: activeRegistrationStatuses },
  });
  if (registeredTeams.length !== 2) {
    throw httpError(400, 'Both teams must have a confirmed registration in this tournament before they can be scheduled.');
  }
  return tournament;
};

const validateBody = (body) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw httpError(400, 'Match details are invalid.');
  }
  const unsupported = Object.keys(body).filter((field) => !editableFields.has(field));
  if (unsupported.length) throw httpError(400, `Unsupported match field: ${unsupported.join(', ')}`);
  if (body.round !== undefined
    && (typeof body.round !== 'string' || !body.round.trim() || body.round.length > 60)) {
    throw httpError(400, 'Enter a valid match round.');
  }
  if (body.scheduledAt !== undefined
    && (typeof body.scheduledAt !== 'string' || Number.isNaN(new Date(body.scheduledAt).getTime()))) {
    throw httpError(400, 'Enter a valid match date and time.');
  }
  if (body.status !== undefined && !['upcoming', 'live', 'completed', 'cancelled'].includes(body.status)) {
    throw httpError(400, 'Select a valid match status.');
  }
  for (const field of ['scoreA', 'scoreB']) {
    if (body[field] !== undefined
      && (!Number.isFinite(Number(body[field])) || Number(body[field]) < 0)) {
      throw httpError(400, 'Match scores must be non-negative numbers.');
    }
  }
};

export const getMatches = async (req, res, next) => {
  try {
    const filters = { status: { $in: ['upcoming', 'live', 'completed'] } };
    if (req.query.tournamentId !== undefined) {
      if (!mongoose.isValidObjectId(req.query.tournamentId)) {
        return res.status(400).json({ message: 'Tournament id is invalid.' });
      }
      filters.tournament = req.query.tournamentId;
    }
    const matches = await populateMatch(
      Match.find(filters).sort({ scheduledAt: 1, createdAt: 1 })
    );
    return res.json({ matches: matches.map(serializeMatch) });
  } catch (error) {
    return next(error);
  }
};

export const getMyMatches = async (req, res, next) => {
  try {
    const teamIds = await TeamMembership.find({ user: req.user._id, status: 'active' }).distinct('team');
    if (!teamIds.length) return res.json({ matches: [] });
    const matches = await populateMatch(Match.find({
      status: { $in: ['upcoming', 'live'] },
      $or: [{ teamA: { $in: teamIds } }, { teamB: { $in: teamIds } }],
    }).sort({ scheduledAt: 1 }));
    return res.json({ matches: matches.map(serializeMatch) });
  } catch (error) {
    return next(error);
  }
};

export const getMatchAdminOptions = async (req, res, next) => {
  try {
    const tournaments = await Tournament.find({ status: { $nin: ['cancelled', 'completed'] } })
      .select('name sport status')
      .sort({ startDate: 1, name: 1 });
    const tournamentId = req.query.tournamentId;
    if (tournamentId === undefined) return res.json({ tournaments, teams: [] });
    if (!mongoose.isValidObjectId(tournamentId)) {
      return res.status(400).json({ message: 'Tournament id is invalid.' });
    }
    const registrations = await Registration.find({
      tournament: tournamentId,
      status: { $in: activeRegistrationStatuses },
      team: { $exists: true },
    }).populate('team', 'name sport status');
    const teams = [...new Map(registrations
      .filter(({ team }) => team?.status === 'active')
      .map(({ team }) => [String(team._id), team])).values()];
    return res.json({ tournaments, teams });
  } catch (error) {
    return next(error);
  }
};

export const createMatch = async (req, res, next) => {
  try {
    validateBody(req.body);
    const { tournamentId, teamA, teamB, round, scheduledAt } = req.body;
    if (typeof round !== 'string' || !round.trim() || !scheduledAt) {
      throw httpError(400, 'Tournament, teams, round, date and time are required.');
    }
    const session = await mongoose.startSession();
    let match;
    let tournament;
    try {
      await session.withTransaction(async () => {
        tournament = await validateSchedule({ tournamentId, teamAId: teamA, teamBId: teamB, session });
        const sport = await resolveTournamentSportConfiguration(tournament, { session });
        await reserveActiveSportWrite({ sport, session });
        [match] = await Match.create([{
          tournament: tournament._id,
          turf: tournament.turf,
          teamA,
          teamB,
          round: round.trim(),
          scheduledAt: new Date(scheduledAt),
          status: 'upcoming',
        }], { session });
      });
    } finally {
      await session.endSession();
    }
    const populated = await populateMatch(Match.findById(match._id));
    await notifyMatchParticipants(populated, req.user._id, 'match.scheduled');
    return res.status(201).json({ match: serializeMatch(populated) });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ message: error.message });
    if (error.name === 'ValidationError') {
      return res.status(400).json({ message: Object.values(error.errors)[0]?.message || 'Invalid match details.' });
    }
    return next(error);
  }
};

export const updateMatch = async (req, res, next) => {
  try {
    validateBody(req.body);
    if (!mongoose.isValidObjectId(req.params.matchId)) {
      return res.status(404).json({ message: 'Match not found.' });
    }
    const protectedChange = ['tournamentId', 'teamA', 'teamB', 'scheduledAt']
      .some((field) => req.body[field] !== undefined);
    if (!protectedChange) {
      const match = await Match.findById(req.params.matchId);
      if (!match) return res.status(404).json({ message: 'Match not found.' });
      if (req.body.round !== undefined) match.round = req.body.round.trim();
      if (req.body.status !== undefined) match.status = req.body.status;
      if (req.body.scoreA !== undefined) match.scoreA = Number(req.body.scoreA);
      if (req.body.scoreB !== undefined) match.scoreB = Number(req.body.scoreB);
      if (req.body.winner !== undefined) {
        if (req.body.winner && ![String(match.teamA), String(match.teamB)].includes(String(req.body.winner))) {
          throw httpError(400, 'The winner must be one of the teams in this match.');
        }
        match.winner = req.body.winner || undefined;
      }
      if (match.status === 'completed'
        && (match.scoreA === undefined || match.scoreB === undefined || !match.winner)) {
        throw httpError(400, 'Enter both scores and select the winning team before completing the match.');
      }
      await match.save();
      const populated = await populateMatch(Match.findById(match._id));
      await notifyMatchParticipants(populated, req.user._id, 'match.updated');
      return res.json({ match: serializeMatch(populated) });
    }

    const session = await mongoose.startSession();
    let match;
    try {
      await session.withTransaction(async () => {
        match = await Match.findById(req.params.matchId).session(session);
        if (!match) throw httpError(404, 'Match not found.');
        const tournamentId = req.body.tournamentId || String(match.tournament);
        const teamA = req.body.teamA || String(match.teamA);
        const teamB = req.body.teamB || String(match.teamB);
        const tournament = await validateSchedule({ tournamentId, teamAId: teamA, teamBId: teamB, session });
        const sport = await resolveTournamentSportConfiguration(tournament, { session });
        await reserveActiveSportWrite({ sport, session });
        match.tournament = tournament._id;
        match.turf = tournament.turf;
        match.teamA = teamA;
        match.teamB = teamB;
        if (req.body.scheduledAt !== undefined) match.scheduledAt = new Date(req.body.scheduledAt);
        if (req.body.round !== undefined) match.round = req.body.round.trim();
        if (req.body.status !== undefined) match.status = req.body.status;
        if (req.body.scoreA !== undefined) match.scoreA = Number(req.body.scoreA);
        if (req.body.scoreB !== undefined) match.scoreB = Number(req.body.scoreB);
        if (req.body.winner !== undefined) {
          if (req.body.winner && ![String(match.teamA), String(match.teamB)].includes(String(req.body.winner))) {
            throw httpError(400, 'The winner must be one of the teams in this match.');
          }
          match.winner = req.body.winner || undefined;
        }
        if (match.status === 'completed'
          && (match.scoreA === undefined || match.scoreB === undefined || !match.winner)) {
          throw httpError(400, 'Enter both scores and select the winning team before completing the match.');
        }
        await match.save({ session });
      });
    } finally {
      await session.endSession();
    }
    const populated = await populateMatch(Match.findById(match._id));
    await notifyMatchParticipants(populated, req.user._id, 'match.updated');
    return res.json({ match: serializeMatch(populated) });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ message: error.message });
    if (error.name === 'ValidationError') {
      return res.status(400).json({ message: Object.values(error.errors)[0]?.message || 'Invalid match details.' });
    }
    return next(error);
  }
};

export const cancelMatch = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.matchId)) {
      return res.status(404).json({ message: 'Match not found.' });
    }
    const match = await Match.findByIdAndUpdate(
      req.params.matchId,
      { $set: { status: 'cancelled' } },
      { new: true, runValidators: true }
    );
    if (!match) return res.status(404).json({ message: 'Match not found.' });
    const populated = await populateMatch(Match.findById(match._id));
    await notifyMatchParticipants(populated, req.user._id, 'match.cancelled');
    return res.json({ match: serializeMatch(populated) });
  } catch (error) {
    return next(error);
  }
};
