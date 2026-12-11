import Registration from '../models/Registration.js';
import Tournament from '../models/Tournament.js';
import Team from '../models/Team.js';
import TeamMembership from '../models/TeamMembership.js';
import Payment from '../models/Payment.js';
import User from '../models/User.js';
import mongoose from 'mongoose';
import { httpError } from '../utils/tournamentValidation.js';
import { isPaymentProviderConfigured, verifyRegistrationPayment } from '../utils/paymentProvider.js';
import { notifyUser, recordAudit } from '../utils/adminActivity.js';
import { validateTeamLineup } from '../utils/teamLineupValidation.js';
import {
  INVALID_EVENT_CONFIGURATION_MESSAGE,
  validateTournamentEventConfiguration,
} from '../utils/tournamentEventConfiguration.js';
import { resolveTournamentSportConfiguration } from '../utils/tournamentSportConfiguration.js';
import { reserveActiveSportWrite } from '../utils/sportWriteFence.js';

// Statuses that occupy a slot / block duplicates. Cancelled, rejected, failed and
// refunded registrations release their slot for rebooking.
const OCCUPYING_STATUSES = ['pending_payment', 'pending', 'confirmed', 'approved'];
const GENERIC_DUPLICATE_MESSAGE = 'That team, player, or tournament slot is already registered';
const confirmedPartnersOnly = {
  partnerConfirmations: { $not: { $elemMatch: { status: { $ne: 'confirmed' } } } },
};
const eventRegistrationScope = (eventKey) => (
  eventKey === 'default'
    ? { $or: [{ eventKey: 'default' }, { eventKey: { $exists: false } }] }
    : { eventKey }
);

const ensureParticipantsAvailable = async ({ userIds, tournamentId, eventKey, session }) => {
  const participantIds = [...new Set(userIds.map(String))];
  if (!participantIds.length) return;

  const teamIds = await TeamMembership.distinct('team', {
    user: { $in: participantIds },
    status: 'active',
  }).session(session);
  const participantReferences = [
    { player: { $in: participantIds } },
    { 'partnerConfirmations.user': { $in: participantIds } },
    { 'teamLineup.participants.user': { $in: participantIds } },
    ...(teamIds.length ? [{ team: { $in: teamIds } }] : []),
  ];
  const existing = await Registration.exists({
    tournament: tournamentId,
    status: { $in: OCCUPYING_STATUSES },
    $and: [
      eventRegistrationScope(eventKey),
      { $or: participantReferences },
    ],
  }).session(session);
  if (existing) {
    throw httpError(409, 'One or more selected participants are already registered for this event');
  }
};

const dateOnly = (value) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
};

// Date-only deadlines remain valid through the end of their calendar day.
const registrationClosedReason = (tournament, now = new Date()) => {
  if (tournament.status !== 'open') return 'Tournament registration is closed';
  const today = dateOnly(now);
  if (tournament.registrationStart) {
    const registrationStart = dateOnly(tournament.registrationStart);
    if (!registrationStart || registrationStart > today) {
      return 'Registration for this tournament has not opened yet';
    }
  }
  const deadline = tournament.registrationDeadline || tournament.startDate;
  if (deadline) {
    const deadlineDate = dateOnly(deadline);
    if (!deadlineDate || deadlineDate < today) {
      return 'The registration deadline for this tournament has passed';
    }
  }
  if (tournament.startDate && new Date(tournament.startDate).getTime() <= now.getTime()) {
    return 'Tournament registration is closed';
  }
  return null;
};

export const getRegistrations = async (req, res, next) => {
  try {
    const teamIds = await TeamMembership.distinct('team', {
      user: req.user._id,
      status: 'active',
    });
    const registrations = await Registration.find({
      $or: [
        { user: req.user._id },
        { 'partnerConfirmations.user': req.user._id },
        ...(teamIds.length ? [{ team: { $in: teamIds } }] : []),
      ],
    })
      .populate('tournament', 'name city sport status entryFee registrationDeadline startDate events')
      .populate('team', 'name sport status')
      .populate('player', 'fullName')
      .populate('partnerConfirmations.user', 'fullName email');
    return res.json({ registrations });
  } catch (error) {
    return next(error);
  }
};

