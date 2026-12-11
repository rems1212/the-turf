import express from 'express';
import {
  cancelMatch,
  createMatch,
  getMatchAdminOptions,
  getMatches,
  getMyMatches,
  updateMatch,
} from '../controllers/matchController.js';
import { authorize, protect } from '../middleware/authMiddleware.js';

const router = express.Router();

router.get('/', getMatches);
router.get('/mine', protect, authorize('player'), getMyMatches);
router.get('/admin-options', protect, authorize('admin'), getMatchAdminOptions);
router.post('/', protect, authorize('admin'), createMatch);
router.patch('/:matchId', protect, authorize('admin'), updateMatch);
router.delete('/:matchId', protect, authorize('admin'), cancelMatch);

export default router;
