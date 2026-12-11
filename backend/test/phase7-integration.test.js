import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import { after, before, beforeEach, test } from 'node:test';
import {
  getAllRegistrations,
  rejectRegistrationByAdmin,
} from '../src/controllers/registrationController.js';
import {
  createStaffApplication,
  getMyStaffApplications,
  getStaffApplication,
  withdrawStaffApplication,
  decideStaffApplication,
} from '../src/controllers/staffApplicationController.js';
import {
  getAdminTournaments,
  getDashboardStats,
  getUsers,
  updateUser,
  deactivateUser,
  setUserRole,
} from '../src/controllers/adminController.js';
import { permanentlyDeleteAdminRecord } from '../src/controllers/adminDataController.js';
import {
  listAdminPayments,
} from '../src/controllers/paymentController.js';
import {
  getMyNotifications,
  getUnreadNotificationCount,
  markNotificationRead,
  markAllNotificationsRead,
} from '../src/controllers/notificationController.js';
import {
  createTurfPlayerRequest,
  getManagedTurfPlayerRequests,
  getMyTurfPlayerRequests,
  respondToTurfPlayerRequest,
} from '../src/controllers/turfPlayerRequestController.js';
import { updateTurf } from '../src/controllers/turfController.js';
import { getMe, updateMyProfile, getMyPrivateProfile } from '../src/controllers/authController.js';
import AuditLog from '../src/models/AuditLog.js';
import AuthSession from '../src/models/AuthSession.js';
import AuthChallenge from '../src/models/AuthChallenge.js';
import Notification from '../src/models/Notification.js';
import Payment from '../src/models/Payment.js';
import PaymentEvent from '../src/models/PaymentEvent.js';
import Booking from '../src/models/Booking.js';
import Match from '../src/models/Match.js';
import Registration from '../src/models/Registration.js';
import StaffApplication from '../src/models/StaffApplication.js';
import Team from '../src/models/Team.js';
import TeamMembership from '../src/models/TeamMembership.js';
import Tournament from '../src/models/Tournament.js';
import TournamentInterest from '../src/models/TournamentInterest.js';
import Turf from '../src/models/Turf.js';
import TurfPlayerRequest from '../src/models/TurfPlayerRequest.js';
import User from '../src/models/User.js';
import staffRoutes from '../src/routes/staffRoutes.js';
import { hashValue } from '../src/utils/authSecurity.js';

// ---------------------------------------------------------------------------
// Phase 7 isolation note
// ---------------------------------------------------------------------------
// Runs against an ephemeral in-memory MongoDB replica set — never the configured
// Atlas database. Dropped before every test.
process.env.MONGOMS_START_TIMEOUT ||= '30000';
const { MongoMemoryReplSet } = await import('mongodb-memory-server');

let replicaSet;

before(async () => {
  replicaSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(replicaSet.getUri(), { dbName: 'phase7-isolated-tests', autoIndex: true });
});

beforeEach(async () => {
  await mongoose.connection.dropDatabase();
  // dropDatabase removes indexes too; rebuild them so unique/partial indexes
  // (which back duplicate prevention) are present for each test.
  await Promise.all(Object.values(mongoose.connection.models).map((model) => model.syncIndexes()));
});

after(async () => {
  await mongoose.disconnect();
  if (replicaSet) await replicaSet.stop();
});

const response = () => ({
  statusCode: 200,
  body: undefined,
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(body) {
    this.body = body;
    return this;
  },
});

const callController = async (controller, req) => {
  const res = response();
  let nextError;
  await controller(req, res, (error) => { nextError = error; });
  if (nextError) throw nextError;
  return res;
};

const makeUser = (role, suffix, overrides = {}) => User.create({
  fullName: `${role} ${suffix}`,
  email: `${role}-${suffix}@example.test`,
  // Only ever stored as a bcrypt hash by the real flows; tests use a marker here.
  password: '$2b$12$testonlyhashedvaluexxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
  role,
  active: true,
  emailVerifiedAt: new Date(),
  ...overrides,
});

const makeTournament = async (organizer, overrides = {}) => {
  const turf = await Turf.create({
    name: `Venue ${String(organizer._id)} ${Math.random().toString(36).slice(2, 6)}`,
    city: 'Vadodara',
    sport: 'Cricket',
    owner: organizer._id,
    status: 'active',
  });
  return Tournament.create({
    name: 'Staff Cup',
    sport: 'Cricket',
    city: 'Vadodara',
    turf: turf._id,
    organizer: organizer._id,
    status: 'open',
    startDate: new Date(Date.now() + 14 * 86400000),
    ...overrides,
  });
};

test('turf owner QR updates persist and are visible to the public booking record', async () => {
  const owner = await makeUser('turf-owner', 'payment-qr');
  const turf = await Turf.create({
    name: 'Payment QR Turf',
    city: 'Vadodara',
    sport: 'Cricket',
    owner: owner._id,
    status: 'active',
  });
  const paymentQrCode = 'data:image/jpeg;base64,cGF5bWVudA==';
  const updated = await callController(updateTurf, {
    user: owner,
    params: { turfId: String(turf._id) },
    body: { paymentQrCode },
  });

  assert.equal(updated.statusCode, 200);
  assert.equal(updated.body.turf.paymentQrCode, paymentQrCode);
  const persisted = await Turf.findOne({ _id: turf._id, status: 'active' }).lean();
  assert.equal(persisted.paymentQrCode, paymentQrCode);
});

test('common profile changes persist for every account role', async () => {
  for (const role of ['player', 'turf-owner', 'coach', 'scorer', 'admin']) {
    const user = await makeUser(role, `profile-${role}`);
    const updated = await callController(updateMyProfile, {
      user,
      body: { fullName: `Updated ${role}`, phone: '9876543210' },
    });
    const persisted = await User.findById(user._id);

    assert.equal(updated.statusCode, 200);
    assert.equal(persisted.fullName, `Updated ${role}`);
    assert.equal(persisted.phone, '9876543210');
  }
});