export const getAllRegistrations = async (req, res, next) => {
  try {
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 100));
    const [registrations, total] = await Promise.all([
      Registration.find({})
        .populate('tournament', 'name sport status entryFee registrationType teamCapacity city events')
        .populate('team', 'name sport status')
        .populate('player', 'fullName email')
        .populate('partnerConfirmations.user', 'fullName email')
        .populate('user', 'fullName email')
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
      Registration.countDocuments({}),
    ]);
    return res.json({
      registrations,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    return next(error);
  }
};

export const rejectRegistrationByAdmin = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.registrationId)) {
      return res.status(404).json({ message: 'Registration not found' });
    }
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)
      || Object.keys(req.body).some((key) => key !== 'reason')) {
      return res.status(400).json({ message: 'Only a rejection reason may be submitted.' });
    }
    const reason = typeof req.body.reason === 'string' ? req.body.reason.trim() : '';
    if (reason.length > 500) {
      return res.status(400).json({ message: 'Rejection reason must be 500 characters or fewer.' });
    }
    const registration = await Registration.findById(req.params.registrationId);
    if (!registration) return res.status(404).json({ message: 'Registration not found' });
    if (!['pending', 'pending_payment'].includes(registration.status)
      || ['paid', 'refunded'].includes(registration.paymentStatus)) {
      return res.status(409).json({ message: 'Only unpaid pending registrations can be rejected.' });
    }
    registration.status = 'rejected';
    await registration.save();
    await Promise.all([
      recordAudit({
        actor: req.user._id,
        action: 'registration.rejected',
        resourceType: 'Registration',
        resource: registration._id,
        metadata: { reason },
      }),
      notifyUser({
        recipient: registration.user,
        type: 'registration-rejected',
        message: reason
          ? `Your tournament registration was rejected: ${reason}`
          : 'Your tournament registration was rejected by an administrator.',
        resourceModel: 'Registration',
        resource: registration._id,
      }),
    ]);
    return res.json({ registration });
  } catch (error) {
    if (error.name === 'ValidationError') {
      return res.status(400).json({ message: Object.values(error.errors)[0]?.message || 'Invalid registration update.' });
    }
    return next(error);
  }
};

// Registrations received for a tournament the caller organizes (owner/admin only).
export const getTournamentRegistrations = async (req, res, next) => {
  try {
    const { tournamentId } = req.params;
    if (!mongoose.isValidObjectId(tournamentId)) {
      return res.status(404).json({ message: 'Tournament not found' });
    }
    const tournament = await Tournament.findById(tournamentId).select('organizer');
    if (!tournament) return res.status(404).json({ message: 'Tournament not found' });
    if (req.user.role !== 'admin' && String(tournament.organizer) !== String(req.user._id)) {
      return res.status(403).json({ message: 'You can only view registrations for your own tournaments' });
    }
    const registrations = await Registration.find({ tournament: tournament._id })
      .populate('team', 'name sport status')
      .populate('player', 'fullName email')
      .populate('partnerConfirmations.user', 'fullName email')
      .populate('user', 'fullName email')
      .sort({ createdAt: -1 });
    return res.json({ registrations });
  } catch (error) {
    return next(error);
  }
};

export const getTournamentAvailability = async (req, res, next) => {
  try {
    const { tournamentId } = req.params;
    if (!mongoose.isValidObjectId(tournamentId)) {
      return res.status(404).json({ message: 'Tournament not found' });
    }
    const tournament = await Tournament.findById(tournamentId)
      .select('status startDate registrationDeadline registrationStart teamCapacity registrationType entryFee events');
    if (!tournament) return res.status(404).json({ message: 'Tournament not found' });

    const requestedEventKey = req.query?.eventKey;
    if (tournament.events.length && (typeof requestedEventKey !== 'string' || !requestedEventKey.trim())) {
      return res.status(400).json({ message: 'Select a tournament event' });
    }
    const event = tournament.events.length
      ? tournament.events.find(({ key }) => key === requestedEventKey)
      : null;
    if (tournament.events.length && !event) return res.status(404).json({ message: 'Tournament event not found' });
    const eventKey = event?.key || 'default';
    const capacity = Math.max(0, Number(event?.capacity ?? tournament.teamCapacity) || 0);
    const registrations = await Registration.find({
      tournament: tournament._id,
      ...eventRegistrationScope(eventKey),
      status: { $in: OCCUPYING_STATUSES },
    }).select('slotNumber');
    const occupiedSlots = new Set(registrations.map(({ slotNumber }) => Number(slotNumber)).filter(Number.isInteger));
    const registrationType = event?.registrationType || tournament.registrationType || 'Team';
    const slotLabel = registrationType === 'Individual' ? 'Player' : 'Team';
    const slots = Array.from({ length: capacity }, (_, index) => ({
      slotNumber: index + 1,
      label: `${slotLabel} slot ${index + 1}`,
      available: !occupiedSlots.has(index + 1),
    }));
    const closedReason = registrationClosedReason(tournament);
    return res.json({
      registrationOpen: !closedReason,
      closedReason: closedReason || '',
      eventKey,
      eventName: event?.name || '',
      eventType: event?.eventType || 'team',
      configurationSnapshot: event?.configurationSnapshot || null,
      registrationType,
      entryFee: Number(event?.entryFee ?? tournament.entryFee) || 0,
      capacity,
      availableCount: slots.filter(({ available }) => available).length,
      slots,
    });
  } catch (error) {
    return next(error);
  }
};

