import express from 'express';
import { protect } from '../middleware/authMiddleware.js';
import {
  getMyNotifications,
  getUnreadNotificationCount,
  markAllNotificationsRead,
  markNotificationRead,
} from '../controllers/notificationController.js';

const router = express.Router();

// Every notification endpoint is scoped to the authenticated recipient.
router.use(protect);

router.get('/', getMyNotifications);
router.get('/unread-count', getUnreadNotificationCount);
router.post('/read-all', markAllNotificationsRead);
router.post('/:notificationId/read', markNotificationRead);

export default router;
