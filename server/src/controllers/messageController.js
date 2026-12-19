const Interest = require('../models/Interest');
const Message = require('../models/Message');
const User = require('../models/User');
const { disconnectUserSockets } = require('../utils/socketSession');
const {
  isValidObjectId,
  parseStringParam,
  isPlainObject,
  handleControllerError
} = require('../utils/inputValidation');

const buildConversationId = (userA, userB) => [String(userA), String(userB)].sort().join('_');

const hasAcceptedConnection = async (tenantId, userA, userB) => {
  const accepted = await Interest.findOne({
    tenantId,
    status: 'accepted',
    $or: [
      { senderId: userA, receiverId: userB },
      { senderId: userB, receiverId: userA }
    ]
  }).select('_id');
  return Boolean(accepted);
};

/**
 * List all mutual connections with latest message & unread count
 * GET /api/messages/conversations
 */
const getConversations = async (req, res) => {
  try {
    const userId = req.user._id;
    const tenantId = req.tenantId;

    const acceptedInterests = await Interest.find({
      tenantId,
      status: 'accepted',
      $or: [{ senderId: userId }, { receiverId: userId }]
    })
      .populate('senderId', 'personal professional location photos verification status blockedProfiles')
      .populate('receiverId', 'personal professional location photos verification status blockedProfiles')
      .sort({ updatedAt: -1 });

    const myBlockedSet = new Set((req.user.blockedProfiles || []).map(String));

    const conversationEntries = acceptedInterests
      .map((item) => {
        const isSender = item.senderId?._id?.toString() === userId.toString();
        const partnerDoc = isSender ? item.receiverId : item.senderId;
        if (!partnerDoc || partnerDoc.status !== 'active') return null;

        const partnerIdStr = String(partnerDoc._id);
        const partnerBlockedMe = (partnerDoc.blockedProfiles || []).some((id) => String(id) === String(userId));
        if (myBlockedSet.has(partnerIdStr) || partnerBlockedMe) return null;

        const partner = partnerDoc.toObject ? partnerDoc.toObject() : { ...partnerDoc };
        delete partner.blockedProfiles;
        delete partner.status;

        return {
          interestId: item._id,
          connectedAt: item.updatedAt,
          conversationId: buildConversationId(userId, partner._id),
          partner
        };
      })
      .filter(Boolean);

    const conversationIds = conversationEntries.map((c) => c.conversationId);

    // Fetch latest message and unread count per conversation in two bulk queries
    const [latestMessages, unreadCounts] = conversationIds.length
      ? await Promise.all([
          Message.aggregate([
            { $match: { tenantId, conversationId: { $in: conversationIds } } },
            { $sort: { createdAt: -1 } },
            { $group: { _id: '$conversationId', doc: { $first: '$$ROOT' } } }
          ]),
          Message.aggregate([
            {
              $match: {
                tenantId,
                conversationId: { $in: conversationIds },
                receiverId: userId,
                isRead: false
              }
            },
            { $group: { _id: '$conversationId', count: { $sum: 1 } } }
          ])
        ])
      : [[], []];

    const latestMap = new Map(latestMessages.map((m) => [m._id, m.doc]));
    const unreadMap = new Map(unreadCounts.map((u) => [u._id, u.count]));

    const conversations = conversationEntries
      .map((entry) => {
        const lastMessage = latestMap.get(entry.conversationId) || null;
        return {
          conversationId: entry.conversationId,
          partner: entry.partner,
          lastMessage,
          unreadCount: unreadMap.get(entry.conversationId) || 0,
          sortTime: lastMessage?.createdAt || entry.connectedAt
        };
      })
      .sort((a, b) => new Date(b.sortTime) - new Date(a.sortTime));

    res.json({
      success: true,
      conversations
    });
  } catch (error) {
    return handleControllerError(res, error, 'GetConversations');
  }
};

/**
 * Get chronological message history with a mutually connected partner
 * GET /api/messages/:partnerId
 */
