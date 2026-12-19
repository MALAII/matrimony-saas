const Interest = require('../models/Interest');
const User = require('../models/User');
const { createAndEmitNotification } = require('./notificationController');
const { sendEmail } = require('../utils/mailer');
const { buildInterestNotificationEmail } = require('../utils/emailTemplates');
const { applyProfilePrivacy } = require('../utils/privacy');
const { recordUsageEvent } = require('../utils/usageLedger');
const {
  isValidObjectId,
  parseStringParam,
  isPlainObject,
  handleControllerError
} = require('../utils/inputValidation');

/**
 * Send Interest / Connect Request
 * POST /api/interests
 */
const sendInterest = async (req, res) => {
  try {
    if (req.user.status !== 'active') {
      return res.status(403).json({ success: false, message: 'Your account is not active.' });
    }

    if (!isPlainObject(req.body)) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'Invalid request body.' });
    }

    const { receiverId, message } = req.body;

    if (!receiverId) {
      return res.status(400).json({ success: false, message: 'Receiver profile ID is required.' });
    }

    if (!isValidObjectId(String(receiverId))) {
      return res.status(400).json({ success: false, code: 'INVALID_IDENTIFIER', message: 'Invalid receiver profile ID.' });
    }

    const msgCheck = parseStringParam(message, { field: 'message', maxLength: 250 });
    if (!msgCheck.ok) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: msgCheck.message });
    }

    if (receiverId.toString() === req.user._id.toString()) {
      return res.status(400).json({ success: false, message: 'You cannot send interest to your own profile.' });
    }

    // Verify receiver exists on the same tenant
    const receiver = await User.findOne({ _id: receiverId, tenantId: req.tenantId, status: 'active' });
    if (!receiver) {
      return res.status(404).json({ success: false, message: 'Profile not found on this matrimony portal.' });
    }

    const viewerBlocked = (req.user.blockedProfiles || []).map(String).includes(String(receiverId));
    const receiverBlocked = (receiver.blockedProfiles || []).map(String).includes(String(req.user._id));
    if (viewerBlocked || receiverBlocked) {
      return res.status(403).json({ success: false, message: 'Unable to send interest to this profile.' });
    }

    // Check if interest already exists in either direction
    const existingInterest = await Interest.findOne({
      tenantId: req.tenantId,
      $or: [
        { senderId: req.user._id, receiverId },
        { senderId: receiverId, receiverId: req.user._id }
      ]
    });

    if (existingInterest) {
      if (existingInterest.senderId.toString() !== req.user._id.toString()) {
        return res.status(400).json({
          success: false,
          message: `This member has already sent you an interest (${existingInterest.status}). Respond to it in your Dashboard!`
        });
      }
      return res.status(400).json({ 
        success: false, 
        message: `You already sent an interest with status '${existingInterest.status}'.` 
      });
    }

    const interest = await Interest.create({
      tenantId: req.tenantId,
      senderId: req.user._id,
      receiverId,
      message: msgCheck.value || 'I am interested in your matrimony profile. Please connect!'
    });

    await recordUsageEvent({
      tenantId: req.tenantId,
      eventType: 'interest_sent',
      quantity: 1,
      unit: 'count',
      referenceId: `interest:${interest._id}`,
      actorUserId: req.user._id,
      metadata: { receiverId: String(receiverId) }
    });

    const senderName = `${req.user.personal?.firstName || 'A member'} ${req.user.personal?.lastName || ''}`.trim();
    await createAndEmitNotification(req.app, {
      tenantId: req.tenantId,
      userId: receiverId,
      type: 'interest_received',
      title: 'New Matrimony Interest',
      message: `${senderName} expressed interest in your profile.`,
      link: '/dashboard'
    });

    if (receiver.email) {
      const portalName = req.tenant?.name || 'Matrimony Portal';
      const interestTemplate = buildInterestNotificationEmail({
        portalName,
        primaryColor: req.tenant?.branding?.colors?.primary,
        recipientFirstName: receiver.personal?.firstName || 'Member',
        senderName
      });
      sendEmail({
        to: receiver.email,
        brandName: portalName,
        subject: interestTemplate.subject,
        text: interestTemplate.text,
        html: interestTemplate.html
      }).catch((err) => console.error('[Interest Email Error]:', err.code || err.message));
    }

    res.status(201).json({
      success: true,
      message: 'Interest sent successfully!',
      interest
    });
  } catch (error) {
    return handleControllerError(res, error, 'SendInterest');
  }
};

