import mongoose from 'mongoose';
import Notification from '../models/Notification.js';

// Notifications are always scoped to the authenticated recipient. A user can
// only ever read or modify notifications addressed to their own id.
export const getMyNotifications = async (req, res, next) => {
  try {
    const query = req.query || {};
    const filters = { recipient: req.user._id };
    if (query.unread === 'true') filters.readAt = null;
    const limit = Math.min(Math.max(Number(query.limit) || 50, 1), 100);
    const page = Math.max(Number.parseInt(query.page, 10) || 1, 1);
    const total = await Notification.countDocuments(filters);
    const notifications = await Notification.find(filters)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit);
    const unreadCount = await Notification.countDocuments({ recipient: req.user._id, readAt: null });
    return res.json({
      notifications: notifications.map((notification) => ({
        id: String(notification._id),
        type: notification.type,
        message: notification.message,
        resourceModel: notification.resourceModel || null,
        resource: notification.resource ? String(notification.resource) : null,
        read: Boolean(notification.readAt),
        readAt: notification.readAt,
        createdAt: notification.createdAt,
      })),
      unreadCount,
      pagination: {
        page,
        pages: Math.ceil(total / limit),
        total,
        limit,
      },
    });
  } catch (error) {
    return next(error);
  }
};

export const getUnreadNotificationCount = async (req, res, next) => {
  try {
    const unreadCount = await Notification.countDocuments({ recipient: req.user._id, readAt: null });
    return res.json({ unreadCount });
  } catch (error) {
    return next(error);
  }
};

// Mark a single notification read. Scoped to the recipient so one user cannot
// affect another user's notifications.
export const markNotificationRead = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.notificationId)) {
      return res.status(404).json({ message: 'Notification not found' });
    }
    const notification = await Notification.findOneAndUpdate(
      { _id: req.params.notificationId, recipient: req.user._id },
      { $set: { readAt: new Date() } },
      { new: true }
    );
    if (!notification) return res.status(404).json({ message: 'Notification not found' });
    const unreadCount = await Notification.countDocuments({ recipient: req.user._id, readAt: null });
    return res.json({ id: String(notification._id), read: true, unreadCount });
  } catch (error) {
    return next(error);
  }
};

export const markAllNotificationsRead = async (req, res, next) => {
  try {
    const result = await Notification.updateMany(
      { recipient: req.user._id, readAt: null },
      { $set: { readAt: new Date() } }
    );
    return res.json({ updated: result.modifiedCount, unreadCount: 0 });
  } catch (error) {
    return next(error);
  }
};
