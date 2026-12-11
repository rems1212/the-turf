import express from 'express';
import {
  createTournament,
  getMyInterests,
  getMyTournaments,
  getTournament,
  getTournaments,
  removeTournamentInterest,
  saveTournamentInterest,
  updateTournament,
} from '../controllers/tournamentController.js';
import { protect, authorize } from '../middleware/authMiddleware.js';

const router = express.Router();

router.get('/', getTournaments);

// Organizer-scoped routes must be declared before the generic /:tournamentId
// route so "mine" and "interests" are never parsed as an id.
router.get('/mine', protect, authorize('admin', 'turf-owner'), getMyTournaments);
router.get('/interests/mine', protect, authorize('player', 'turf-owner', 'coach', 'scorer'), getMyInterests);

router.post('/', protect, authorize('admin', 'turf-owner'), createTournament);
router.patch('/:tournamentId', protect, authorize('admin', 'turf-owner'), updateTournament);
router.delete('/:tournamentId/interest', protect, authorize('player', 'turf-owner', 'coach', 'scorer'), removeTournamentInterest);
router.post('/:tournamentId/interest', protect, authorize('player', 'turf-owner', 'coach', 'scorer'), saveTournamentInterest);
router.get('/:tournamentId', getTournament);

export default router;