// The authoritative tournament fee, read only from the database. The fee is
// stored in major currency units (rupees) and snapshotted onto the registration
// in minor units (paise) so it never drifts from what the organizer configured.
// Only explicit, non-destructive fields may be submitted by the client. Fee and
// payment/registration status are deliberately NOT accepted.
const ALLOWED_REGISTRATION_FIELDS = new Set([
  'tournament', 'eventKey', 'teamId', 'partnerEmails', 'notes', 'registrationType',
  'participantCount', 'slotNumber', 'teamLineup', 'specialization',
  'weaponCategory', 'disciplineKey',
]);

export const createRegistration = async (req, res, next) => {
  const body = req.body || {};
  const unsupported = Object.keys(body).find((key) => !ALLOWED_REGISTRATION_FIELDS.has(key));
  if (unsupported) {
    return res.status(400).json({ message: `Unsupported registration field: ${unsupported}` });
  }

  const {
    tournament: tournamentId, eventKey: requestedEventKey, teamId, partnerEmails = [],
    notes, registrationType, participantCount, slotNumber, teamLineup: submittedTeamLineup, specialization,
    weaponCategory, disciplineKey,
  } = body;
  let teamLineup = submittedTeamLineup;

  if (!mongoose.isValidObjectId(tournamentId)) {
    return res.status(400).json({ message: 'Tournament is required' });
  }
  if (teamId && !mongoose.isValidObjectId(teamId)) {
    return res.status(400).json({ message: 'Select a valid team' });
  }
  if (!Array.isArray(partnerEmails) || partnerEmails.length > 10
    || partnerEmails.some((email) => typeof email !== 'string' || email.trim().length > 254)) {
    return res.status(400).json({ message: 'Partner email addresses are invalid' });
  }
  const parsedSlot = Number(slotNumber);
  if (!Number.isInteger(parsedSlot) || parsedSlot < 1) {
    return res.status(400).json({ message: 'Select a valid tournament slot' });
  }

  const session = await mongoose.startSession();
  let registration;
  try {
    await session.withTransaction(async () => {
      const tournament = await Tournament.findById(tournamentId).session(session);
      if (!tournament) throw httpError(404, 'Tournament not found');

      const closedReason = registrationClosedReason(tournament);
      if (closedReason) throw httpError(409, closedReason);

      const events = Array.isArray(tournament.events) ? tournament.events : [];
      if (!events.length) throw httpError(400, INVALID_EVENT_CONFIGURATION_MESSAGE);
      if (typeof requestedEventKey !== 'string' || !requestedEventKey.trim()) {
        throw httpError(400, 'Select a tournament event');
      }
      const event = events.find((item) => item?.key === requestedEventKey);
      if (!event) throw httpError(404, 'Tournament event not found');
      const format = validateTournamentEventConfiguration(event);
      const sport = await resolveTournamentSportConfiguration(tournament, { event, session });
      if (!sport.active) throw httpError(400, 'The selected sport is inactive');
      await reserveActiveSportWrite({ sport, session });
      const effectiveEventKey = event.key;
      const expectedType = event.registrationType;
      if (registrationType && registrationType !== expectedType) {
        throw httpError(400, 'Registration type does not match this tournament');
      }
      if (expectedType === 'Individual' && req.user.role !== 'player') {
        throw httpError(403, 'Only Player accounts can register for individual events');
      }
      if (expectedType === 'Team' && !teamId) throw httpError(400, 'Select a team for this tournament');
      if (expectedType === 'Individual' && teamId) {
        throw httpError(400, 'Individual registrations cannot reference a team');
      }
      if (expectedType === 'Team' && partnerEmails.length) {
        throw httpError(400, 'Partner emails are only valid for individual event registrations');
      }
      if (expectedType !== 'Team' && submittedTeamLineup !== undefined) {
        throw httpError(400, 'A team lineup can only be submitted for a team event');
      }

      const partnerEmailList = partnerEmails.map((email) => email.trim().toLowerCase());
      if (new Set(partnerEmailList).size !== partnerEmailList.length
        || partnerEmailList.includes(String(req.user.email).toLowerCase())) {
        throw httpError(400, 'Partner email addresses must be unique and cannot include your own email');
      }
      if (specialization !== undefined
        && (typeof specialization !== 'string'
          || specialization.length > 80
          || (format.specializations?.length && !format.specializations.includes(specialization.trim())))) {
        throw httpError(400, 'Select a valid event specialization');
      }
      if (expectedType === 'Individual' && format.specializationRequired && !String(specialization || '').trim()) {
        throw httpError(400, 'Select a specialization for this event');
      }
      if (format.weaponCategories?.length) {
        const selectedDiscipline = format.disciplines?.find(({ key }) => key === disciplineKey);
        if (!format.weaponCategories.includes(weaponCategory)
          || !selectedDiscipline
          || selectedDiscipline.weaponCategory !== weaponCategory) {
          throw httpError(400, 'Select a supported weapon category and discipline for this event');
        }
      } else if (weaponCategory !== undefined || disciplineKey !== undefined) {
        throw httpError(400, 'Weapon category and discipline are only supported for configured shooting events');
      }
      const requiredPartnerCount = expectedType === 'Individual'
        ? Math.max(0, (Number(format.minimumPlayers) || 1) - 1)
        : 0;
      if (requiredPartnerCount !== partnerEmailList.length) {
        if (requiredPartnerCount > 0) {
          throw httpError(400, `This event requires ${requiredPartnerCount} partner account(s)`);
        }
        if (partnerEmailList.length) throw httpError(400, 'This event does not accept partner accounts');
      }
      let partnerUsers = [];
      if (partnerEmailList.length) {
        partnerUsers = await User.find({
          email: { $in: partnerEmailList },
          role: 'player',
          active: true,
          emailVerifiedAt: { $ne: null },
        }).select('_id email fullName profile').session(session);
        if (partnerUsers.length !== partnerEmailList.length) {
          throw httpError(400, 'Each partner must have an active player account with a verified email');
        }
        const genderEligibility = format.genderEligibility || 'open';
        const normalizedGender = (user) => {
          const value = String(user.profile?.gender || '').trim().toLowerCase();
          if (['male', 'man'].includes(value)) return 'male';
          if (['female', 'woman'].includes(value)) return 'female';
          if (['other', 'non-binary', 'nonbinary'].includes(value)) return 'other';
          return '';
        };
        const allParticipants = [req.user, ...partnerUsers];
        if (['male', 'female'].includes(genderEligibility)
          && allParticipants.some((user) => normalizedGender(user) !== genderEligibility)) {
          throw httpError(400, `All participants in this event must meet its ${genderEligibility} eligibility`);
        }
        if (genderEligibility === 'mixed' && format.mixedComposition?.length) {
          const expected = new Map(format.mixedComposition.map(({ gender, count }) => [gender, count]));
          const actual = new Map();
          for (const user of allParticipants) {
            const gender = normalizedGender(user);
            if (!gender) throw httpError(400, 'Update every participant profile with a gender to register for this mixed event');
            actual.set(gender, (actual.get(gender) || 0) + 1);
          }
          if (expected.size !== actual.size || [...expected].some(([gender, count]) => actual.get(gender) !== count)) {
            throw httpError(400, 'Participant genders do not match this event’s required composition');
          }
        }
        if (expectedType === 'Individual' && format.ageCategory) {
          for (const participant of [req.user, ...partnerUsers]) {
            const age = Number(participant.profile?.age);
            if (!Number.isInteger(age)
              || (format.ageCategory.minimumAge !== undefined && age < format.ageCategory.minimumAge)
              || (format.ageCategory.maximumAge !== undefined && age > format.ageCategory.maximumAge)) {
              throw httpError(400, `All participants must meet the ${format.ageCategory.label} age category`);
            }
          }
        }
      }

      const capacity = Math.max(0, Number(event.capacity) || 0);
      if (parsedSlot > capacity) throw httpError(400, 'Select a valid tournament slot');

      // A paid team tournament must carry a configured fee before it can accept
      // registrations; individual registrations remain free under current rules.
      const feeMinor = Math.round((Number(event.entryFee) || 0) * 100);
      if (expectedType === 'Team' && feeMinor <= 0) {
        throw httpError(400, 'This team tournament does not have a valid registration fee configured yet');
      }

      const registrant = expectedType === 'Team' ? { team: teamId } : { player: req.user._id };
      const duplicate = await Registration.exists({
        ...registrant,
        tournament: tournament._id,
        ...eventRegistrationScope(effectiveEventKey),
        status: { $in: OCCUPYING_STATUSES },
      }).session(session);
      if (duplicate) throw httpError(409, 'You are already registered for this tournament');

      const occupied = await Registration.exists({
        tournament: tournament._id,
        ...eventRegistrationScope(effectiveEventKey),
        slotNumber: parsedSlot,
        status: { $in: OCCUPYING_STATUSES },
      }).session(session);
      if (occupied) throw httpError(409, 'That tournament slot is no longer available');

      let team;
      let effectiveTeamName;
      let effectiveParticipantCount = 1;
      let participantUserIds = expectedType === 'Individual'
        ? [req.user._id, ...partnerUsers.map(({ _id }) => _id)]
        : [];
      if (expectedType === 'Team') {
        team = await Team.findOne({ _id: teamId, status: 'active' }).session(session);
        if (!team) throw httpError(404, 'Team not found or inactive');
        if (team.sport.trim().toLowerCase() !== tournament.sport.trim().toLowerCase()) {
          throw httpError(400, 'This team is not registered for the tournament sport');
        }
        const managesTeam = String(team.creator) === String(req.user._id)
          || Boolean(await TeamMembership.exists({
            team: team._id,
            user: req.user._id,
            role: 'captain',
            status: 'active',
          }).session(session));
        if (!managesTeam) throw httpError(403, 'Only the team captain can register this team');
        effectiveTeamName = team.name;
        const memberships = await TeamMembership.find({
          team: team._id,
          status: 'active',
        })
          .populate('user', 'fullName role active emailVerifiedAt profile.gender profile.age')
          .session(session);
        effectiveParticipantCount = memberships.length + (team.guestMembers?.length || 0);
        const captain = memberships.find(({ role }) => role === 'captain');
        if (!captain?.user?.active
          || captain.user.role !== 'player'
          || !captain.user.emailVerifiedAt) {
          throw httpError(400, 'This event requires an active captain with a verified Player account');
        }
        const validatedLineup = validateTeamLineup({
          team,
          memberships,
          format,
          submitted: teamLineup,
        });
        if (validatedLineup) teamLineup = validatedLineup;
        participantUserIds = memberships
          .map(({ user }) => user?._id)
          .filter(Boolean);
      }
      if (expectedType === 'Individual' && format.maximumPlayers
        && 1 + partnerUsers.length > format.maximumPlayers) {
        throw httpError(400, `This event allows at most ${format.maximumPlayers} participants`);
      }
      await ensureParticipantsAvailable({
        userIds: participantUserIds,
        tournamentId: tournament._id,
        eventKey: effectiveEventKey,
        session,
      });

      const waitingForPartners = partnerUsers.length > 0;
      const isFree = feeMinor <= 0;
      const paymentStatus = isFree ? 'free' : 'pending';
      const status = waitingForPartners ? 'pending' : isFree ? 'confirmed' : 'pending_payment';

      [registration] = await Registration.create([{
        user: req.user._id,
        tournament: tournament._id,
        eventKey: effectiveEventKey,
        eventName: event.name,
        specialization: specialization?.trim(),
        weaponCategory,
        disciplineKey,
        team: team?._id,
        teamLineup: expectedType === 'Team' ? teamLineup : undefined,
        player: expectedType === 'Individual' ? req.user._id : undefined,
        partnerConfirmations: partnerUsers.map(({ _id }) => ({ user: _id, status: 'pending' })),
        teamName: effectiveTeamName,
        registrationType: expectedType,
        participantCount: expectedType === 'Individual'
          ? 1 + partnerUsers.length
          : Math.max(1, effectiveParticipantCount || Number(participantCount) || 1),
        slotNumber: parsedSlot,
        feeAmountMinor: feeMinor,
        paymentStatus,
        status,
        notes,
      }], { session });

      // Record a payment intent for paid registrations so the registration and
      // payment statuses stay separate and auditable. Free registrations get no
      // payment record at all.
      if (!isFree) {
        const [payment] = await Payment.create([{
          payer: req.user._id,
          registration: registration._id,
          amountMinor: feeMinor,
          status: 'created',
        }], { session });
        await Registration.updateOne(
          { _id: registration._id },
          { $set: { currentPayment: payment._id } },
          { session }
        );
      }
    });
  } catch (error) {
    // The unique partial indexes on team/player/slot are the concurrency guard:
    // when two requests race for the final slot only one insert succeeds and the
    // loser surfaces as a duplicate conflict without corrupting slot counts.
    if (error.code === 11000) return res.status(409).json({ message: GENERIC_DUPLICATE_MESSAGE });
    if (error.status) return res.status(error.status).json({ message: error.message });
    return next(error);
  } finally {
    await session.endSession();
  }

  if (registration.partnerConfirmations?.length) {
    await Promise.all(registration.partnerConfirmations.map(({ user }) => notifyUser({
      recipient: user,
      type: 'registration-partner-confirmation',
      message: `You have been invited to confirm participation in ${registration.eventName || 'a tournament event'}.`,
      resourceModel: 'Registration',
      resource: registration._id,
      dedupeKey: `registration-partner:${registration._id}:${user}`,
    })));
  }
  return res.status(201).json({ registration });
};

