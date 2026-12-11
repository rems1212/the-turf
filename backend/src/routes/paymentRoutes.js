import express from 'express';
import { protect, authorize } from '../middleware/authMiddleware.js';
import {
  getPayment,
  getPaymentProvider,
  initiatePaymentOrder,
  listAdminPayments,
  reconcilePayments,
  verifyPayment,
} from '../controllers/paymentController.js';

const router = express.Router();

// Public: exposes only whether the provider is configured and which environment.
// Never returns credentials.
router.get('/provider', getPaymentProvider);

router.post('/initiate', protect, authorize('player', 'turf-owner', 'admin'), initiatePaymentOrder);

// Reconciliation sweep is admin-only (it can inspect all uncertain payments).
// Declared BEFORE the /:paymentId routes so "reconcile" is not parsed as an id.
router.post('/reconcile/pending', protect, authorize('admin'), reconcilePayments);
router.get('/admin/all', protect, authorize('admin'), listAdminPayments);

router.get('/:paymentId', protect, authorize('player', 'turf-owner', 'admin'), getPayment);
router.post('/:paymentId/verify', protect, authorize('player', 'turf-owner', 'admin'), verifyPayment);

export default router;