const getMessagesWithPartner = async (req, res) => {
  try {
    const userId = req.user._id;
    const { partnerId } = req.params;
    const tenantId = req.tenantId;

    if (!isValidObjectId(partnerId)) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_IDENTIFIER',
        message: 'Invalid partner profile ID.'
      });
    }

    const allowed = await hasAcceptedConnection(tenantId, userId, partnerId);
    if (!allowed) {
      return res.status(403).json({
        success: false,
        message: 'You can only chat with mutually accepted matches.'
      });
    }

    const conversationId = buildConversationId(userId, partnerId);

    // Mark incoming messages as read
    await Message.updateMany(
      { tenantId, conversationId, senderId: partnerId, receiverId: userId, isRead: false },
      { $set: { isRead: true, readAt: new Date() } }
    );

    const messages = await Message.find({ tenantId, conversationId })
      .sort({ createdAt: 1 })
      .limit(200);

    res.json({
      success: true,
      conversationId,
      messages
    });
  } catch (error) {
    return handleControllerError(res, error, 'GetMessagesWithPartner');
  }
};

/**
 * Send message via REST (also broadcasts over Socket.io if online)
 * POST /api/messages/:partnerId
 */
const sendMessageRest = async (req, res) => {
  try {
    const userId = req.user._id;
    const { partnerId } = req.params;
    const tenantId = req.tenantId;

    if (!isValidObjectId(partnerId)) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_IDENTIFIER',
        message: 'Invalid partner profile ID.'
      });
    }
    if (!isPlainObject(req.body)) {
      return res.status(400).json({
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Invalid request body.'
      });
    }

    const { content, messageType } = req.body;
    const contentCheck = parseStringParam(content, { field: 'Message content', required: true, maxLength: 2000 });
    if (!contentCheck.ok) {
      return res.status(400).json({
        success: false,
        code: 'VALIDATION_ERROR',
        message: contentCheck.message
      });
    }
    if (messageType !== undefined && (typeof messageType !== 'string' || !['text', 'image', 'contact_card'].includes(messageType))) {
      return res.status(400).json({
        success: false,
        code: 'VALIDATION_ERROR',
        message: "messageType must be 'text', 'image', or 'contact_card'."
      });
    }

    const partner = await User.findOne({ _id: partnerId, tenantId }).select('status blockedProfiles');
    if (!partner || partner.status !== 'active') {
      await disconnectUserSockets(req.app.get('io'), tenantId, partnerId, 'Your account is suspended or inactive.');
      return res.status(403).json({
        success: false,
        message: 'Recipient account is suspended or inactive.'
      });
    }

    const viewerBlocked = (req.user.blockedProfiles || []).some((id) => String(id) === String(partnerId));
    const partnerBlocked = (partner.blockedProfiles || []).some((id) => String(id) === String(userId));
    if (viewerBlocked || partnerBlocked) {
      return res.status(403).json({
        success: false,
        message: 'Unable to send message to this profile.'
      });
    }

    const allowed = await hasAcceptedConnection(tenantId, userId, partnerId);
    if (!allowed) {
      return res.status(403).json({
        success: false,
        message: 'You can only chat with mutually accepted matches.'
      });
    }

    const conversationId = buildConversationId(userId, partnerId);
    const savedMsg = await Message.create({
      tenantId,
      conversationId,
      senderId: userId,
      receiverId: partnerId,
      content: contentCheck.value,
      messageType: messageType || 'text'
    });

    const io = req.app.get('io');
    if (io) {
      io.to(`tenant_${tenantId}_user_${partnerId}`).emit('new_message', savedMsg);
      io.to(`tenant_${tenantId}_user_${userId}`).emit('message_sent', savedMsg);
    }

    res.status(201).json({
      success: true,
      message: savedMsg
    });
  } catch (error) {
    return handleControllerError(res, error, 'SendMessageRest');
  }
};

module.exports = {
  buildConversationId,
  hasAcceptedConnection,
  getConversations,
  getMessagesWithPartner,
  sendMessageRest
};
