import mongoose from 'mongoose';
import User from '../models/User.js';
import Turf from '../models/Turf.js';
import Tournament from '../models/Tournament.js';
import Booking from '../models/Booking.js';
import Registration from '../models/Registration.js';
import StaffApplication from '../models/StaffApplication.js';
import Payment from '../models/Payment.js';
import Team from '../models/Team.js';
import AuthSession from '../models/AuthSession.js';
import AuditLog from '../models/AuditLog.js';
import TournamentInterest from '../models/TournamentInterest.js';
import { notifyUser, recordAudit } from '../utils/adminActivity.js';
import { assertAllowedQuery, parsePagination, parseSearch, parseSort } from '../utils/publicQuery.js';
import { validateProfileUpdates } from './authController.js';

const MANAGEABLE_ROLES = ['player', 'turf-owner', 'coach', 'scorer', 'admin'];

// ---------------------------------------------------------------------------
// Dashboard statistics
// ---------------------------------------------------------------------------
// Every figure is a live countDocuments() against MongoDB. No hardcoded totals.
// The exact status sets included are documented below so the numbers reconcile
// with the business rules used everywhere else:
//   - bookings "active"  = pending + approved (cancelled/rejected/completed excluded)
//   - registrations      = occupying states (pending_payment/pending/confirmed/approved)
//   - tournaments "open" = status open (draft/cancelled/completed excluded)
//   - payments "paid"    = status paid; "pending" = created/pending/authorized
//   - applications       = pending / approved / rejected / withdrawn
export const getDashboardStats = async (req, res, next) => {
  try {
    const now = new Date();
    const [
      users, activeUsers,
      turfs, activeTurfs,
      tournaments, openTournaments,
      bookings, activeBookings, pendingBookings,
      registrations, confirmedRegistrations, pendingRegistrations,
      staffApplications, pendingApplications, approvedApplications,
      payments, paidPayments, pendingPayments,
      teams,
    ] = await Promise.all([
      User.countDocuments({}),
      User.countDocuments({ active: true }),
      Turf.countDocuments({}),
      Turf.countDocuments({ status: 'active' }),
      Tournament.countDocuments({}),
      Tournament.countDocuments({ status: 'open' }),
      Booking.countDocuments({}),
      Booking.countDocuments({ status: { $in: ['pending', 'approved'] } }),
      Booking.countDocuments({ status: 'pending' }),
      Registration.countDocuments({}),
      Registration.countDocuments({ status: { $in: ['confirmed', 'approved'] } }),
      Registration.countDocuments({ status: { $in: ['pending_payment', 'pending'] } }),
      StaffApplication.countDocuments({}),
      StaffApplication.countDocuments({ status: 'pending' }),
      StaffApplication.countDocuments({ status: 'approved' }),
      Payment.countDocuments({}),
      Payment.countDocuments({ status: 'paid' }),
      Payment.countDocuments({ status: { $in: ['created', 'pending', 'authorized'] } }),
      Team.countDocuments({}),
    ]);

    const [usersByRole, tournamentStages] = await Promise.all([
      User.aggregate([{ $group: { _id: '$role', count: { $sum: 1 } } }]),
      Tournament.aggregate([
        {
          $addFields: {
            dashboardStage: {
              $switch: {
                branches: [
                  { case: { $eq: ['$status', 'draft'] }, then: 'draft' },
                  { case: { $eq: ['$status', 'cancelled'] }, then: 'cancelled' },
                  { case: { $eq: ['$status', 'completed'] }, then: 'completed' },
                  { case: { $eq: ['$status', 'live'] }, then: 'ongoing' },
                  { case: { $gt: ['$startDate', now] }, then: 'upcoming' },
                  { case: { $gte: ['$endDate', now] }, then: 'ongoing' },
                ],
                default: 'completed',
              },
            },
          },
        },
        { $group: { _id: '$dashboardStage', count: { $sum: 1 } } },
      ]),
    ]);
    const [userStates, turfStates, teamStates, tournamentStatuses, registrationStatuses, bookingStatuses] = await Promise.all([
      User.aggregate([{ $group: { _id: { role: '$role', active: '$active' }, count: { $sum: 1 } } }]),
      Turf.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
      Team.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
      Tournament.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
      Registration.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
      Booking.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
    ]);
    const stageCounts = Object.fromEntries(tournamentStages.map(({ _id, count }) => [_id, count]));
    const countBy = (rows) => Object.fromEntries(rows.map(({ _id, count }) => [String(_id), count]));
    const userCounts = {};
    for (const { _id, count } of userStates) {
      if (!userCounts[_id.role]) userCounts[_id.role] = { active: 0, inactive: 0 };
      userCounts[_id.role][_id.active ? 'active' : 'inactive'] = count;
    }

    return res.json({
      stats: {
        users: {
          total: users,
          active: activeUsers,
          byRole: Object.fromEntries(usersByRole.map((row) => [row._id, row.count])),
          byRoleStatus: userCounts,
        },
        turfs: { total: turfs, active: activeTurfs, byStatus: countBy(turfStates) },
        tournaments: {
          total: tournaments,
          open: openTournaments,
          byStage: {
            upcoming: stageCounts.upcoming || 0,
            ongoing: stageCounts.ongoing || 0,
            completed: stageCounts.completed || 0,
            cancelled: stageCounts.cancelled || 0,
          },
        },
        teams: { total: teams, byStatus: countBy(teamStates) },
        bookings: { total: bookings, active: activeBookings, pending: pendingBookings },
        registrations: { total: registrations, confirmed: confirmedRegistrations, pending: pendingRegistrations },
        statuses: {
          tournaments: countBy(tournamentStatuses),
          registrations: countBy(registrationStatuses),
          bookings: countBy(bookingStatuses),
        },
        staffApplications: { total: staffApplications, pending: pendingApplications, approved: approvedApplications },
        payments: { total: payments, paid: paidPayments, pending: pendingPayments },
      },
    });
  } catch (error) {
    return next(error);
  }
};

