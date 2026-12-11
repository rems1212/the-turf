import express from 'express';
import { getSports } from '../controllers/sportConfigurationController.js';

const router = express.Router();

router.get('/', getSports);

export default router;
