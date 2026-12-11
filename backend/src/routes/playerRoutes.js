import express from 'express';
import { getPlayer, getPlayers } from '../controllers/playerController.js';

const router = express.Router();

router.get('/', getPlayers);
router.get('/:playerId', getPlayer);

export default router;