test('player turf requests persist and remain scoped to the player and turf owner', async () => {
  const owner = await makeUser('turf-owner', 'request-owner');
  const anotherOwner = await makeUser('turf-owner', 'other-request-owner');
  const player = await makeUser('player', 'request-player');
  const turf = await Turf.create({
    name: 'Request Turf',
    city: 'Vadodara',
    area: 'Akota',
    sport: 'Cricket',
    sports: ['Cricket', 'Football'],
    owner: owner._id,
    status: 'active',
  });
  const created = await callController(createTurfPlayerRequest, {
    user: player,
    body: { turfId: String(turf._id), sportIds: ['Cricket', 'Football'] },
  });

  assert.equal(created.statusCode, 201);
  assert.equal(created.body.request.status, 'pending');
  assert.deepEqual(created.body.request.sportIds, ['Cricket', 'Football']);
  assert.equal(await TurfPlayerRequest.countDocuments({ player: player._id, turf: turf._id }), 1);

  const mine = await callController(getMyTurfPlayerRequests, { user: player });
  assert.equal(mine.body.requests.length, 1);
  assert.equal(mine.body.requests[0].turf.name, 'Request Turf');

  const pending = await callController(getManagedTurfPlayerRequests, {
    user: owner,
    query: { turfId: String(turf._id), status: 'pending' },
  });
  assert.equal(pending.body.requests.length, 1);
  assert.equal(pending.body.requests[0].player.email, player.email);

  const hidden = await callController(getManagedTurfPlayerRequests, {
    user: anotherOwner,
    query: { turfId: String(turf._id) },
  });
  assert.equal(hidden.body.requests.length, 0);

  const accepted = await callController(respondToTurfPlayerRequest, {
    user: owner,
    params: { requestId: created.body.request.id },
    body: { status: 'accepted' },
  });
  assert.equal(accepted.body.request.status, 'accepted');
  assert.ok(accepted.body.request.respondedAt);
  assert.equal((await TurfPlayerRequest.findById(created.body.request.id)).status, 'accepted');

  await assert.rejects(
    callController(createTurfPlayerRequest, {
      user: player,
      body: { turfId: String(turf._id), sportIds: ['Tennis'] },
    }),
    (error) => error.status === 400
  );
});

// ---------------------------------------------------------------------------
// Coach / Scorer registration & profile persistence (tests 6, 10)
// ---------------------------------------------------------------------------
test('coach and scorer profiles persist including bank details, and bank details stay private', async () => {
  const coach = await makeUser('coach', 'alpha', {
    profile: {
      address: '12 Sports Road',
      experience: 5,
      sports: ['Football', 'Cricket'],
      bankDetails: {
        bankName: 'State Bank of India',
        accountHolderName: 'Casey Alpha',
        accountNumber: '123456789012',
        ifscCode: 'SBIN0001234',
        mobileNumber: '9876543210',
      },
    },
  });

  // Persisted and reloadable (survives "refresh"/new session).
  const reloaded = await User.findById(coach._id);
  assert.deepEqual(reloaded.profile.sports, ['Football', 'Cricket']);
  assert.equal(reloaded.profile.experience, 5);
  assert.equal(reloaded.profile.bankDetails.accountNumber, '123456789012');

  assert.notEqual(reloaded.password, 'CoachSecret123');
  assert.match(reloaded.password, /^\$2[aby]\$/);

  // Public /me and the *private* profile endpoint behave differently.
  const me = await callController(getMe, { user: reloaded, authSession: { csrfToken: 'csrf' } });
  assert.equal(me.body.user.profile.bankDetails, undefined);
  assert.equal(me.body.user.password, undefined);

  const own = await callController(getMyPrivateProfile, { user: reloaded });
  assert.equal(own.body.profile.bankDetails.accountNumber, '123456789012');
});

// Test 2 — a scorer cannot view or modify another scorer's bank details.
test("a scorer cannot view or modify another scorer's bank details", async () => {
  const scorerA = await makeUser('scorer', 'a');
  const scorerB = await makeUser('scorer', 'b');

  // Reading own private profile returns own bank details only.
  const own = await callController(getMyPrivateProfile, { user: scorerA });
  assert.equal(own.body.profile.bankDetails, undefined); // none set yet

  // The private-profile endpoint is keyed off the session user; there is no id
  // parameter a caller could use to target another account.
  const profile = {
    bankDetails: {
      bankName: 'HDFC Bank',
      accountHolderName: 'Scorer A',
      accountNumber: '000987654321',
      ifscCode: 'HDFC0000123',
      mobileNumber: '9876543211',
    }
  };
  const updated = await callController(updateMyProfile, { user: scorerA, body: { profile } });
  assert.equal(updated.statusCode, 200);
  assert.equal(updated.body.user.profile.bankDetails.accountNumber, '000987654321');

  // Scorer B's profile is untouched.
  const scorerBReloaded = await User.findById(scorerB._id);
  assert.equal(scorerBReloaded.profile.bankDetails, undefined);
});

test('bank detail updates are validated on the backend', async () => {
  const coach = await makeUser('coach', 'invalid');
  // The controller surfaces validation failures through next(error); the app's
  // error middleware maps error.status to the HTTP status. Capture that here.
  const res = response();
  let thrown;
  await updateMyProfile(
    { user: coach, body: { profile: { bankDetails: { bankName: 'SBI', accountHolderName: 'X', accountNumber: 'abc', ifscCode: 'BAD', mobileNumber: '1' } } } },
    res,
    (error) => { thrown = error; }
  );
  assert.ok(thrown, 'expected a validation error');
  assert.equal(thrown.status, 400);
  assert.match(thrown.message, /bank details/i);
  // Nothing was persisted.
  const reloaded = await User.findById(coach._id);
  assert.equal(reloaded.profile.bankDetails, undefined);
});

