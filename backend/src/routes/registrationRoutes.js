import express from 'express';
import {
  cancelRegistration,
  confirmRegistration,
  createRegistration,
  confirmRegistrationPartner,
  getAllRegistrations,
  getRegistrations,
  getTournamentAvailability,
  getTournamentRegistrations,
  rejectRegistrationByAdmin,
} from '../controllers/registrationController.js';
import { protect, authorize } from '../middleware/authMiddleware.js';

const router = express.Router();

router.get('/tournament/:tournamentId/availability', getTournamentAvailability);
router.get('/tournament/:tournamentId', protect, authorize('admin', 'turf-owner'), getTournamentRegistrations);
router.get('/admin/all', protect, authorize('admin'), getAllRegistrations);
router.post('/admin/:registrationId/reject', protect, authorize('admin'), rejectRegistrationByAdmin);
router.get('/', protect, getRegistrations);
router.post('/', protect, authorize('player', 'turf-owner'), createRegistration);
router.post('/:registrationId/confirm', protect, authorize('player', 'turf-owner'), confirmRegistration);
router.post('/:registrationId/partner-confirmation', protect, authorize('player'), confirmRegistrationPartner);
router.post('/:registrationId/cancel', protect, authorize('player', 'turf-owner', 'admin'), cancelRegistration);

export default router;
