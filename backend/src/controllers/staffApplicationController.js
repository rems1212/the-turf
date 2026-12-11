import mongoose from 'mongoose';
import StaffApplication from '../models/StaffApplication.js';
import Tournament from '../models/Tournament.js';
import { notifyUser, recordAudit } from '../utils/adminActivity.js';

const httpError = (status, message) => Object.assign(new Error(message), { status });

const STAFF_ROLES = ['coach', 'scorer'];

// The application resource serialized for the applicant. Private fields such as
// the reviewer's notes are intentionally included only for the owner or an admin.
const serializeApplication = (application, { includeReviewer = false } = {}) => ({
  id: String(application._id),
  role: application.role,
  status: application.status,
  details: application.details || '',
  tournament: application.tournament ? {
    id: String(application.tournament._id || application.tournament),
    name: application.tournament.name || '',
    sport: application.tournament.sport || '',
    status: application.tournament.status || '',
  } : null,
  reviewedAt: application.reviewedAt || null,
  ...(includeReviewer ? { reviewedBy: application.reviewedBy ? String(application.reviewedBy) : null } : {}),
  createdAt: application.createdAt,
  updatedAt: application.updatedAt,
});

// ---------------------------------------------------------------------------
// Applicant-facing
// ---------------------------------------------------------------------------

// Any staff member may list ONLY their own applications (scoped by the
// authenticated user id — never a client-supplied id).
export const getMyStaffApplications = async (req, res, next) => {
  try {
    const applications = await StaffApplication.find({ applicant: req.user._id })
      .populate('tournament', 'name sport status')
      .sort({ createdAt: -1 });
    return res.json({ applications: applications.map((application) => serializeApplication(application, { includeReviewer: true })) });
  } catch (error) {
    return next(error);
  }
};

export const createStaffApplication = async (req, res, next) => {
  try {
    const allowed = new Set(['role', 'tournament', 'details']);
    if (!req.body || Object.keys(req.body).some((key) => !allowed.has(key))) {
      return res.status(400).json({ message: 'Unsupported application field' });
    }
    const { role, tournament: tournamentId, details } = req.body;

    // A coach may only register a coach application and a scorer a scorer one;
    // the applicant is always the authenticated user.
    if (!STAFF_ROLES.includes(req.user.role)) {
      return res.status(403).json({ message: 'Only coaches and scorers can apply' });
    }
    if (role !== req.user.role) {
      return res.status(403).json({ message: 'Application role must match your account role' });
    }
    if (details !== undefined && (typeof details !== 'string' || details.length > 5000)) {
      return res.status(400).json({ message: 'Application details are invalid' });
    }
    if (!mongoose.isValidObjectId(tournamentId)) {
      return res.status(400).json({ message: 'A valid tournament is required' });
    }
    const tournament = await Tournament.findById(tournamentId).select('_id name sport status');
    if (!tournament) return res.status(404).json({ message: 'Tournament not found' });
    if (['draft', 'cancelled', 'completed'].includes(tournament.status)) {
      return res.status(409).json({ message: 'This tournament is not accepting staff applications' });
    }

    let application;
    try {
      application = await StaffApplication.create({
        applicant: req.user._id,
        role,
        tournament: tournament._id,
        details: details?.trim() || undefined,
      });
    } catch (error) {
      // The unique partial index blocks a second *pending* application for the
      // same applicant, role and tournament.
      if (error.code === 11000) {
        return res.status(409).json({ message: 'You already have a pending application for this tournament' });
      }
      throw error;
    }

    return res.status(201).json({ application: serializeApplication(application, { includeReviewer: true }) });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ message: error.message });
    return next(error);
  }
};

// Withdraw only your own pending application.
export const withdrawStaffApplication = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.applicationId)) {
      return res.status(404).json({ message: 'Application not found' });
    }
    const application = await StaffApplication.findById(req.params.applicationId);
    if (!application || String(application.applicant) !== String(req.user._id)) {
      // A non-owner sees the same 404 as a missing record (no existence leak).
      return res.status(404).json({ message: 'Application not found' });
    }
    if (application.status !== 'pending') {
      return res.status(409).json({ message: 'Only pending applications can be withdrawn' });
    }
    application.status = 'withdrawn';
    await application.save();
    return res.json({ application: serializeApplication(application, { includeReviewer: true }) });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ message: error.message });
    return next(error);
  }
};