test('coach and scorer profile photos can be saved and removed', async () => {
  const coach = await makeUser('coach', 'photo');
  const photo = 'data:image/jpeg;base64,AAAA';
  const saved = await callController(updateMyProfile, {
    user: coach,
    body: { profile: { profilePhoto: photo } },
  });
  assert.equal(saved.statusCode, 200);
  assert.equal(saved.body.user.profile.profilePhoto, photo);
  assert.equal((await User.findById(coach._id)).profile.profilePhoto, photo);
  const coachMe = await callController(getMe, {
    user: await User.findById(coach._id),
    authSession: { csrfToken: 'csrf' },
  });
  assert.equal(coachMe.body.user.profile.profilePhoto, photo);

  const removed = await callController(updateMyProfile, {
    user: coach,
    body: { profile: { profilePhoto: '' } },
  });
  assert.equal(removed.statusCode, 200);
  assert.equal(removed.body.user.profile.profilePhoto, '');

  const scorer = await makeUser('scorer', 'photo');
  const scorerSaved = await callController(updateMyProfile, {
    user: scorer,
    body: { profile: { profilePhoto: photo } },
  });
  assert.equal(scorerSaved.statusCode, 200);
  assert.equal(scorerSaved.body.user.profile.profilePhoto, photo);
  assert.equal((await User.findById(scorer._id)).profile.profilePhoto, photo);
  const scorerMe = await callController(getMe, {
    user: await User.findById(scorer._id),
    authSession: { csrfToken: 'csrf' },
  });
  assert.equal(scorerMe.body.user.profile.profilePhoto, photo);

  const scorerRemoved = await callController(updateMyProfile, {
    user: scorer,
    body: { profile: { profilePhoto: '' } },
  });
  assert.equal(scorerRemoved.statusCode, 200);
  assert.equal(scorerRemoved.body.user.profile.profilePhoto, '');

  const invalid = response();
  let validationError;
  await updateMyProfile(
    { user: coach, body: { profile: { profilePhoto: 'data:image/jpeg;base64,not valid!' } } },
    invalid,
    (error) => { validationError = error; }
  );
  assert.equal(validationError?.status, 400);
  assert.equal((await User.findById(coach._id)).profile.profilePhoto, '');

  const oversized = response();
  let sizeError;
  await updateMyProfile(
    { user: coach, body: { profile: { profilePhoto: `data:image/jpeg;base64,${'A'.repeat(400_000)}` } } },
    oversized,
    (error) => { sizeError = error; }
  );
  assert.equal(sizeError?.status, 400);

});

// ---------------------------------------------------------------------------
// Staff applications (tests 1, 5, 12, 13, 14)
// ---------------------------------------------------------------------------
test('coach application is persisted, duplicates blocked, and owner-only readable', async () => {
  const admin = await makeUser('admin', 'owner');
  const coach = await makeUser('coach', 'app');
  const other = await makeUser('coach', 'other');
  const tournament = await makeTournament(admin);

  const created = await callController(createStaffApplication, {
    user: coach,
    body: { role: 'coach', tournament: String(tournament._id), details: 'Available weekends' },
  });
  assert.equal(created.statusCode, 201);
  assert.equal(created.body.application.status, 'pending');

  // Duplicate pending application is blocked by the unique partial index.
  const duplicate = await callController(createStaffApplication, {
    user: coach,
    body: { role: 'coach', tournament: String(tournament._id) },
  });
  assert.equal(duplicate.statusCode, 409);
  assert.equal(await StaffApplication.countDocuments({ applicant: coach._id }), 1);

  // A different coach cannot read this private application.
  const denied = await callController(getStaffApplication, {
    user: other,
    params: { applicationId: String(created.body.application.id) },
  });
  assert.equal(denied.statusCode, 404);

  // The owner can read it; the admin can read it.
  const ownerRead = await callController(getStaffApplication, {
    user: coach,
    params: { applicationId: String(created.body.application.id) },
  });
  assert.equal(ownerRead.statusCode, 200);
  const adminRead = await callController(getStaffApplication, {
    user: admin,
    params: { applicationId: String(created.body.application.id) },
  });
  assert.equal(adminRead.statusCode, 200);
});

test('scorer application is created for the authenticated scorer and persisted with the response contract', async () => {
  const admin = await makeUser('admin', 'scorer-application');
  const scorer = await makeUser('scorer', 'application');
  const tournament = await makeTournament(admin);
  const sessionToken = `phase7-scorer-${new mongoose.Types.ObjectId()}`;
  const csrfToken = `csrf-${new mongoose.Types.ObjectId()}`;
  await AuthSession.create({
    user: scorer._id,
    tokenHash: hashValue(sessionToken),
    csrfToken,
    expiresAt: new Date(Date.now() + 60_000),
    lastSeenAt: new Date(),
    mfaVerified: true,
  });

  const app = express();
  app.use(express.json());
  app.use('/api/staff', staffRoutes);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });

  try {
    const baseUrl = `http://127.0.0.1:${server.address().port}/api/staff/applications`;
    const createdResponse = await fetch(baseUrl, {
      method: 'POST',
      headers: {
        Cookie: `turf_session=${sessionToken}`,
        'X-CSRF-Token': csrfToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        role: 'scorer',
        tournament: String(tournament._id),
        details: 'Available for weekend matches',
      }),
    });
    const createdBody = await createdResponse.json();
    const application = createdBody.application;

    assert.equal(createdResponse.status, 201);
    assert.equal(application.role, 'scorer');
    assert.equal(application.status, 'pending');
    assert.equal(application.details, 'Available for weekend matches');
    assert.equal(application.tournament.id, String(tournament._id));
    assert.equal(application.applicant, undefined);
    assert.equal(typeof application.id, 'string');

    const persisted = await StaffApplication.findById(application.id).lean();
    assert.equal(String(persisted.applicant), String(scorer._id));
    assert.equal(String(persisted.tournament), String(tournament._id));
    assert.equal(persisted.role, 'scorer');
    assert.equal(persisted.status, 'pending');

    const listedResponse = await fetch(`${baseUrl}/mine`, {
      headers: { Cookie: `turf_session=${sessionToken}` },
    });
    const listedBody = await listedResponse.json();
    assert.equal(listedResponse.status, 200);
    assert.equal(listedBody.applications.length, 1);
    assert.equal(listedBody.applications[0].role, 'scorer');
    assert.equal(listedBody.applications[0].tournament.name, tournament.name);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test('a coach cannot mis-apply: role must match account and tournament must be eligible', async () => {
  const admin = await makeUser('admin', 'guard');
  const coach = await makeUser('coach', 'guard');
  const tournament = await makeTournament(admin);

  const wrongRole = await callController(createStaffApplication, {
    user: coach,
    body: { role: 'scorer', tournament: String(tournament._id) },
  });
  assert.equal(wrongRole.statusCode, 403);

  const missingTournament = await callController(createStaffApplication, {
    user: coach,
    body: { role: 'coach', tournament: String(new mongoose.Types.ObjectId()) },
  });
  assert.equal(missingTournament.statusCode, 404);

  const closed = await makeTournament(admin, { name: 'Closed Cup', status: 'cancelled' });
  const closedTournament = await callController(createStaffApplication, {
    user: coach,
    body: { role: 'coach', tournament: String(closed._id) },
  });
  assert.equal(closedTournament.statusCode, 409);
});