/**
 * Accept / Decline Interest
 * PUT /api/interests/:id/respond
 */
const respondInterest = async (req, res) => {
  try {
    if (req.user.status !== 'active') {
      return res.status(403).json({ success: false, message: 'Your account must be active to respond to interests.' });
    }

    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, code: 'INVALID_IDENTIFIER', message: 'Invalid interest ID.' });
    }
    if (!isPlainObject(req.body)) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'Invalid request body.' });
    }

    const { status } = req.body; // 'accepted' or 'declined'

    if (typeof status !== 'string' || !['accepted', 'declined'].includes(status)) {
      return res.status(400).json({ success: false, message: "Status must be 'accepted' or 'declined'." });
    }

    const interest = await Interest.findOne({
      _id: req.params.id,
      tenantId: req.tenantId,
      receiverId: req.user._id
    });

    if (!interest) {
      return res.status(404).json({ success: false, message: 'Interest request not found.' });
    }

    if (interest.status !== 'pending') {
      return res.status(400).json({ success: false, message: `Interest request has already been '${interest.status}'.` });
    }

    const sender = await User.findOne({
      _id: interest.senderId,
      tenantId: req.tenantId
    }).select('status blockedProfiles');

    if (!sender || sender.status !== 'active') {
      return res.status(404).json({ success: false, message: 'Sender profile is not active or no longer exists.' });
    }

    const viewerBlocked = (req.user.blockedProfiles || []).some((id) => String(id) === String(sender._id));
    const senderBlocked = (sender.blockedProfiles || []).some((id) => String(id) === String(req.user._id));
    if (viewerBlocked || senderBlocked) {
      return res.status(403).json({ success: false, message: 'Cannot respond to an interest from a blocked profile.' });
    }

    interest.status = status;
    await interest.save();

    const responderName = `${req.user.personal?.firstName || 'A member'} ${req.user.personal?.lastName || ''}`.trim();
    await createAndEmitNotification(req.app, {
      tenantId: req.tenantId,
      userId: interest.senderId,
      type: status === 'accepted' ? 'interest_accepted' : 'interest_declined',
      title: status === 'accepted' ? 'Interest Accepted!' : 'Interest Updated',
      message:
        status === 'accepted'
          ? `${responderName} accepted your interest! You can now chat live.`
          : `${responderName} declined your interest request.`,
      link: status === 'accepted' ? `/chat?partnerId=${req.user._id}` : '/dashboard'
    });

    res.json({
      success: true,
      message: `Interest ${status} successfully.`,
      interest
    });
  } catch (error) {
    return handleControllerError(res, error, 'RespondInterest');
  }
};

/**
 * Cancel / Withdraw a pending Sent Interest
 * PUT /api/interests/:id/cancel
 */
const cancelInterest = async (req, res) => {
  try {
    if (req.user.status !== 'active') {
      return res.status(403).json({ success: false, message: 'Your account must be active to cancel interests.' });
    }

    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, code: 'INVALID_IDENTIFIER', message: 'Invalid interest ID.' });
    }

    const interest = await Interest.findOne({
      _id: req.params.id,
      tenantId: req.tenantId,
      senderId: req.user._id
    });

    if (!interest) {
      return res.status(404).json({ success: false, message: 'Sent interest request not found.' });
    }

    if (interest.status !== 'pending') {
      return res.status(400).json({ success: false, message: `Cannot cancel an interest that is already '${interest.status}'.` });
    }

    await Interest.deleteOne({ _id: interest._id });

    res.json({
      success: true,
      message: 'Interest request withdrawn.'
    });
  } catch (error) {
    return handleControllerError(res, error, 'CancelInterest');
  }
};