// Confirm a registration after trustworthy payment verification. Free
// registrations are already confirmed at creation; paid ones require the
// provider adapter to actually verify the payment.
export const confirmRegistration = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.registrationId)) {
      return res.status(404).json({ message: 'Registration not found' });
    }
    const registration = await Registration.findById(req.params.registrationId);
    if (!registration) return res.status(404).json({ message: 'Registration not found' });
    if (String(registration.user) !== String(req.user._id) && req.user.role !== 'admin') {
      return res.status(404).json({ message: 'Registration not found' });
    }
    if (['confirmed', 'approved'].includes(registration.status)) {
      return res.json({ registration });
    }
    if (['cancelled', 'rejected', 'refunded'].includes(registration.status)) {
      return res.status(409).json({ message: 'This registration can no longer be confirmed' });
    }
    if (registration.partnerConfirmations.some(({ status }) => status !== 'confirmed')) {
      return res.status(409).json({ message: 'All invited partners must confirm before payment or registration can be completed' });
    }

    if (registration.feeAmountMinor <= 0) {
      const confirmed = await Registration.findOneAndUpdate(
        {
          _id: registration._id,
          status: { $in: ['pending_payment', 'pending'] },
          ...confirmedPartnersOnly,
        },
        { $set: { status: 'confirmed', paymentStatus: 'free' } },
        { new: true }
      );
      if (confirmed) return res.json({ registration: confirmed });
      const current = await Registration.findById(registration._id);
      if (current?.partnerConfirmations.some(({ status }) => status !== 'confirmed')) {
        return res.status(409).json({ message: 'All invited partners must confirm before payment or registration can be completed' });
      }
      return res.status(409).json({ message: 'This registration can no longer be confirmed' });
    }

    const verification = await verifyRegistrationPayment(registration);
    if (!verification.verified) {
      return res.status(402).json({
        message: verification.reason,
        paymentProviderConfigured: isPaymentProviderConfigured(),
      });
    }
    const confirmed = await Registration.findById(registration._id);
    if (confirmed?.status === 'confirmed' && confirmed.paymentStatus === 'paid') {
      return res.json({ registration: confirmed });
    }
    if (confirmed?.partnerConfirmations.some(({ status }) => status !== 'confirmed')) {
      return res.status(409).json({ message: 'All invited partners must confirm before payment or registration can be completed' });
    }
    return res.status(409).json({ message: 'Payment was verified, but this registration could not be confirmed' });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ message: error.message });
    return next(error);
  }
};