export const getAdminTournaments = async (req, res, next) => {
  try {
    const [tournaments, registrationCounts, interestCounts] = await Promise.all([
      Tournament.find({})
      .populate('turf', 'name city area')
      .populate('organizer', 'fullName role')
      .sort({ createdAt: -1 }),
      Registration.aggregate([
        { $match: { status: { $in: ['pending_payment', 'pending', 'confirmed', 'approved'] } } },
        {
          $group: {
            _id: { tournament: '$tournament', registrationType: { $ifNull: ['$registrationType', 'Team'] } },
            count: { $sum: 1 },
            participants: { $sum: { $ifNull: ['$participantCount', 1] } },
          },
        },
      ]),
      TournamentInterest.aggregate([
        {
          $lookup: {
            from: User.collection.name,
            localField: 'user',
            foreignField: '_id',
            as: 'respondingUser',
          },
        },
        { $unwind: '$respondingUser' },
        {
          $group: {
            _id: {
              tournament: '$tournament',
              response: { $ifNull: ['$response', 'interested'] },
              role: '$respondingUser.role',
            },
            count: { $sum: 1 },
          },
        },
      ]),
    ]);
    const registrationsByTournament = new Map();
    for (const { _id, count, participants } of registrationCounts) {
      const key = String(_id.tournament);
      const counts = registrationsByTournament.get(key) || { teams: 0, players: 0, teamPlayers: 0 };
      if (_id.registrationType === 'Individual') counts.players += count;
      else {
        counts.teams += count;
        counts.teamPlayers += participants;
      }
      registrationsByTournament.set(key, counts);
    }
    const interestsByTournament = new Map();
    for (const { _id, count } of interestCounts) {
      const key = String(_id.tournament);
      const summary = interestsByTournament.get(key) || {
        total: 0,
        interested: 0,
        notInterested: 0,
        byRole: {},
      };
      const responseKey = _id.response === 'not_interested' ? 'notInterested' : 'interested';
      summary.total += count;
      summary[responseKey] += count;
      summary.byRole[_id.role] ||= { interested: 0, notInterested: 0 };
      summary.byRole[_id.role][responseKey] += count;
      interestsByTournament.set(key, summary);
    }
    return res.json({
      tournaments: tournaments.map((tournament) => ({
        id: String(tournament._id),
        name: tournament.name,
        sport: tournament.sport,
        city: tournament.city,
        format: tournament.format,
        registrationType: tournament.registrationType,
        teamCapacity: tournament.teamCapacity,
        teamSize: tournament.teamSize,
        registeredTeams: tournament.registeredTeams,
        registrationCount: (registrationsByTournament.get(String(tournament._id))?.teams || 0)
          + (registrationsByTournament.get(String(tournament._id))?.players || 0),
        registrationCounts: registrationsByTournament.get(String(tournament._id)) || { teams: 0, players: 0, teamPlayers: 0 },
        interestSummary: interestsByTournament.get(String(tournament._id)) || {
          total: 0,
          interested: 0,
          notInterested: 0,
          byRole: {},
        },
        entryFee: tournament.entryFee,
        prizePool: tournament.prizePool,
        description: tournament.description,
        image: tournament.image,
        status: tournament.status,
        registrationStart: tournament.registrationStart,
        registrationDeadline: tournament.registrationDeadline,
        startDate: tournament.startDate,
        endDate: tournament.endDate,
        createdAt: tournament.createdAt,
        turf: tournament.turf ? {
          id: String(tournament.turf._id),
          name: tournament.turf.name,
          city: tournament.turf.city,
          area: tournament.turf.area,
        } : null,
        organizer: tournament.organizer ? {
          id: String(tournament.organizer._id),
          fullName: tournament.organizer.fullName,
          role: tournament.organizer.role,
        } : null,
      })),
    });
  } catch (error) {
    return next(error);
  }
};

