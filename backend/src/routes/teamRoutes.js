import express from 'express';
import { archiveTeam, createTeam, getTeams, updateTeam } from '../controllers/teamController.js';
import { authorize, protect } from '../middleware/authMiddleware.js';

const router = express.Router();

router.use(protect);
router.get('/', getTeams);
router.post('/', authorize('player', 'turf-owner', 'admin'), createTeam);
router.patch('/:teamId', authorize('player', 'turf-owner', 'admin'), updateTeam);
router.delete('/:teamId', authorize('player', 'turf-owner', 'admin'), archiveTeam);

export default router;
