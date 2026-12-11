import express from 'express';
import { protect, authorize } from '../middleware/authMiddleware.js';
import {
  createStaffApplication,
  getMyStaffApplications,
  getStaffApplication,
  withdrawStaffApplication,
} from '../controllers/staffApplicationController.js';

const router = express.Router();

// Coach and Scorer application endpoints. The applicant is always the
// authenticated user; there is no route that accepts a client-supplied applicant.
router.get('/applications/mine', protect, authorize('coach', 'scorer'), getMyStaffApplications);
router.post('/applications', protect, authorize('coach', 'scorer'), createStaffApplication);
router.get('/applications/:applicationId', protect, authorize('coach', 'scorer', 'admin'), getStaffApplication);
router.post('/applications/:applicationId/withdraw', protect, authorize('coach', 'scorer'), withdrawStaffApplication);

export default router;
