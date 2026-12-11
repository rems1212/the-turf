import Tournament from '../models/Tournament.js';
import mongoose from 'mongoose';
import Turf from '../models/Turf.js';
import TournamentInterest from '../models/TournamentInterest.js';
import Registration from '../models/Registration.js';
import SportConfiguration from '../models/SportConfiguration.js';
import { assertAllowedQuery, parseDate, parsePagination, parseSearch, parseSort } from '../utils/publicQuery.js';
import {
  assertTournamentOrdering,
  httpError,
  validateTournamentPayload,
} from '../utils/tournamentValidation.js';
import { notifyUser, recordAudit } from '../utils/adminActivity.js';
import { reserveActiveSportWrite } from '../utils/sportWriteFence.js';

const PUBLIC_TURF_FIELDS = 'name city sport area address locationLabel openingHours images features pricePerHour status';

// Statuses that a public visitor may never see. Organizer dashboards bypass this
// filter through the dedicated /mine endpoint.
const HIDDEN_STATUSES = ['draft', 'cancelled', 'completed'];
// Statuses that accept new registrations.
export const REGISTRATION_OPEN_STATUSES = ['open'];

export const isTournamentPublic = (tournament) => (
  Boolean(tournament) && !HIDDEN_STATUSES.includes(tournament.status)
);

