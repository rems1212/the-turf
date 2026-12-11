import mongoose from 'mongoose';
import AuditLog from '../models/AuditLog.js';
import AuthChallenge from '../models/AuthChallenge.js';
import AuthSession from '../models/AuthSession.js';
import Booking from '../models/Booking.js';
import Match from '../models/Match.js';
import Notification from '../models/Notification.js';
import Payment from '../models/Payment.js';
import PaymentEvent from '../models/PaymentEvent.js';
import Registration from '../models/Registration.js';
import StaffApplication from '../models/StaffApplication.js';
import Team from '../models/Team.js';
import TeamMembership from '../models/TeamMembership.js';
import Tournament from '../models/Tournament.js';
import TournamentInterest from '../models/TournamentInterest.js';
import Turf from '../models/Turf.js';
import TurfPlayerRequest from '../models/TurfPlayerRequest.js';
import User from '../models/User.js';

const httpError = (status, message, details) => Object.assign(new Error(message), { status, details });
const asObjectId = (id) => new mongoose.Types.ObjectId(id);

const removeAuxiliaryRecords = async (resourceType, id, session) => {
  await Notification.deleteMany({ resourceModel: resourceType, resource: id }).session(session);
  await AuditLog.deleteMany({ resourceType, resource: id }).session(session);
};

const removePaymentRecords = async (filter, session) => {
  const paymentIds = await Payment.find(filter).distinct('_id').session(session);
  if (!paymentIds.length) return;
  await PaymentEvent.deleteMany({ payment: { $in: paymentIds } }).session(session);
  await Notification.deleteMany({ resourceModel: 'Payment', resource: { $in: paymentIds } }).session(session);
  await AuditLog.deleteMany({ resourceType: 'Payment', resource: { $in: paymentIds } }).session(session);
  await Payment.deleteMany({ _id: { $in: paymentIds } }).session(session);
};

const removeRegistration = async (registration, session) => {
  await removePaymentRecords({ registration: registration._id }, session);
  await removeAuxiliaryRecords('Registration', registration._id, session);
  await Registration.deleteOne({ _id: registration._id }).session(session);
};

const ensureNoReferences = async (checks, session, message) => {
  const references = {};
  for (const [label, model, filter] of checks) {
    const count = await model.countDocuments(filter).session(session);
    if (count) references[label] = count;
  }
  if (Object.keys(references).length) {
    throw httpError(409, message, { references });
  }
};