export const getTournamentResponses = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.tournamentId)) {
      return res.status(404).json({ message: 'Tournament not found' });
    }
    const tournament = await Tournament.findById(req.params.tournamentId).select('_id name registrationType');
    if (!tournament) return res.status(404).json({ message: 'Tournament not found' });

    const activeRegistrationStatuses = ['pending_payment', 'pending', 'confirmed', 'approved'];
    const [registrations, responses] = await Promise.all([
      Registration.find({
        tournament: tournament._id,
        status: { $in: activeRegistrationStatuses },
      })
        .populate('user', 'fullName email role')
        .populate('team', 'name sport')
        .populate('player', 'fullName email role')
        .sort({ createdAt: -1 })
        .lean(),
      TournamentInterest.find({ tournament: tournament._id })
        .populate('user', 'fullName email role')
        .sort({ updatedAt: -1 })
        .lean(),
    ]);

    const registrationSummary = {
      total: registrations.length,
      teams: registrations.filter((item) => item.registrationType === 'Team').length,
      players: registrations.filter((item) => item.registrationType === 'Individual').length,
      teamPlayers: registrations
        .filter((item) => item.registrationType === 'Team')
        .reduce((total, item) => total + (Number(item.participantCount) || 1), 0),
      byStatus: {},
    };
    registrations.forEach(({ status }) => {
      registrationSummary.byStatus[status] = (registrationSummary.byStatus[status] || 0) + 1;
    });
    const interestSummary = {
      total: responses.length,
      interested: responses.filter((item) => (item.response || 'interested') === 'interested').length,
      notInterested: responses.filter((item) => item.response === 'not_interested').length,
      byRole: {},
    };
    for (const { user, response: storedResponse } of responses) {
      if (!user) continue;
      const response = storedResponse || 'interested';
      const roleCounts = interestSummary.byRole[user.role] || { interested: 0, notInterested: 0 };
      roleCounts[response === 'not_interested' ? 'notInterested' : 'interested'] += 1;
      interestSummary.byRole[user.role] = roleCounts;
    }

    return res.json({
      tournament: { id: String(tournament._id), name: tournament.name },
      registrations: registrationSummary,
      registrationDetails: registrations.map((item) => ({
        id: String(item._id),
        registrationType: item.registrationType || 'Team',
        participantCount: item.participantCount || 1,
        status: item.status,
        createdAt: item.createdAt,
        participant: item.registrationType === 'Individual' ? item.player : item.team,
        submittedBy: item.user,
      })),
      interests: interestSummary,
      interestResponses: responses.filter(({ user }) => user).map((item) => ({
        userId: String(item.user._id),
        fullName: item.user.fullName,
        email: item.user.email,
        role: item.user.role,
        response: item.response || 'interested',
        respondedAt: item.updatedAt || item.createdAt,
      })),
    });
  } catch (error) {
    return next(error);
  }
};

