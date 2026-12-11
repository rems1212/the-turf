import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { createBooking, getBookings, updateBookingStatus } from '../controllers/bookingController.js';
import { authorize, optionalProtect, protect } from '../middleware/authMiddleware.js';

const router = express.Router();
const bookingRequestLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { message: 'Too many booking attempts. Please try again later.' },
});

router.get('/', protect, authorize('player', 'turf-owner', 'admin'), getBookings);
router.post('/', bookingRequestLimiter, optionalProtect, createBooking);
router.patch('/:bookingId/status', protect, authorize('player', 'turf-owner', 'admin'), updateBookingStatus);

export default router;