const deleteRecord = async (type, id, actorId, session) => {
  const recordId = asObjectId(id);
  const byId = { _id: recordId };

  if (type === 'user') {
    const user = await User.findById(recordId).session(session);
    if (!user) throw httpError(404, 'User not found');
    if (String(user._id) === String(actorId)) throw httpError(409, 'You cannot permanently delete your own account');
    if (user.role === 'admin' && user.active) {
      const activeAdmins = await User.countDocuments({ role: 'admin', active: true, _id: { $ne: recordId } }).session(session);
      if (!activeAdmins) throw httpError(409, 'At least one active administrator must remain');
    }
    await ensureNoReferences([
      ['turfs', Turf, { owner: recordId }],
      ['tournaments', Tournament, { organizer: recordId }],
      ['bookings', Booking, { user: recordId }],
      ['payments', Payment, { payer: recordId }],
      ['registrations', Registration, { $or: [{ user: recordId }, { player: recordId }] }],
      ['teams', Team, { creator: recordId }],
      ['staff applications', StaffApplication, { $or: [{ applicant: recordId }, { reviewedBy: recordId }] }],
      ['matches', Match, { recordedBy: recordId }],
    ], session, 'Delete this account’s related business records first');
    await TeamMembership.deleteMany({ user: recordId }).session(session);
    await TurfPlayerRequest.deleteMany({ player: recordId }).session(session);
    await TournamentInterest.deleteMany({ user: recordId }).session(session);
    await AuthSession.deleteMany({ user: recordId }).session(session);
    await AuthChallenge.deleteMany({ user: recordId }).session(session);
    await Notification.deleteMany({ recipient: recordId }).session(session);
    await AuditLog.deleteMany({ $or: [{ actor: recordId }, { resourceType: 'User', resource: recordId }] }).session(session);
    await User.deleteOne(byId).session(session);
    return { type, id };
  }

  if (type === 'turf') {
    if (!await Turf.exists(byId).session(session)) throw httpError(404, 'Turf not found');
    await ensureNoReferences([
      ['bookings', Booking, { turf: recordId }],
      ['tournaments', Tournament, { turf: recordId }],
      ['teams', Team, { turf: recordId }],
    ], session, 'Delete this turf’s bookings, tournaments, and teams first');
    await TurfPlayerRequest.deleteMany({ turf: recordId }).session(session);
    await removeAuxiliaryRecords('Turf', recordId, session);
    await Turf.deleteOne(byId).session(session);
    return { type, id };
  }

  if (type === 'tournament') {
    if (!await Tournament.exists(byId).session(session)) throw httpError(404, 'Tournament not found');
    const registrations = await Registration.find({ tournament: recordId }).session(session);
    for (const registration of registrations) await removeRegistration(registration, session);
    const [matches, applications] = await Promise.all([
      Match.find({ tournament: recordId }).select('_id').session(session),
      StaffApplication.find({ tournament: recordId }).select('_id').session(session),
    ]);
    for (const { _id } of matches) await removeAuxiliaryRecords('Match', _id, session);
    for (const { _id } of applications) await removeAuxiliaryRecords('StaffApplication', _id, session);
    await Match.deleteMany({ tournament: recordId }).session(session);
    await StaffApplication.deleteMany({ tournament: recordId }).session(session);
    await TournamentInterest.deleteMany({ tournament: recordId }).session(session);
    await removeAuxiliaryRecords('Tournament', recordId, session);
    await Tournament.deleteOne(byId).session(session);
    return { type, id, removedRegistrations: registrations.length, removedMatches: matches.length };
  }

  if (type === 'registration') {
    const registration = await Registration.findById(recordId).session(session);
    if (!registration) throw httpError(404, 'Registration not found');
    await removeRegistration(registration, session);
    return { type, id };
  }

  if (type === 'booking') {
    const booking = await Booking.findById(recordId).session(session);
    if (!booking) throw httpError(404, 'Booking not found');
    await removePaymentRecords(
      booking.payment
        ? { $or: [{ booking: recordId }, { _id: booking.payment }] }
        : { booking: recordId },
      session,
    );
    await removeAuxiliaryRecords('Booking', recordId, session);
    await Booking.deleteOne(byId).session(session);
    return { type, id };
  }

  if (type === 'team') {
    if (!await Team.exists(byId).session(session)) throw httpError(404, 'Team not found');
    await ensureNoReferences([
      ['registrations', Registration, { team: recordId }],
      ['matches', Match, { $or: [{ teamA: recordId }, { teamB: recordId }, { winner: recordId }] }],
    ], session, 'Delete this team’s registrations and matches first');
    await TeamMembership.deleteMany({ team: recordId }).session(session);
    await removeAuxiliaryRecords('Team', recordId, session);
    await Team.deleteOne(byId).session(session);
    return { type, id };
  }

  if (type === 'match') {
    if (!await Match.exists(byId).session(session)) throw httpError(404, 'Match not found');
    await removeAuxiliaryRecords('Match', recordId, session);
    await Match.deleteOne(byId).session(session);
    return { type, id };
  }

  if (type === 'staff-application') {
    if (!await StaffApplication.exists(byId).session(session)) throw httpError(404, 'Staff application not found');
    await removeAuxiliaryRecords('StaffApplication', recordId, session);
    await StaffApplication.deleteOne(byId).session(session);
    return { type, id };
  }

  if (type === 'payment') {
    const payment = await Payment.findById(recordId).session(session);
    if (!payment) throw httpError(404, 'Payment not found');
    await removePaymentRecords({ _id: recordId }, session);
    if (payment.booking) {
      await Booking.updateOne({ _id: payment.booking, payment: recordId }, { $unset: { payment: 1 } }).session(session);
    }
    await removeAuxiliaryRecords('Payment', recordId, session);
    return { type, id };
  }

  if (type === 'notification') {
    const result = await Notification.deleteOne(byId).session(session);
    if (!result.deletedCount) throw httpError(404, 'Notification not found');
    return { type, id };
  }

  if (type === 'audit-log') {
    const result = await AuditLog.deleteOne(byId).session(session);
    if (!result.deletedCount) throw httpError(404, 'Audit log not found');
    return { type, id };
  }

  if (type === 'turf-player-request') {
    const result = await TurfPlayerRequest.deleteOne(byId).session(session);
    if (!result.deletedCount) throw httpError(404, 'Turf player request not found');
    return { type, id };
  }

  if (type === 'tournament-interest') {
    const result = await TournamentInterest.deleteOne(byId).session(session);
    if (!result.deletedCount) throw httpError(404, 'Tournament interest not found');
    return { type, id };
  }

  if (type === 'team-membership') {
    const result = await TeamMembership.deleteOne(byId).session(session);
    if (!result.deletedCount) throw httpError(404, 'Team membership not found');
    return { type, id };
  }

  throw httpError(400, 'This record type cannot be permanently deleted');
};

export const permanentlyDeleteAdminRecord = async (req, res, next) => {
  const { type, id } = req.params;
  if (!mongoose.isValidObjectId(id)) return res.status(404).json({ message: 'Record not found' });
  let session;
  try {
    session = await mongoose.startSession();
    let result;
    await session.withTransaction(async () => {
      result = await deleteRecord(type, id, req.user._id, session);
    });
    return res.json({ deleted: true, ...result });
  } catch (error) {
    if (error.status) {
      return res.status(error.status).json({
        message: error.message,
        ...(error.details ? error.details : {}),
      });
    }
    return next(error);
  } finally {
    await session?.endSession();
  }
};