// ---------------------------------------------------------------------------
// User management (admin only — enforced by the admin router)
// ---------------------------------------------------------------------------

const adminUser = (user) => {
  const profile = { ...(user.profile || {}) };
  delete profile.bankDetails;
  delete profile.profilePhoto;
  delete profile.profileImage;
  return {
    id: String(user._id),
    fullName: user.fullName,
    email: user.email,
    phone: user.phone || '',
    role: user.role,
    active: user.active,
    emailVerified: Boolean(user.emailVerifiedAt),
    experience: profile.experience,
    sports: profile.sports || (profile.sport ? [profile.sport] : []),
    address: {
      city: profile.city || profile.address?.city || '',
      street: profile.street || profile.address?.street || '',
      pincode: profile.pincode || profile.address?.pincode || '',
    },
    profileImage: user.profile?.profilePhoto || user.profile?.profileImage || '',
    profile,
    createdAt: user.createdAt,
  };
};

export const getUsers = async (req, res, next) => {
  try {
    assertAllowedQuery(req.query, ['page', 'limit', 'q', 'sortBy', 'order', 'role', 'active']);
    const { page, limit, skip } = parsePagination(req.query);
    const search = parseSearch(req.query.q);
    const sort = parseSort(req.query, ['fullName', 'createdAt'], 'createdAt');
    const filters = {};
    if (req.query.role !== undefined) {
      if (!MANAGEABLE_ROLES.includes(req.query.role)) {
        return res.status(400).json({ message: 'Role filter is invalid' });
      }
      filters.role = req.query.role;
    }
    if (req.query.active !== undefined) {
      if (!['true', 'false'].includes(req.query.active)) {
        return res.status(400).json({ message: 'Active filter is invalid' });
      }
      filters.active = req.query.active === 'true';
    }
    if (search) filters.$or = [{ fullName: search }, { email: search }];

    const [users, total] = await Promise.all([
      User.find(filters).sort(sort).skip(skip).limit(limit),
      User.countDocuments(filters),
    ]);
    return res.json({
      users: users.map(adminUser),
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    return next(error);
  }
};

export const getUser = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.userId)) {
      return res.status(404).json({ message: 'User not found' });
    }
    const user = await User.findById(req.params.userId);
    if (!user) return res.status(404).json({ message: 'User not found' });
    return res.json({ user: adminUser(user) });
  } catch (error) {
    return next(error);
  }
};