export const confirmRegistrationPartner = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.registrationId)) {
      return res.status(404).json({ message: 'Registration not found' });
    }
    const decision = req.body?.decision || 'confirm';
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)
      || Object.keys(req.body).some((key) => key !== 'decision')
      || !['confirm', 'reject'].includes(decision)) {
      return res.status(400).json({ message: 'Choose whether to confirm or reject this partner invitation' });
    }
    const registration = await Registration.findById(req.params.registrationId);
    if (!registration || !['pending', 'pending_payment'].includes(registration.status)) {
      return res.status(404).json({ message: 'Registration not found' });
    }
    const partner = registration.partnerConfirmations.find(({ user }) => String(user) === String(req.user._id));
    if (!partner) return res.status(404).json({ message: 'Registration not found' });
    if (partner.status === 'confirmed') return res.json({ registration });
    if (partner.status === 'rejected') return res.json({ registration });

    if (decision === 'reject') {
      partner.status = 'rejected';
      registration.status = 'cancelled';
      await registration.save();
      await notifyUser({
        recipient: registration.user,
        type: 'registration-partner-rejected',
        message: 'A partner declined your tournament invitation. Cancel this registration and invite a replacement to continue.',
        resourceModel: 'Registration',
        resource: registration._id,
        dedupeKey: `registration-partner-rejected:${registration._id}:${req.user._id}`,
      });
      return res.json({ registration });
    }

    partner.status = 'confirmed';
    partner.confirmedAt = new Date();
    const allConfirmed = registration.partnerConfirmations.every(({ status }) => status === 'confirmed');
    if (allConfirmed) {
      if (registration.feeAmountMinor <= 0) {
        registration.status = 'confirmed';
        registration.paymentStatus = 'free';
      } else if (registration.paymentStatus === 'paid') {
        registration.status = 'confirmed';
      } else {
        registration.status = 'pending_payment';
      }
    }
    await registration.save();
    await notifyUser({
      recipient: registration.user,
      type: 'registration-partner-confirmed',
      message: allConfirmed
        ? 'All partners confirmed your tournament registration.'
        : 'A partner confirmed your tournament registration.',
      resourceModel: 'Registration',
      resource: registration._id,
      dedupeKey: `registration-partner-confirmed:${registration._id}:${req.user._id}`,
    });
    return res.json({ registration });
  } catch (error) {
    return next(error);
  }
};