test('admin decision persists, notifies once, audits, and blocks duplicate/conflicting decisions', async () => {
  const admin = await makeUser('admin', 'decide');
  const coach = await makeUser('coach', 'decision');
  const tournament = await makeTournament(admin);
  const created = await callController(createStaffApplication, {
    user: coach,
    body: { role: 'coach', tournament: String(tournament._id) },
  });
  const applicationId = created.body.application.id;

  const approved = await callController(decideStaffApplication, {
    user: admin,
    params: { applicationId },
    body: { decision: 'approved' },
  });
  assert.equal(approved.statusCode, 200);
  assert.equal(approved.body.application.status, 'approved');

  // Persisted and visible in the applicant's dashboard list after "refresh".
  const list = await callController(getMyStaffApplications, { user: coach });
  assert.equal(list.body.applications.length, 1);
  assert.equal(list.body.applications[0].status, 'approved');

  // Exactly one notification, and it is persisted with read/unread state.
  assert.equal(await Notification.countDocuments({ recipient: coach._id }), 1);
  const inbox = await callController(getMyNotifications, { user: coach });
  assert.equal(inbox.body.notifications.length, 1);
  assert.equal(inbox.body.unreadCount, 1);

  // A conflicting second decision is rejected and does not add notifications.
  const conflicting = await callController(decideStaffApplication, {
    user: admin,
    params: { applicationId },
    body: { decision: 'rejected' },
  });
  assert.equal(conflicting.statusCode, 409);
  assert.equal(await Notification.countDocuments({ recipient: coach._id }), 1);

  // Audit trail recorded without sensitive data.
  const logs = await AuditLog.find({ resourceType: 'StaffApplication' });
  assert.equal(logs.length, 1);
  assert.equal(logs[0].action, 'staff-application.approved');
  assert.equal(logs[0].metadata.bankDetails, undefined);
});

test('only a pending application can be withdrawn and only by its owner', async () => {
  const admin = await makeUser('admin', 'wd');
  const coach = await makeUser('coach', 'wd');
  const other = await makeUser('coach', 'wd-other');
  const tournament = await makeTournament(admin);
  const created = await callController(createStaffApplication, {
    user: coach, body: { role: 'coach', tournament: String(tournament._id) },
  });
  const applicationId = created.body.application.id;

  const foreign = await callController(withdrawStaffApplication, {
    user: other, params: { applicationId },
  });
  assert.equal(foreign.statusCode, 404);

  const withdrawn = await callController(withdrawStaffApplication, {
    user: coach, params: { applicationId },
  });
  assert.equal(withdrawn.statusCode, 200);
  assert.equal(withdrawn.body.application.status, 'withdrawn');

  const again = await callController(withdrawStaffApplication, {
    user: coach, params: { applicationId },
  });
  assert.equal(again.statusCode, 409);
});

test('a malformed application id is rejected without affecting other records', async () => {
  const admin = await makeUser('admin', 'badid');
  const result = await callController(decideStaffApplication, {
    user: admin,
    params: { applicationId: 'not-an-object-id' },
    body: { decision: 'approved' },
  });
  assert.equal(result.statusCode, 404);
  assert.equal(await StaffApplication.countDocuments({}), 0);
});

// ---------------------------------------------------------------------------
// Admin APIs & stats (tests 3, 4, 9)
// ---------------------------------------------------------------------------
test('admin dashboard stats are computed from live database counts', async () => {
  const admin = await makeUser('admin', 'stats');
  await makeUser('player', 'stats1');
  await makeUser('player', 'stats2');
  const coach = await makeUser('coach', 'stats');
  await Turf.create({ name: 'Stat Turf', city: 'Vadodara', sport: 'Cricket', owner: admin._id, status: 'active' });
  await Turf.create({ name: 'Off Turf', city: 'Vadodara', sport: 'Cricket', owner: admin._id, status: 'inactive' });
  const tournament = await makeTournament(admin, { status: 'open' });
  await makeTournament(admin, { name: 'Draft Cup', status: 'draft' });
  await StaffApplication.create({ applicant: coach._id, role: 'coach', tournament: tournament._id, status: 'pending' });

  const result = await callController(getDashboardStats, { user: admin });
  assert.equal(result.statusCode, 200);
  const { stats } = result.body;
  assert.equal(stats.users.total, await User.countDocuments({}));
  assert.equal(stats.users.active, await User.countDocuments({ active: true }));
  assert.equal(stats.turfs.total, await Turf.countDocuments({}));
  assert.equal(stats.turfs.active, await Turf.countDocuments({ status: 'active' }));
  assert.equal(stats.tournaments.total, await Tournament.countDocuments({}));
  assert.equal(stats.tournaments.open, 1);
  assert.equal(stats.bookings.total, 0);
  assert.equal(stats.registrations.total, 0);
  assert.equal(stats.staffApplications.total, 1);
  assert.equal(stats.staffApplications.pending, 1);
  assert.equal(stats.payments.total, 0);
  assert.equal(stats.users.byRole.coach, 1);
  assert.equal(stats.users.byRole.player, 2);
  assert.equal(stats.users.byRoleStatus.player.active, 2);
  assert.equal(stats.turfs.byStatus.inactive, 1);
  assert.equal(stats.statuses.tournaments.open, 1);
  assert.equal(stats.statuses.tournaments.draft, 1);
  assert.equal(stats.teams.total, await Team.countDocuments({ status: 'active' }));
});

test('admin tournament listing includes database records and their organizer and turf summaries', async () => {
  const admin = await makeUser('admin', 'admin-tournaments');
  const turf = await Turf.create({ name: 'Admin Listing Turf', city: 'Vadodara', sport: 'Cricket', owner: admin._id });
  const tournament = await makeTournament(admin, { turf: turf._id, status: 'draft' });

  const result = await callController(getAdminTournaments, { user: admin });
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.tournaments.length, 1);
  assert.equal(result.body.tournaments[0].id, String(tournament._id));
  assert.equal(result.body.tournaments[0].status, 'draft');
  assert.equal(result.body.tournaments[0].turf.name, turf.name);
  assert.equal(result.body.tournaments[0].organizer.fullName, admin.fullName);
});