// Administrative profile update. Only a safe, explicit subset is accepted; role
// and password are never changed here (privilege is granted only through the
// dedicated, audited role endpoint).
export const updateUser = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.userId)) {
      return res.status(404).json({ message: 'User not found' });
    }
    const allowed = new Set(['fullName', 'phone', 'profile']);
    if (!req.body || Object.keys(req.body).some((key) => !allowed.has(key))) {
      return res.status(400).json({ message: 'Unsupported user update field' });
    }
    const user = await User.findById(req.params.userId);
    if (!user) return res.status(404).json({ message: 'User not found' });

    if (req.body.fullName !== undefined) {
      if (typeof req.body.fullName !== 'string' || !req.body.fullName.trim() || req.body.fullName.trim().length > 120) {
        return res.status(400).json({ message: 'Full name is invalid' });
      }
      user.fullName = req.body.fullName.trim();
    }
    if (req.body.phone !== undefined) {
      if (typeof req.body.phone !== 'string' || req.body.phone.length > 32) {
        return res.status(400).json({ message: 'Phone number is invalid' });
      }
      user.phone = req.body.phone.trim();
    }
    if (req.body.profile !== undefined) {
      if (!req.body.profile || typeof req.body.profile !== 'object' || Array.isArray(req.body.profile)
        || Object.prototype.hasOwnProperty.call(req.body.profile, 'bankDetails')) {
        return res.status(400).json({ message: 'Unsupported or sensitive profile update field' });
      }
      await validateProfileUpdates(req.body.profile, user.role);
      user.profile = { ...(user.profile || {}), ...req.body.profile };
      if (user.role === 'player'
        && (req.body.profile.firstName !== undefined || req.body.profile.surname !== undefined)
        && req.body.fullName === undefined) {
        const firstName = req.body.profile.firstName ?? user.profile.firstName ?? '';
        const surname = req.body.profile.surname ?? user.profile.surname ?? '';
        const combinedName = `${firstName} ${surname}`.trim();
        if (!combinedName || combinedName.length > 120) {
          return res.status(400).json({ message: 'Player name is invalid' });
        }
        user.fullName = combinedName;
      }
    }
    await user.save();
    await recordAudit({
      actor: req.user._id,
      action: 'user.update',
      resourceType: 'User',
      resource: user._id,
      metadata: { fields: Object.keys(req.body) },
    });
    await notifyUser({
      recipient: user._id,
      type: 'admin-profile-updated',
      message: 'An administrator updated your profile details.',
      resourceModel: 'User',
      resource: user._id,
    });
    return res.json({ user: adminUser(user) });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ message: error.message });
    return next(error);
  }
};

// Deactivate (soft) an account and revoke every active session immediately.
// Permanent deletion is intentionally not exposed by this endpoint.
export const deactivateUser = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.userId)) {
      return res.status(404).json({ message: 'User not found' });
    }
    const target = await User.findById(req.params.userId);
    if (!target) return res.status(404).json({ message: 'User not found' });

    // Guardrails: an admin cannot deactivate themselves or the last active admin.
    if (String(target._id) === String(req.user._id)) {
      return res.status(409).json({ message: 'You cannot deactivate your own account' });
    }
    if (target.role === 'admin') {
      const remainingAdmins = await User.countDocuments({ role: 'admin', active: true, _id: { $ne: target._id } });
      if (remainingAdmins === 0) {
        return res.status(409).json({ message: 'At least one active administrator must remain' });
      }
    }

    target.active = false;
    await target.save();
    // Immediate access revocation: every session for the user is deleted so any
    // outstanding cookie can no longer authorize a protected operation.
    const revoked = await AuthSession.deleteMany({ user: target._id });

    await recordAudit({
      actor: req.user._id,
      action: 'user.deactivate',
      resourceType: 'User',
      resource: target._id,
      metadata: { role: target.role, sessionsRevoked: revoked.deletedCount },
    });
    await notifyUser({
      recipient: target._id,
      type: 'admin-account-deactivated',
      message: 'An administrator deactivated your account. Contact support if you believe this was a mistake.',
      resourceModel: 'User',
      resource: target._id,
    });
    return res.json({ user: adminUser(target), sessionsRevoked: revoked.deletedCount });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ message: error.message });
    return next(error);
  }
};

