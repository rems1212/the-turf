import express from 'express';
import {
  createTurfPlayerRequest,
  getManagedTurfPlayerRequests,
  getMyTurfPlayerRequests,
  respondToTurfPlayerRequest,
} from '../controllers/turfPlayerRequestController.js';
import { authorize, protect } from '../middleware/authMiddleware.js';

const router = express.Router();

router.use(protect);
router.get('/mine', authorize('player'), getMyTurfPlayerRequests);
router.get('/managed', authorize('turf-owner'), getManagedTurfPlayerRequests);
router.post('/', authorize('player'), createTurfPlayerRequest);
router.patch('/:requestId/respond', authorize('turf-owner'), respondToTurfPlayerRequest);

export default router;