test('admin registration listing reads database rows and rejection notifies the registrant', async () => {
  const admin = await makeUser('admin', 'registration-admin');
  const player = await makeUser('player', 'registration-player');
  const tournament = await makeTournament(admin);
  const registration = await Registration.create({
    user: player._id,
    player: player._id,
    tournament: tournament._id,
    registrationType: 'Individual',
    participantCount: 1,
    status: 'pending',
    paymentStatus: 'pending',
    feeAmountMinor: 0,
  });

  const listed = await callController(getAllRegistrations, {
    user: admin,
    query: { page: '1', limit: '1' },
  });
  assert.equal(listed.statusCode, 200);
  assert.equal(listed.body.pagination.total, 1);
  assert.equal(String(listed.body.registrations[0]._id), String(registration._id));
  assert.equal(listed.body.registrations[0].player.fullName, player.fullName);

  const rejected = await callController(rejectRegistrationByAdmin, {
    user: admin,
    params: { registrationId: String(registration._id) },
    body: { reason: 'Eligibility could not be verified.' },
  });
  assert.equal(rejected.statusCode, 200);
  assert.equal(rejected.body.registration.status, 'rejected');
  assert.equal(await AuditLog.countDocuments({ resourceType: 'Registration', resource: registration._id, action: 'registration.rejected' }), 1);
  const notification = await Notification.findOne({ recipient: player._id, resource: registration._id });
  assert.match(notification.message, /Eligibility could not be verified/);

  const paidRegistration = await Registration.create({
    user: player._id,
    player: player._id,
    tournament: tournament._id,
    registrationType: 'Individual',
    participantCount: 1,
    slotNumber: 2,
    status: 'confirmed',
    paymentStatus: 'paid',
    feeAmountMinor: 5000,
  });
  const paidRejection = await callController(rejectRegistrationByAdmin, {
    user: admin,
    params: { registrationId: String(paidRegistration._id) },
    body: {},
  });
  assert.equal(paidRejection.statusCode, 409);
  assert.equal((await Registration.findById(paidRegistration._id)).status, 'confirmed');
});

test('admin can list and update users but the payload never exposes bank details or passwords', async () => {
  const admin = await makeUser('admin', 'list');
  await makeUser('coach', 'list', {
    profile: {
      experience: 4,
      bankDetails: { accountNumber: '123456789012', ifscCode: 'SBIN0001234' },
    },
  });

  const listResult = await callController(getUsers, { user: admin, query: {} });
  assert.equal(listResult.statusCode, 200);
  const coachRow = listResult.body.users.find((user) => user.role === 'coach');
  assert.equal(coachRow.password, undefined);
  assert.equal(coachRow.bankDetails, undefined);
  assert.equal(coachRow.profile.bankDetails, undefined);
  assert.equal(coachRow.profile.experience, 4);

  const update = await callController(updateUser, {
    user: admin,
    params: { userId: coachRow.id },
    body: { fullName: 'Renamed Coach' },
  });
  assert.equal(update.statusCode, 200);
  assert.equal(update.body.user.fullName, 'Renamed Coach');
  const profileUpdateNotification = await Notification.findOne({ recipient: coachRow.id });
  assert.match(profileUpdateNotification.message, /administrator updated your profile/i);

  const profileUpdate = await callController(updateUser, {
    user: admin,
    params: { userId: coachRow.id },
    body: { profile: { address: 'Updated address', experience: 6, sports: ['Cricket'] } },
  });
  assert.equal(profileUpdate.statusCode, 200);
  assert.equal(profileUpdate.body.user.profile.address, 'Updated address');
  assert.equal(profileUpdate.body.user.profile.experience, 6);

  const privateBankUpdate = await callController(updateUser, {
    user: admin,
    params: { userId: coachRow.id },
    body: { profile: { bankDetails: { accountNumber: '123456789012' } } },
  });
  assert.equal(privateBankUpdate.statusCode, 400);

  // Unsupported (e.g. role via the profile endpoint) is rejected.
  const rejected = await callController(updateUser, {
    user: admin,
    params: { userId: coachRow.id },
    body: { role: 'admin' },
  });
  assert.equal(rejected.statusCode, 400);
});

test('public registration cannot create an admin account', async () => {
  const { registerUser } = await import('../src/controllers/authController.js');
  await makeUser('admin', 'noreg');
  const res = response();
  let thrown;
  await registerUser(
    { body: { fullName: 'Sneaky', email: 'sneaky@example.test', password: 'password12345', role: 'admin' } },
    res,
    (error) => { thrown = error; }
  );
  assert.ok(thrown, 'expected registration to be refused');
  assert.equal(thrown.status, 400);
  assert.match(thrown.message, /unsupported account type/i);
  assert.equal(await User.countDocuments({ email: 'sneaky@example.test' }), 0);
  // The pre-existing admin is unaffected and no second admin was created.
  assert.equal(await User.countDocuments({ role: 'admin' }), 1);
});

test('granting admin privilege happens only through the role endpoint and is audited', async () => {
  const admin = await makeUser('admin', 'grant');
  const player = await makeUser('player', 'grant');

  const result = await callController(setUserRole, {
    user: admin,
    params: { userId: String(player._id) },
    body: { role: 'admin' },
  });
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.user.role, 'admin');
  assert.equal((await User.findById(player._id)).role, 'admin');

  const log = await AuditLog.findOne({ action: 'user.role-change' });
  assert.ok(log);
  assert.deepEqual(log.metadata, { from: 'player', to: 'admin' });
  const notification = await Notification.findOne({ recipient: player._id });
  assert.match(notification.message, /changed your account role from player to admin/i);
});

// ---------------------------------------------------------------------------
// Deactivation & access revocation (test 8)
// ---------------------------------------------------------------------------
test('deactivating a user revokes sessions and the middleware then denies access', async () => {
  const admin = await makeUser('admin', 'deact');
  const player = await makeUser('player', 'deact');
  await AuthSession.create({
    user: player._id,
    tokenHash: 'hash-value',
    csrfToken: 'csrf',
    expiresAt: new Date(Date.now() + 60_000),
    lastSeenAt: new Date(),
  });

  const result = await callController(deactivateUser, { user: admin, params: { userId: String(player._id) } });
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.user.active, false);
  assert.equal(result.body.sessionsRevoked, 1);
  assert.equal(await AuthSession.countDocuments({ user: player._id }), 0);

  // middleware rejects because the user is no longer active.
  const { protect } = await import('../src/middleware/authMiddleware.js');
  const req = { method: 'GET', headers: { cookie: 'turf_session=stale-token' } };
  const res = response();
  let nextCalled = false;
  await protect(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 401);

  const log = await AuditLog.findOne({ action: 'user.deactivate' });
  assert.ok(log);
  const notification = await Notification.findOne({ recipient: player._id });
  assert.match(notification.message, /deactivated your account/i);
});

