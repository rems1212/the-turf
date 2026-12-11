import express from 'express';
import {
  addBlockedSlot,
  createTurf,
  deactivateTurf,
  getManagedTurf,
  getManagedTurfs,
  getTurf,
  getTurfs,
  removeBlockedSlot,
  updateTurf,
  updateTurfAvailability,
} from '../controllers/turfController.js';
import { protect, authorize } from '../middleware/authMiddleware.js';

const router = express.Router();

router.get('/', getTurfs);
router.get('/manage', protect, authorize('turf-owner', 'admin'), getManagedTurfs);
router.get('/manage/:turfId', protect, authorize('turf-owner', 'admin'), getManagedTurf);
router.put('/manage/:turfId/availability', protect, authorize('turf-owner', 'admin'), updateTurfAvailability);
router.post('/manage/:turfId/blocked-slots', protect, authorize('turf-owner', 'admin'), addBlockedSlot);
router.delete('/manage/:turfId/blocked-slots/:slotId', protect, authorize('turf-owner', 'admin'), removeBlockedSlot);
router.get('/:turfId', getTurf);
router.post('/', protect, authorize('turf-owner', 'admin'), createTurf);
router.patch('/:turfId', protect, authorize('turf-owner', 'admin'), updateTurf);
router.patch('/:turfId/status', protect, authorize('turf-owner', 'admin'), deactivateTurf);

export default router;