// A non-owner must not be able to read another applicant's private application.
export const getStaffApplication = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.applicationId)) {
      return res.status(404).json({ message: 'Application not found' });
    }
    const application = await StaffApplication.findById(req.params.applicationId)
      .populate('tournament', 'name sport status');
    if (!application) return res.status(404).json({ message: 'Application not found' });
    const isOwner = String(application.applicant) === String(req.user._id);
    const isAdmin = req.user.role === 'admin';
    if (!isOwner && !isAdmin) return res.status(404).json({ message: 'Application not found' });
    return res.json({ application: serializeApplication(application, { includeReviewer: isAdmin }) });
  } catch (error) {
    return next(error);
  }
};

// ---------------------------------------------------------------------------
// Admin-facing
// ---------------------------------------------------------------------------

export const listStaffApplications = async (req, res, next) => {
  try {
    const filters = {};
    if (req.query.status !== undefined) {
      if (!['pending', 'approved', 'rejected', 'withdrawn'].includes(req.query.status)) {
        return res.status(400).json({ message: 'Status filter is invalid' });
      }
      filters.status = req.query.status;
    }
    if (req.query.role !== undefined) {
      if (!STAFF_ROLES.includes(req.query.role)) {
        return res.status(400).json({ message: 'Role filter is invalid' });
      }
      filters.role = req.query.role;
    }
    const applications = await StaffApplication.find(filters)
      .populate('applicant', 'fullName email phone role')
      .populate('tournament', 'name sport status')
      .sort({ createdAt: -1 });
    return res.json({
      applications: applications.map((application) => ({
        ...serializeApplication(application, { includeReviewer: true }),
        applicant: application.applicant ? {
          id: String(application.applicant._id),
          fullName: application.applicant.fullName,
          email: application.applicant.email,
          role: application.applicant.role,
        } : null,
      })),
    });
  } catch (error) {
    return next(error);
  }
};

// Admin decision. Only an admin may approve/reject; the current status is
// validated before the transition, and the notification is emitted only after
// the database write succeeds.
export const decideStaffApplication = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.applicationId)) {
      return res.status(404).json({ message: 'Application not found' });
    }
    const allowed = new Set(['decision', 'reason']);
    if (!req.body || Object.keys(req.body).some((key) => !allowed.has(key))) {
      return res.status(400).json({ message: 'Unsupported decision field' });
    }
    const { decision, reason } = req.body;
    if (!['approved', 'rejected'].includes(decision)) {
      return res.status(400).json({ message: 'Decision must be approved or rejected' });
    }
    if (reason !== undefined && (typeof reason !== 'string' || reason.length > 1000)) {
      return res.status(400).json({ message: 'Decision reason is invalid' });
    }

    // Atomic guarded transition: only a still-pending application is updated, so
    // duplicate/conflicting admin requests cannot both "win".
    const application = await StaffApplication.findOneAndUpdate(
      { _id: req.params.applicationId, status: 'pending' },
      {
        $set: {
          status: decision,
          reviewedBy: req.user._id,
          reviewedAt: new Date(),
          ...(reason ? { decisionReason: reason.trim() } : {}),
        },
      },
      { new: true }
    ).populate('tournament', 'name sport status');

    if (!application) {
      const existing = await StaffApplication.findById(req.params.applicationId).select('status');
      if (!existing) return res.status(404).json({ message: 'Application not found' });
      return res.status(409).json({ message: `Application has already been ${existing.status}` });
    }

    // Notifications and audit happen only after the successful persisted change.
    await notifyUser({
      recipient: application.applicant,
      type: decision === 'approved' ? 'staff-application-approved' : 'staff-application-rejected',
      message: `Your ${application.role} application for ${application.tournament?.name || 'the tournament'} was ${decision}.`,
      resourceModel: 'StaffApplication',
      resource: application._id,
      dedupeKey: `staff-application-${application._id}-${decision}`,
    });
    await recordAudit({
      actor: req.user._id,
      action: `staff-application.${decision}`,
      resourceType: 'StaffApplication',
      resource: application._id,
      metadata: { role: application.role, tournament: application.tournament?._id },
    });

    return res.json({ application: serializeApplication(application, { includeReviewer: true }) });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ message: error.message });
    return next(error);
  }
};