export const getTournaments = async (req, res, next) => {
  try {
    assertAllowedQuery(req.query, ['page', 'limit', 'q', 'sortBy', 'order', 'sport', 'city', 'status', 'startDateFrom', 'startDateTo']);
    const { page, limit, skip } = parsePagination(req.query);
    const search = parseSearch(req.query.q);
    const sort = parseSort(req.query, ['name', 'startDate', 'createdAt'], 'startDate');
    const filters = { status: { $nin: HIDDEN_STATUSES } };
    for (const field of ['sport', 'city']) {
      if (req.query[field] !== undefined) {
        if (typeof req.query[field] !== 'string' || req.query[field].length > 100) {
          return res.status(400).json({ message: `${field} filter is invalid` });
        }
        filters[field] = new RegExp(`^${req.query[field].trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
      }
    }
    if (req.query.status !== undefined) {
      if (!['open', 'closed', 'live'].includes(req.query.status)) {
        return res.status(400).json({ message: 'Status filter is invalid' });
      }
      filters.status = req.query.status;
    }
    const startDateFrom = parseDate(req.query.startDateFrom, 'startDateFrom');
    const startDateTo = parseDate(req.query.startDateTo, 'startDateTo');
    if (startDateFrom || startDateTo) {
      filters.startDate = {
        ...(startDateFrom ? { $gte: startDateFrom } : {}),
        ...(startDateTo ? { $lte: startDateTo } : {}),
      };
    }
    if (search) {
      const matchingTurfs = await Turf.find({
        status: 'active',
        $or: [{ name: search }, { city: search }, { area: search }],
      }).distinct('_id');
      filters.$or = [
        { name: search },
        { sport: search },
        { city: search },
        { description: search },
        ...(matchingTurfs.length ? [{ turf: { $in: matchingTurfs } }] : []),
      ];
    }
    const [tournaments, total] = await Promise.all([
      Tournament.find(filters)
        .select('-organizer')
        .populate('turf', PUBLIC_TURF_FIELDS)
        .sort(sort).skip(skip).limit(limit),
      Tournament.countDocuments(filters),
    ]);
    return res.json({ tournaments, pagination: { page, limit, total, pages: Math.ceil(total / limit) } });
  } catch (error) {
    return next(error);
  }
};

// Tournaments owned/created by the authenticated organizer. Returns drafts too so
// the authorized dashboard sees everything it created.
export const getMyTournaments = async (req, res, next) => {
  try {
    const tournaments = await Tournament.find({ organizer: req.user._id })
      .populate('turf', PUBLIC_TURF_FIELDS)
      .sort({ createdAt: -1 });
    const counts = await Registration.aggregate([
      {
        $match: {
          tournament: { $in: tournaments.map(({ _id }) => _id) },
          status: { $in: ['pending_payment', 'pending', 'confirmed', 'approved'] },
        },
      },
      { $group: { _id: '$tournament', count: { $sum: 1 } } },
    ]);
    const countByTournament = new Map(counts.map((row) => [String(row._id), row.count]));
    return res.json({
      tournaments: tournaments.map((tournament) => ({
        ...tournament.toObject(),
        registrationCount: countByTournament.get(String(tournament._id)) || 0,
      })),
    });
  } catch (error) {
    return next(error);
  }
};

export const getTournament = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.tournamentId)) {
      return res.status(404).json({ message: 'Tournament not found' });
    }
    const tournament = await Tournament.findOne({
      _id: req.params.tournamentId,
      status: { $nin: HIDDEN_STATUSES },
    })
      .select('-organizer')
      .populate('turf', PUBLIC_TURF_FIELDS);
    if (!tournament) return res.status(404).json({ message: 'Tournament not found' });
    return res.json({ tournament });
  } catch (error) {
    return next(error);
  }
};

// Resolve and authorize the requested turf. The selected turf must exist, be
// active, and belong to the acting owner (admins may use any turf). This is the
// same rule enforced on create and update so a tournament can never reference a
// turf the organizer does not own.
const resolveAuthorizedTurf = async (turfId, user) => {
  const turf = await Turf.findOne({ _id: turfId }).select('_id owner status');
  if (!turf) throw httpError(404, 'An active turf is required for this tournament');
  if (turf.status !== 'active') throw httpError(400, 'The selected turf is not active');
  if (user.role === 'turf-owner' && String(turf.owner) !== String(user._id)) {
    throw httpError(403, 'You can only use your own turf for this tournament');
  }
  return turf;
};

const applyTournamentSportConfiguration = async (tournament, payload, { creating = false, session } = {}) => {
  const currentSportKey = tournament.sportConfigKey || '';
  const requestedSportKey = payload.sportConfigKey || currentSportKey;
  const currentEventKeys = tournament.events.map(({ key }) => key);
  const selectedEventKeys = payload.selectedEventKeys
    || (String(requestedSportKey) === String(currentSportKey) ? currentEventKeys : []);
  const currentOverrides = Object.fromEntries(tournament.events.map((event) => [
    event.key,
    event.configurationSnapshot?.tournamentOverrides || {},
  ]));
  const overrides = { ...currentOverrides, ...(payload.eventOverrides || {}) };
  const configurationChanged = creating
    || (payload.sportConfigKey !== undefined && payload.sportConfigKey !== currentSportKey)
    || (payload.sport !== undefined && payload.sport.trim().toLowerCase() !== tournament.sport.trim().toLowerCase())
    || JSON.stringify(selectedEventKeys) !== JSON.stringify(currentEventKeys)
    || JSON.stringify(overrides) !== JSON.stringify(currentOverrides);
  if (!creating && !configurationChanged) {
    for (const event of tournament.events) {
      const eventOverrides = event.configurationSnapshot?.tournamentOverrides || {};
      if (payload.teamCapacity !== undefined && eventOverrides.capacity === undefined) {
        event.capacity = payload.teamCapacity;
      }
      if (payload.entryFee !== undefined && eventOverrides.entryFee === undefined) {
        event.entryFee = payload.entryFee;
      }
    }
    const unpaidTeamEvent = tournament.events.find((event) => (
      ['open', 'closed', 'live'].includes(tournament.status)
      && event.registrationType === 'Team'
      && event.entryFee <= 0
    ));
    if (unpaidTeamEvent) {
      throw httpError(400, `A registration fee greater than 0 is required for the ${unpaidTeamEvent.name} event`);
    }
    return;
  }
  const sportKey = requestedSportKey;
  if (!sportKey) {
    if (payload.selectedEventKeys || payload.eventOverrides) {
      throw httpError(400, 'A sport configuration is required for tournament events');
    }
    return;
  }

  if (!selectedEventKeys.length) {
    throw httpError(400, 'Select at least one event when configuring a tournament sport');
  }
  let sportQuery = SportConfiguration.findOne({ key: sportKey });
  if (session) sportQuery = sportQuery.session(session);
  const sport = await sportQuery.lean();
  if (!sport) throw httpError(400, 'The selected sport configuration was not found');
  if (configurationChanged && !sport.active) {
    throw httpError(400, 'The selected sport is inactive');
  }
  if (configurationChanged) {
    await reserveActiveSportWrite({ sport, session });
  }
  if (String(tournament.sport).trim().toLowerCase() !== sport.name.trim().toLowerCase()) {
    throw httpError(400, 'Tournament sport must match the selected sport configuration');
  }

  const unknownEvent = selectedEventKeys.find((key) => !sport.formats.some((format) => format.key === key));
  if (unknownEvent) throw httpError(400, `The ${unknownEvent} event is not configured for ${sport.name}`);

  const selectedEvents = selectedEventKeys.map((key) => {
    const format = sport.formats.find((item) => item.key === key);
    const tournamentOverrides = overrides[key] || {};
    const formatSnapshot = JSON.parse(JSON.stringify(format));
    const effectiveFormat = { ...formatSnapshot, ...JSON.parse(JSON.stringify(tournamentOverrides)) };
    if (tournamentOverrides.ageCategoryKey) {
      const ageCategory = sport.ageCategories.find(({ key: categoryKey }) => categoryKey === tournamentOverrides.ageCategoryKey);
      if (!ageCategory) throw httpError(400, `${format.name} uses an unknown age category`);
      effectiveFormat.ageCategory = {
        key: ageCategory.key,
        label: ageCategory.label,
        minimumAge: ageCategory.minimumAge,
        maximumAge: ageCategory.maximumAge,
      };
    } else {
      delete effectiveFormat.ageCategory;
    }
    if (effectiveFormat.minimumPlayers && effectiveFormat.maximumPlayers
      && effectiveFormat.minimumPlayers > effectiveFormat.maximumPlayers) {
      throw httpError(400, `${format.name} minimum participants cannot exceed its maximum`);
    }
    if (effectiveFormat.startingPlayers && effectiveFormat.squadSize
      && effectiveFormat.startingPlayers > effectiveFormat.squadSize) {
      throw httpError(400, `${format.name} starting players cannot exceed its squad size`);
    }
    if (effectiveFormat.genderEligibility === 'mixed' && effectiveFormat.mixedComposition?.length
      && effectiveFormat.minimumPlayers
      && effectiveFormat.mixedComposition.reduce((total, item) => total + item.count, 0) !== effectiveFormat.minimumPlayers) {
      throw httpError(400, `${format.name} mixed composition must match its minimum participant count`);
    }
    if (effectiveFormat.weaponCategories?.length) {
      const disciplineKeys = new Set();
      for (const discipline of effectiveFormat.disciplines || []) {
        if (disciplineKeys.has(discipline.key)
          || !effectiveFormat.weaponCategories.includes(discipline.weaponCategory)) {
          throw httpError(400, `${format.name} has an invalid weapon category and discipline configuration`);
        }
        disciplineKeys.add(discipline.key);
      }
      if (!disciplineKeys.size) throw httpError(400, `${format.name} must include at least one shooting discipline`);
    }
    const configurationSnapshot = {
      sportKey: sport.key,
      sportName: sport.name,
      configVersion: sport.configVersion,
      capturedAt: new Date().toISOString(),
      officialReferences: sport.officialReferences,
      masterFormat: formatSnapshot,
      format: effectiveFormat,
      tournamentOverrides,
    };
    return {
      key: format.key,
      name: format.name,
      registrationType: format.registrationType,
      eventType: format.eventType,
      capacity: tournamentOverrides.capacity ?? tournament.teamCapacity ?? 0,
      entryFee: tournamentOverrides.entryFee ?? tournament.entryFee ?? 0,
      configurationSnapshot,
    };
  });

  tournament.sportConfigKey = sport.key;
  tournament.events = selectedEvents;
  tournament.registrationType = selectedEvents[0].registrationType;
  tournament.format = selectedEvents.map(({ name }) => name).join(', ');
  if (['open', 'closed', 'live'].includes(tournament.status)) {
    const unpaidTeamEvent = selectedEvents.find((event) => (
      event.registrationType === 'Team' && event.entryFee <= 0
    ));
    if (unpaidTeamEvent) {
      throw httpError(400, `A registration fee greater than 0 is required for the ${unpaidTeamEvent.name} event`);
    }
  }
};

export const createTournament = async (req, res, next) => {
  try {
    const payload = validateTournamentPayload(req.body);
    const turf = await resolveAuthorizedTurf(payload.turf, req.user);

    const { selectedEventKeys, eventOverrides, ...storedPayload } = payload;
    const tournament = new Tournament({ ...storedPayload, turf: turf._id, organizer: req.user._id });
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        await applyTournamentSportConfiguration(tournament, { ...payload, selectedEventKeys, eventOverrides }, { creating: true, session });
        await tournament.save({ session });
      });
    } finally {
      await session.endSession();
    }
    if (req.user.role === 'admin') {
      await recordAudit({
        actor: req.user._id,
        action: 'tournament.created',
        resourceType: 'Tournament',
        resource: tournament._id,
      });
    }
    return res.status(201).json({ tournament });
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ message: 'A tournament with these details already exists' });
    if (error.status) return res.status(error.status).json({ message: error.message });
    if (error.name === 'ValidationError') {
      return res.status(400).json({ message: Object.values(error.errors)[0]?.message || 'Invalid tournament details' });
    }
    return next(error);
  }
};

export const updateTournament = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.tournamentId)) {
      return res.status(404).json({ message: 'Tournament not found' });
    }
    const payload = validateTournamentPayload(req.body, { partial: true });
    if (payload.turf !== undefined) {
      const turf = await resolveAuthorizedTurf(payload.turf, req.user);
      payload.turf = turf._id;
    }
    const { selectedEventKeys, eventOverrides, ...storedPayload } = payload;
    const session = await mongoose.startSession();
    let tournament;
    let previousStatus;
    try {
      await session.withTransaction(async () => {
        tournament = await Tournament.findById(req.params.tournamentId).session(session);
        if (!tournament) throw httpError(404, 'Tournament not found');
        if (req.user.role !== 'admin' && String(tournament.organizer) !== String(req.user._id)) {
          throw httpError(403, 'You can only modify your own tournaments');
        }
        previousStatus = tournament.status;
        Object.assign(tournament, storedPayload);
        await applyTournamentSportConfiguration(tournament, { ...payload, selectedEventKeys, eventOverrides }, { session });
        assertTournamentOrdering(tournament);
        await tournament.save({ session });
      });
    } finally {
      await session.endSession();
    }
    if (req.user.role === 'admin') {
      const recipients = await Registration.find({
        tournament: tournament._id,
        status: { $in: ['pending_payment', 'pending', 'confirmed', 'approved'] },
      }).distinct('user');
      const message = payload.status && payload.status !== previousStatus
        ? `${tournament.name} status changed to ${tournament.status} by an administrator.`
        : `An administrator updated details for ${tournament.name}.`;
      await Promise.all([
        recordAudit({
          actor: req.user._id,
          action: payload.status && payload.status !== previousStatus ? `tournament.status-${tournament.status}` : 'tournament.updated',
          resourceType: 'Tournament',
          resource: tournament._id,
          metadata: { fields: Object.keys(req.body), fromStatus: previousStatus, toStatus: tournament.status },
        }),
        ...[...new Set([String(tournament.organizer), ...recipients.map(String)])].map((recipient) => notifyUser({
          recipient,
          type: 'tournament-updated-by-admin',
          message,
          resourceModel: 'Tournament',
          resource: tournament._id,
        })),
      ]);
    }
    return res.json({ tournament });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ message: error.message });
    if (error.name === 'ValidationError') {
      return res.status(400).json({ message: Object.values(error.errors)[0]?.message || 'Invalid tournament details' });
    }
    return next(error);
  }
};

// ---------------------------------------------------------------------------
// Interests
// ---------------------------------------------------------------------------

// A tournament is "interesting" only while it exists and is not in a terminal
// state. The same policy is applied on create so no inconsistent records exist.
const assertInterestingTournament = async (tournamentId) => {
  if (!mongoose.isValidObjectId(tournamentId)) throw httpError(404, 'Tournament not found');
  const tournament = await Tournament.findById(tournamentId).select('_id status registrationDeadline startDate');
  if (!tournament) throw httpError(404, 'Tournament not found');
  if (['draft', 'cancelled', 'completed'].includes(tournament.status)) {
    throw httpError(409, 'This tournament is no longer available for interest');
  }
  return tournament;
};

const interestedTournamentIdsFor = async (userId) => {
  const responses = await TournamentInterest.find({ user: userId })
    .select('tournament response')
    .sort({ createdAt: 1 });
  return responses.map(({ tournament, response }) => ({
    tournamentId: String(tournament),
    response: response || 'interested',
  }));
};

export const getMyInterests = async (req, res, next) => {
  try {
    const responses = await interestedTournamentIdsFor(req.user._id);
    return res.json({
      responses,
      interestedTournamentIds: responses
        .filter(({ response }) => response === 'interested')
        .map(({ tournamentId }) => tournamentId),
    });
  } catch (error) {
    return next(error);
  }
};

export const saveTournamentInterest = async (req, res, next) => {
  try {
    const tournament = await assertInterestingTournament(req.params.tournamentId);
    const response = req.body?.response || 'interested';
    if (!['interested', 'not_interested'].includes(response)) {
      throw httpError(400, 'Response must be interested or not_interested');
    }
    try {
      await TournamentInterest.updateOne(
        { user: req.user._id, tournament: tournament._id },
        {
          $set: { response },
          $setOnInsert: { user: req.user._id, tournament: tournament._id },
        },
        { upsert: true }
      );
    } catch (error) {
      if (error.code !== 11000) throw error;
      await TournamentInterest.updateOne(
        { user: req.user._id, tournament: tournament._id },
        { $set: { response } }
      );
    }
    const responses = await interestedTournamentIdsFor(req.user._id);
    return res.json({
      responses,
      interestedTournamentIds: responses
        .filter(({ response: savedResponse }) => savedResponse === 'interested')
        .map(({ tournamentId }) => tournamentId),
    });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ message: error.message });
    return next(error);
  }
};

export const removeTournamentInterest = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.tournamentId)) {
      return res.status(404).json({ message: 'Tournament not found' });
    }
    await TournamentInterest.deleteOne({ user: req.user._id, tournament: req.params.tournamentId });
    const responses = await interestedTournamentIdsFor(req.user._id);
    return res.json({
      responses,
      interestedTournamentIds: responses
        .filter(({ response }) => response === 'interested')
        .map(({ tournamentId }) => tournamentId),
    });
  } catch (error) {
    return next(error);
  }
};