/**
 * Get My Received, Sent, or Accepted Interests
 * GET /api/interests?type=received|sent|accepted
 */
const getMyInterests = async (req, res) => {
  try {
    if (req.user.status !== 'active') {
      return res.status(403).json({ success: false, message: 'Your account must be active to view interests.' });
    }

    const typeCheck = parseStringParam(req.query.type, { field: 'type', maxLength: 20 });
    const type = typeCheck.value || 'received';
    if (!typeCheck.ok || !['received', 'sent', 'accepted'].includes(type)) {
      return res.status(400).json({
        success: false,
        code: 'VALIDATION_ERROR',
        message: "type must be 'received', 'sent', or 'accepted'."
      });
    }
    const profileFields = 'tenantId personal religious professional location photos verification privacy blockedProfiles status email phone';

    const filter = { tenantId: req.tenantId };
    let query;

    if (type === 'accepted') {
      filter.status = 'accepted';
      filter.$or = [{ senderId: req.user._id }, { receiverId: req.user._id }];
      query = Interest.find(filter)
        .populate('senderId', profileFields)
        .populate('receiverId', profileFields);
    } else if (type === 'sent') {
      filter.senderId = req.user._id;
      query = Interest.find(filter).populate('receiverId', profileFields);
    } else {
      filter.receiverId = req.user._id;
      query = Interest.find(filter).populate('senderId', profileFields);
    }

    const rawInterests = await query.sort({ updatedAt: -1 });
    const viewerIdStr = String(req.user._id);
    const myBlockedSet = new Set((req.user.blockedProfiles || []).map((id) => String(id)));
    const unlockedSet = new Set((req.user.membership?.unlockedProfiles || []).map((id) => String(id)));

    const interests = rawInterests
      .map((item) => {
        const obj = item.toObject();
        let otherProfile = null;

        if (type === 'accepted') {
          const isSender = String(obj.senderId?._id || obj.senderId) === viewerIdStr;
          otherProfile = isSender ? obj.receiverId : obj.senderId;
          obj.direction = isSender ? 'sent' : 'received';
        } else if (type === 'sent') {
          otherProfile = obj.receiverId;
          obj.direction = 'sent';
        } else {
          otherProfile = obj.senderId;
          obj.direction = 'received';
        }

        if (!otherProfile || typeof otherProfile !== 'object') return null;
        if (otherProfile.status !== 'active') return null;
        if (String(otherProfile.tenantId) !== String(req.tenantId)) return null;

        const otherIdStr = String(otherProfile._id);
        const otherBlockedSet = new Set((otherProfile.blockedProfiles || []).map((id) => String(id)));
        if (myBlockedSet.has(otherIdStr) || otherBlockedSet.has(viewerIdStr)) {
          return null;
        }

        const isUnlocked = unlockedSet.has(otherIdStr);
        // Declined interests must not bypass privacy via prior contact unlocks
        const effectiveUnlocked = obj.status === 'declined' ? false : isUnlocked;

        const maskedProfile = applyProfilePrivacy(otherProfile, {
          viewer: req.user,
          connection: { status: obj.status },
          isUnlocked: effectiveUnlocked,
          maskContact: true
        });

        if (maskedProfile.isContactLocked) {
          delete maskedProfile.phone;
          delete maskedProfile.email;
        }

        delete maskedProfile.blockedProfiles;
        delete maskedProfile.status;
        delete maskedProfile.tenantId;

        // Normalize populated refs to IDs so unmasked raw contact/photo fields are never retained on the interest item
        obj.senderId = obj.senderId?._id || obj.senderId;
        obj.receiverId = obj.receiverId?._id || obj.receiverId;
        obj.profile = maskedProfile;

        return obj;
      })
      .filter(Boolean);

    res.json({
      success: true,
      type,
      total: interests.length,
      interests
    });
  } catch (error) {
    return handleControllerError(res, error, 'GetMyInterests');
  }
};

module.exports = {
  sendInterest,
  respondInterest,
  cancelInterest,
  getMyInterests
};
