import express from 'express';
import { protect, authorize } from '../middleware/authMiddleware.js';
import {
  deactivateUser,
  getAdminTournaments,
  getAuditLogs,
  getDashboardStats,
  getTournamentResponses,
  getUser,
  getUsers,
  reactivateUser,
  setUserRole,
  updateUser,
} from '../controllers/adminController.js';
import { permanentlyDeleteAdminRecord } from '../controllers/adminDataController.js';
import { getUserBankDetails } from '../controllers/adminBankDetailsController.js';
import {
  decideStaffApplication,
  listStaffApplications,
} from '../controllers/staffApplicationController.js';
import {
  createSportConfiguration,
  getAdminSports,
  updateSportConfiguration,
} from '../controllers/sportConfigurationController.js';

const router = express.Router();

// Every admin route is protected AND admin-authorized on the backend. Frontend
// route guards are never the sole protection.
router.use(protect);
router.use(authorize('admin'));

router.get('/summary', (req, res) => {
  res.json({
    message: 'Admin summary route',
    user: {
      id: req.user._id,
      email: req.user.email,
      role: req.user.role,
    },
  });
});

// Live dashboard statistics derived from MongoDB counts.
router.get('/stats', getDashboardStats);
router.get('/tournaments', getAdminTournaments);
router.get('/tournaments/:tournamentId/responses', getTournamentResponses);
router.get('/sports', getAdminSports);
router.post('/sports', createSportConfiguration);
router.patch('/sports/:sportKey', updateSportConfiguration);

// User and profile management.
router.get('/users', getUsers);
router.get('/users/:userId', getUser);
router.post('/bank-details', getUserBankDetails);
router.patch('/users/:userId', updateUser);
router.post('/users/:userId/deactivate', deactivateUser);
router.post('/users/:userId/reactivate', reactivateUser);
router.patch('/users/:userId/role', setUserRole);
router.delete('/records/:type/:id', permanentlyDeleteAdminRecord);

// Staff application review.
router.get('/staff-applications', listStaffApplications);
router.post('/staff-applications/:applicationId/decision', decideStaffApplication);

// Audit trail.
router.get('/audit-logs', getAuditLogs);

export default router;