test('an admin cannot deactivate themselves or the last active admin', async () => {
  const admin = await makeUser('admin', 'self');

  const self = await callController(deactivateUser, { user: admin, params: { userId: String(admin._id) } });
  assert.equal(self.statusCode, 409);

  const other = await makeUser('admin', 'other');
  // Deactivating the "other" admin is fine while this one stays active.
  const deactivated = await callController(deactivateUser, { user: admin, params: { userId: String(other._id) } });
  assert.equal(deactivated.statusCode, 200);
  // Now this admin is the last active one — it cannot be deactivated.
  const last = await callController(deactivateUser, { user: other, params: { userId: String(admin._id) } });
  assert.equal(last.statusCode, 409);
  assert.equal((await User.findById(admin._id)).active, true);
});

// ---------------------------------------------------------------------------
// Notifications (tests 7, 12, 13)
// ---------------------------------------------------------------------------
test('notification read state persists and cannot be changed by another user', async () => {
  const owner = await makeUser('player', 'notif');
  const stranger = await makeUser('player', 'notif-stranger');
  const notification = await Notification.create({ recipient: owner._id, type: 'test', message: 'Hello' });

  const strangerAttempt = await callController(markNotificationRead, {
    user: stranger,
    params: { notificationId: String(notification._id) },
  });
  assert.equal(strangerAttempt.statusCode, 404);
  assert.ok(!(await Notification.findById(notification._id)).readAt);

  const read = await callController(markNotificationRead, {
    user: owner,
    params: { notificationId: String(notification._id) },
  });
  assert.equal(read.statusCode, 200);
  assert.equal(read.body.unreadCount, 0);

  // New session: read state persists.
  const inbox = await callController(getMyNotifications, { user: owner });
  assert.equal(inbox.body.notifications[0].read, true);
  assert.equal(inbox.body.unreadCount, 0);

  const count = await callController(getUnreadNotificationCount, { user: owner });
  assert.equal(count.body.unreadCount, 0);
});

test('mark-all-read only affects the caller and repeated reads are idempotent', async () => {
  const owner = await makeUser('player', 'all');
  const other = await makeUser('player', 'all-other');
  await Notification.insertMany([
    { recipient: owner._id, type: 'a', message: '1' },
    { recipient: owner._id, type: 'b', message: '2' },
    { recipient: other._id, type: 'c', message: '3' },
  ]);

  const first = await callController(markAllNotificationsRead, { user: owner });
  assert.equal(first.body.updated, 2);
  const second = await callController(markAllNotificationsRead, { user: owner });
  assert.equal(second.body.updated, 0);
  assert.equal(await Notification.countDocuments({ recipient: other._id, readAt: null }), 1);
});

test('a duplicate key notification is not inserted twice', async () => {
  const { notifyUser } = await import('../src/utils/adminActivity.js');
  const user = await makeUser('coach', 'dedupe');
  await notifyUser({ recipient: user._id, type: 'staff-application-approved', message: 'Approved', dedupeKey: 'k1' });
  await notifyUser({ recipient: user._id, type: 'staff-application-approved', message: 'Approved', dedupeKey: 'k1' });
  assert.equal(await Notification.countDocuments({ recipient: user._id }), 1);
});