// Cancel a registration and release its slot. Cancelling never marks the payment
// as refunded — that is a separate, provider-driven transition.
export const cancelRegistration = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.registrationId)) {
      return res.status(404).json({ message: 'Registration not found' });
    }
    const registration = await Registration.findById(req.params.registrationId);
    if (!registration) return res.status(404).json({ message: 'Registration not found' });
    if (String(registration.user) !== String(req.user._id) && req.user.role !== 'admin') {
      return res.status(404).json({ message: 'Registration not found' });
    }
    if (registration.status === 'cancelled') return res.json({ registration });
    if (registration.status === 'refunded') {
      return res.status(409).json({ message: 'This registration has already been refunded' });
    }
    const now = new Date();
    const cancelled = await Registration.findOneAndUpdate(
      {
        _id: registration._id,
        status: { $in: OCCUPYING_STATUSES },
        paymentStatus: { $nin: ['initiated', 'paid', 'refunded'] },
        'paymentInitiation.leaseExpiresAt': { $not: { $gt: now } },
      },
      {
        $set: { status: 'cancelled' },
        $unset: { paymentInitiation: '' },
      },
      { new: true },
    );
    if (cancelled) return res.json({ registration: cancelled });

    const current = await Registration.findById(registration._id);
    if (current?.status === 'cancelled') return res.json({ registration: current });
    if (current?.status === 'refunded') {
      return res.status(409).json({ message: 'This registration has already been refunded' });
    }
    if (current && (
      ['initiated', 'paid', 'refunded'].includes(current.paymentStatus)
      || (current.paymentInitiation?.leaseExpiresAt
        && current.paymentInitiation.leaseExpiresAt > now)
    )) {
      return res.status(409).json({
        message: 'Payments already initiated or paid cannot be cancelled here. Contact the tournament organizer; refunds are not automatic.',
      });
    }
    return res.status(409).json({ message: 'This registration can no longer be cancelled' });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ message: error.message });
    return next(error);
  }
};
