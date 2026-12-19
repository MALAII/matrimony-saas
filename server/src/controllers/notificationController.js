const Notification = require('../models/Notification');
const User = require('../models/User');
const { disconnectUserSockets } = require('../utils/socketSession');
const { isValidObjectId, isPlainObject, handleControllerError } = require('../utils/inputValidation');

/**
 * Persist notification and push in real time via Socket.io ONLY for active users
 */
const createAndEmitNotification = async (app, { tenantId, userId, type, title, message, link = '' }) => {
  try {
    const io = app?.get ? app.get('io') : null;
    const recipient = await User.findOne({ _id: userId, tenantId }).select('status');
    if (!recipient || recipient.status !== 'active') {
      if (io) {
        await disconnectUserSockets(io, tenantId, userId, 'Your account is suspended or inactive.');
      }
      return null;
    }

    const doc = await Notification.create({
      tenantId,
      userId,
      type,
      title,
      message,
      link
    });

    if (io) {
      io.to(`tenant_${tenantId}_user_${userId}`).emit('notification', doc);
    }
    return doc;
  } catch (err) {
    console.error('[Notification Create Error]:', err);
    return null;
  }
};

/**
 * Get current member's notifications
 * GET /api/notifications
 */
const getMyNotifications = async (req, res) => {
  try {
    const filter = { tenantId: req.tenantId, userId: req.user._id };
    const [notifications, unreadCount] = await Promise.all([
      Notification.find(filter).sort({ createdAt: -1 }).limit(25),
      Notification.countDocuments({ ...filter, isRead: false })
    ]);

    res.json({
      success: true,
      unreadCount,
      notifications
    });
  } catch (error) {
    return handleControllerError(res, error, 'GetNotifications');
  }
};

/**
 * Mark all or specific notification as read
 * PUT /api/notifications/read
 */
const markNotificationsRead = async (req, res) => {
  try {
    if (req.body !== undefined && req.body !== null && !isPlainObject(req.body)) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'Invalid request body.' });
    }
    const { notificationId } = req.body || {};
    const filter = { tenantId: req.tenantId, userId: req.user._id, isRead: false };
    if (notificationId !== undefined && notificationId !== null && notificationId !== '') {
      if (!isValidObjectId(String(notificationId))) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_IDENTIFIER',
          message: 'Invalid notificationId.'
        });
      }
      filter._id = notificationId;
    }

    await Notification.updateMany(filter, { $set: { isRead: true } });

    res.json({
      success: true,
      message: 'Notifications marked as read.'
    });
  } catch (error) {
    return handleControllerError(res, error, 'MarkNotificationsRead');
  }
};

module.exports = {
  createAndEmitNotification,
  getMyNotifications,
  markNotificationsRead
};