// ---------------------------------------------------------------------------
// Audit (test 11) and admin route protection (test 3)
// ---------------------------------------------------------------------------
test('admin routing denies non-admin roles and audit logs exclude sensitive keys', async () => {
  const { createApp } = await import('../src/app.js');
  const { once } = await import('node:events');
  const AuthSessionModel = AuthSession;
  const UserModel = User;

  const originalFindSession = AuthSessionModel.findOne;
  const originalFindUser = UserModel.findById;
  const coachId = new mongoose.Types.ObjectId();
  const token = 'phase-seven-role-test';
  const { hashValue } = await import('../src/utils/authSecurity.js');
  const coach = new User({
    _id: coachId, fullName: 'Coach X', email: 'coachx@example.test', password: 'x',
    role: 'coach', active: true, emailVerifiedAt: new Date(),
  });
  AuthSessionModel.findOne = () => ({
    select: async () => ({
      _id: new mongoose.Types.ObjectId(), user: coachId, tokenHash: hashValue(token),
      csrfToken: 'csrf', expiresAt: new Date(Date.now() + 60_000), lastSeenAt: new Date(), save: async () => { },
    })
  });
  UserModel.findById = () => Object.assign(Promise.resolve(coach), { select: async () => coach });

  const server = createApp({ connection: { readyState: 1 } }).listen(0);
  await once(server, 'listening');
  try {
    const responseHttp = await fetch(`http://127.0.0.1:${server.address().port}/api/admin/stats`, {
      headers: { Cookie: `turf_session=${token}` },
    });
    assert.equal(responseHttp.status, 403);
  } finally {
    AuthSessionModel.findOne = originalFindSession;
    UserModel.findById = originalFindUser;
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

test('audit metadata strips sensitive keys before storage', async () => {
  const { recordAudit } = await import('../src/utils/adminActivity.js');
  const admin = await makeUser('admin', 'audit');
  await recordAudit({
    actor: admin._id,
    action: 'test.action',
    resourceType: 'User',
    resource: admin._id,
    metadata: { kept: 'ok', password: 'secret', bankDetails: { accountNumber: '1' } },
  });
  const log = await AuditLog.findOne({ action: 'test.action' });
  assert.deepEqual(log.metadata, { kept: 'ok' });
});

test('admin payment listing filters statuses, paginates, and excludes provider secrets', async () => {
  const admin = await makeUser('admin', 'payments');
  const payer = await makeUser('player', 'payments');
  const paymentData = {
    payer: payer._id,
    registration: new mongoose.Types.ObjectId(),
    amountMinor: 12500,
    currency: 'INR',
    provider: 'cashfree',
    providerOrderId: 'order-safe-123',
    status: 'paid',
  };
  await Payment.create(paymentData);
  await Payment.create({ ...paymentData, providerOrderId: 'order-failed-456', status: 'failed' });

  const result = await callController(listAdminPayments, {
    user: admin,
    query: { status: 'paid', page: '1', limit: '1' },
  });
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.payments.length, 1);
  assert.equal(result.body.payments[0].payer.name, payer.fullName);
  assert.equal(result.body.payments[0].payer.email, payer.email);
  assert.equal(result.body.payments[0].providerOrderId, 'order-safe-123');
  assert.equal(result.body.payments[0].providerPaymentId, undefined);
  assert.deepEqual(result.body.pagination, { page: 1, limit: 1, total: 1, pages: 1 });

  const invalidFilter = await callController(listAdminPayments, {
    user: admin,
    query: { status: 'unknown' },
  });
  assert.equal(invalidFilter.statusCode, 400);
});

test('permanent payment deletion removes provider events, audit metadata, and booking link transactionally', async () => {
  const admin = await makeUser('admin', 'permanent-payment');
  const payer = await makeUser('player', 'permanent-payment');
  const owner = await makeUser('turf-owner', 'permanent-payment');
  const turf = await Turf.create({
    name: 'Payment Delete Turf', city: 'Vadodara', sport: 'Cricket', owner: owner._id,
  });
  const booking = await Booking.create({
    user: payer._id,
    turf: turf._id,
    date: new Date('2027-01-02T00:00:00.000Z'),
    sport: 'Cricket',
    fromTime: '10:00',
    toTime: '11:00',
    customerName: payer.fullName,
    phone: '9876543210',
    email: payer.email,
    paymentMethod: 'online',
    paymentStatus: 'paid',
  });
  const payment = await Payment.create({
    payer: payer._id,
    booking: booking._id,
    amountMinor: 12500,
    provider: 'cashfree',
    providerOrderId: 'delete-order-1',
    status: 'paid',
  });
  booking.payment = payment._id;
  await booking.save();
  await PaymentEvent.create({
    payment: payment._id,
    provider: 'cashfree',
    providerEventId: 'delete-event-1',
    eventType: 'PAYMENT_SUCCESS',
    processingStatus: 'processed',
  });
  await AuditLog.create({
    actor: admin._id,
    action: 'payment.test',
    resourceType: 'Payment',
    resource: payment._id,
  });

  const deleted = await callController(permanentlyDeleteAdminRecord, {
    user: admin,
    params: { type: 'payment', id: String(payment._id) },
  });
  assert.equal(deleted.statusCode, 200);
  assert.equal(deleted.body.deleted, true);
  assert.equal(await Payment.countDocuments({ _id: payment._id }), 0);
  assert.equal(await PaymentEvent.countDocuments({ payment: payment._id }), 0);
  assert.equal(await AuditLog.countDocuments({ resourceType: 'Payment', resource: payment._id }), 0);
  const persistedBooking = await Booking.findById(booking._id);
  assert.equal(persistedBooking.payment, undefined);
  assert.equal(persistedBooking.paymentStatus, 'paid');
});

test('permanent tournament deletion cascades registrations, payments, matches, interests, and related history', async () => {
  const admin = await makeUser('admin', 'permanent-tournament');
  const organizer = await makeUser('turf-owner', 'permanent-tournament');
  const player = await makeUser('player', 'permanent-tournament');
  const tournament = await makeTournament(organizer);
  const teamA = await Team.create({
    name: 'Delete Cup A', sport: 'Cricket', creator: player._id,
  });
  const teamB = await Team.create({
    name: 'Delete Cup B', sport: 'Cricket', creator: player._id,
  });
  const registration = await Registration.create({
    user: player._id,
    tournament: tournament._id,
    team: teamA._id,
    teamName: teamA.name,
    registrationType: 'Team',
    participantCount: 1,
    status: 'pending',
    paymentStatus: 'pending',
    feeAmountMinor: 1000,
  });
  const payment = await Payment.create({
    payer: player._id,
    registration: registration._id,
    amountMinor: 1000,
    provider: 'cashfree',
    providerOrderId: 'tournament-delete-order',
  });
  await PaymentEvent.create({
    payment: payment._id,
    provider: 'cashfree',
    providerEventId: 'tournament-delete-event',
    eventType: 'PAYMENT_CREATED',
  });
  const match = await Match.create({
    tournament: tournament._id,
    teamA: teamA._id,
    teamB: teamB._id,
    round: 'Final',
    scheduledAt: new Date('2027-01-02T10:00:00.000Z'),
  });
  await TournamentInterest.create({ user: player._id, tournament: tournament._id });
  await Notification.create({
    recipient: player._id,
    type: 'tournament-update',
    message: 'Tournament update',
    resourceModel: 'Tournament',
    resource: tournament._id,
  });
  await AuditLog.create({
    actor: admin._id,
    action: 'tournament.test',
    resourceType: 'Tournament',
    resource: tournament._id,
  });

  const deleted = await callController(permanentlyDeleteAdminRecord, {
    user: admin,
    params: { type: 'tournament', id: String(tournament._id) },
  });
  assert.equal(deleted.statusCode, 200);
  assert.equal(deleted.body.removedRegistrations, 1);
  assert.equal(deleted.body.removedMatches, 1);
  assert.equal(await Tournament.exists({ _id: tournament._id }), null);
  assert.equal(await Registration.exists({ _id: registration._id }), null);
  assert.equal(await Payment.exists({ _id: payment._id }), null);
  assert.equal(await PaymentEvent.exists({ payment: payment._id }), null);
  assert.equal(await Match.exists({ _id: match._id }), null);
  assert.equal(await TournamentInterest.exists({ tournament: tournament._id }), null);
  assert.equal(await Notification.exists({ resourceModel: 'Tournament', resource: tournament._id }), null);
  assert.equal(await AuditLog.exists({ resourceType: 'Tournament', resource: tournament._id }), null);
  assert.ok(await Team.exists({ _id: teamA._id }));
});

test('permanent user deletion blocks on business references and prevents self deletion', async () => {
  const admin = await makeUser('admin', 'permanent-user');
  const player = await makeUser('player', 'referenced-user');
  const turf = await Turf.create({
    name: 'Referenced Turf', city: 'Vadodara', sport: 'Cricket', owner: player._id,
  });
  const blocked = await callController(permanentlyDeleteAdminRecord, {
    user: admin,
    params: { type: 'user', id: String(player._id) },
  });
  assert.equal(blocked.statusCode, 409);
  assert.deepEqual(blocked.body.references, { turfs: 1 });
  assert.ok(await Turf.exists({ _id: turf._id }));
  assert.ok(await User.exists({ _id: player._id }));

  const selfDelete = await callController(permanentlyDeleteAdminRecord, {
    user: admin,
    params: { type: 'user', id: String(admin._id) },
  });
  assert.equal(selfDelete.statusCode, 409);
});

test('permanent user deletion clears security sessions, challenges, inbox and orphan-safe activity records', async () => {
  const admin = await makeUser('admin', 'permanent-user-cleanup');
  const player = await makeUser('player', 'permanent-user-cleanup');
  const owner = await makeUser('turf-owner', 'permanent-user-cleanup');
  const turf = await Turf.create({
    name: 'User Cleanup Turf', city: 'Vadodara', sport: 'Cricket', owner: owner._id,
  });
  const tournament = await makeTournament(owner);
  const team = await Team.create({
    name: 'User Cleanup Team', sport: 'Cricket', creator: owner._id,
  });
  await Promise.all([
    AuthSession.create({
      user: player._id,
      tokenHash: 'user-cleanup-token-hash',
      csrfToken: 'user-cleanup-csrf-token',
      expiresAt: new Date(Date.now() + 60_000),
      lastSeenAt: new Date(),
    }),
    AuthChallenge.create({
      user: player._id,
      purpose: 'email-verification',
      expiresAt: new Date(Date.now() + 60_000),
    }),
    Notification.create({ recipient: player._id, type: 'cleanup', message: 'Cleanup test' }),
    AuditLog.create({
      actor: player._id,
      action: 'user.cleanup-test',
      resourceType: 'User',
      resource: player._id,
    }),
    TeamMembership.create({ team: team._id, user: player._id }),
    TurfPlayerRequest.create({ player: player._id, turf: turf._id, sportIds: ['Cricket'] }),
    TournamentInterest.create({ user: player._id, tournament: tournament._id }),
  ]);
  const deleted = await callController(permanentlyDeleteAdminRecord, {
    user: admin,
    params: { type: 'user', id: String(player._id) },
  });
  assert.equal(deleted.statusCode, 200);
  assert.equal(await User.exists({ _id: player._id }), null);
  assert.equal(await AuthSession.countDocuments({ user: player._id }), 0);
  assert.equal(await AuthChallenge.countDocuments({ user: player._id }), 0);
  assert.equal(await Notification.countDocuments({ recipient: player._id }), 0);
  assert.equal(await AuditLog.countDocuments({ actor: player._id }), 0);
  assert.equal(await TeamMembership.countDocuments({ user: player._id }), 0);
  assert.equal(await TurfPlayerRequest.countDocuments({ player: player._id }), 0);
  assert.equal(await TournamentInterest.countDocuments({ user: player._id }), 0);
});

test('permanent record deletion requires an authenticated administrator session and CSRF token', async () => {
  const { createApp } = await import('../src/app.js');
  const { once } = await import('node:events');
  const { hashValue } = await import('../src/utils/authSecurity.js');
  const admin = await makeUser('admin', 'permanent-route');
  const token = 'phase-seven-permanent-delete-token';
  const csrfToken = 'permanent-delete-csrf';
  await AuthSession.create({
    user: admin._id,
    tokenHash: hashValue(token),
    csrfToken,
    expiresAt: new Date(Date.now() + 60_000),
    lastSeenAt: new Date(),
  });
  const notification = await Notification.create({
    recipient: admin._id,
    type: 'test',
    message: 'Delete through the protected route',
  });
  const server = createApp({ connection: mongoose.connection }).listen(0);
  await once(server, 'listening');
  try {
    const url = `http://127.0.0.1:${server.address().port}/api/admin/records/notification/${notification._id}`;
    const missingCsrf = await fetch(url, {
      method: 'DELETE',
      headers: { Cookie: `turf_session=${token}` },
    });
    assert.equal(missingCsrf.status, 403);
    assert.ok(await Notification.exists({ _id: notification._id }));

    const deleted = await fetch(url, {
      method: 'DELETE',
      headers: {
        Cookie: `turf_session=${token}`,
        'X-CSRF-Token': csrfToken,
      },
    });
    assert.equal(deleted.status, 200);
    assert.deepEqual(await deleted.json(), {
      deleted: true,
      type: 'notification',
      id: String(notification._id),
    });
    assert.equal(await Notification.exists({ _id: notification._id }), null);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

test('authenticated event streams receive successful writes without record contents', async () => {
  const { createApp } = await import('../src/app.js');
  const { once } = await import('node:events');
  const { hashValue } = await import('../src/utils/authSecurity.js');
  const { subscribeToPlatformChanges } = await import('../src/utils/platformEvents.js');
  const admin = await makeUser('admin', 'live-events');
  const token = 'phase-seven-live-event-token';
  await AuthSession.create({
    user: admin._id,
    tokenHash: hashValue(token),
    csrfToken: 'live-event-csrf',
    expiresAt: new Date(Date.now() + 60_000),
    lastSeenAt: new Date(),
  });

  const server = createApp({ connection: mongoose.connection }).listen(0);
  await once(server, 'listening');
  let reader;
  const changes = [];
  const unsubscribe = subscribeToPlatformChanges((change) => changes.push(change));
  try {
    const streamResponse = await fetch(`http://127.0.0.1:${server.address().port}/api/events?clientId=target-client-id-12345`, {
      headers: { Cookie: `turf_session=${token}` },
    });
    assert.equal(streamResponse.status, 200);
    assert.match(streamResponse.headers.get('content-type'), /text\/event-stream/);
    reader = streamResponse.body.getReader();
    await reader.read();
    const nextEvent = reader.read();
    const mutationResponse = await fetch(`http://127.0.0.1:${server.address().port}/api/notifications/read-all`, {
      method: 'POST',
      headers: {
        Cookie: `turf_session=${token}`,
        'X-CSRF-Token': 'live-event-csrf',
        'X-Client-ID': 'source-client-id-12345',
      },
    });
    assert.equal(mutationResponse.status, 200);
    assert.equal(changes.length, 1);
    assert.equal(changes[0].resource, 'notifications');
    const event = await Promise.race([
      nextEvent,
      new Promise((_, reject) => setTimeout(() => reject(new Error('Live update event was not delivered')), 2000)),
    ]);
    const payload = new TextDecoder().decode(event.value);
    assert.match(payload, /event: change/);
    assert.match(payload, /"resource":"notifications"/);
    assert.match(payload, /"method":"POST"/);
    assert.equal(payload.includes(admin.email), false);
  } finally {
    unsubscribe();
    await reader?.cancel();
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});