export const reactivateUser = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.userId)) {
      return res.status(404).json({ message: 'User not found' });
    }
    const user = await User.findById(req.params.userId);
    if (!user) return res.status(404).json({ message: 'User not found' });
    user.active = true;
    await user.save();
    await recordAudit({
      actor: req.user._id,
      action: 'user.reactivate',
      resourceType: 'User',
      resource: user._id,
      metadata: { role: user.role },
    });
    await notifyUser({
      recipient: user._id,
      type: 'admin-account-reactivated',
      message: 'An administrator restored access to your account.',
      resourceModel: 'User',
      resource: user._id,
    });
    return res.json({ user: adminUser(user) });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ message: error.message });
    return next(error);
  }
};

// Grant/revoke admin privilege through the ONLY authorized path. Public
// registration can never set role=admin (see authController allowedRoles).
export const setUserRole = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.userId)) {
      return res.status(404).json({ message: 'User not found' });
    }
    if (!req.body || Object.keys(req.body).length !== 1 || !MANAGEABLE_ROLES.includes(req.body.role)) {
      return res.status(400).json({ message: 'Role is invalid' });
    }
    const user = await User.findById(req.params.userId);
    if (!user) return res.status(404).json({ message: 'User not found' });
    const previousRole = user.role;
    if (previousRole === 'admin' && req.body.role !== 'admin') {
      const remainingAdmins = await User.countDocuments({ role: 'admin', active: true, _id: { $ne: user._id } });
      if (remainingAdmins === 0) {
        return res.status(409).json({ message: 'At least one active administrator must remain' });
      }
    }
    user.role = req.body.role;
    await user.save();
    await recordAudit({
      actor: req.user._id,
      action: 'user.role-change',
      resourceType: 'User',
      resource: user._id,
      metadata: { from: previousRole, to: req.body.role },
    });
    await notifyUser({
      recipient: user._id,
      type: 'admin-role-changed',
      message: `An administrator changed your account role from ${previousRole} to ${req.body.role}.`,
      resourceModel: 'User',
      resource: user._id,
    });
    return res.json({ user: adminUser(user) });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ message: error.message });
    return next(error);
  }
};

// ---------------------------------------------------------------------------
// Audit log reading (admin only)
// ---------------------------------------------------------------------------
export const getAuditLogs = async (req, res, next) => {
  try {
    const query = req.query || {};
    const limit = Math.min(Math.max(Number(query.limit) || 50, 1), 100);
    const page = Math.max(Number.parseInt(query.page, 10) || 1, 1);
    const filters = {};
    if (query.action) filters.action = String(query.action);
    if (query.entity) filters.resourceType = String(query.entity);
    if (query.from || query.to) {
      filters.createdAt = {};
      if (query.from) filters.createdAt.$gte = new Date(`${query.from}T00:00:00.000Z`);
      if (query.to) filters.createdAt.$lte = new Date(`${query.to}T23:59:59.999Z`);
    }
    const [total, actions, entities, auditLogs] = await Promise.all([
      AuditLog.countDocuments(filters),
      AuditLog.distinct('action'),
      AuditLog.distinct('resourceType'),
      AuditLog
        .find(filters)
        .populate('actor', 'fullName email role')
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
    ]);
    return res.json({
      auditLogs: auditLogs.map((log) => ({
        id: String(log._id),
        action: log.action,
        resourceType: log.resourceType,
        resource: String(log.resource),
        actor: log.actor ? { id: String(log.actor._id), fullName: log.actor.fullName, role: log.actor.role } : null,
        metadata: log.metadata,
        createdAt: log.createdAt,
      })),
      pagination: {
        page,
        pages: Math.ceil(total / limit),
        total,
        limit,
      },
      filterOptions: {
        actions: actions.sort(),
        entities: entities.sort(),
      },
    });
  } catch (error) {
    return next(error);
  }
};
