const express = require('express');
const rateLimit = require('express-rate-limit');
const router = express.Router();
const {
  register,
  login,
  getMe,
  changePassword
} = require('../controllers/authController');
const {
  sendEmailOtp,
  verifyEmailOtp,
  forgotPassword,
  resetPassword
} = require('../controllers/otpController');
const { tenantResolver, requireNonGracePeriod } = require('../middlewares/tenantResolver');
const { protect, ensureActiveUserForAuth } = require('../middlewares/auth');
const { recordUsageEvent } = require('../utils/usageLedger');
const {
  enforceProductionOtpRedaction,
  rejectNonStringBodyFields,
  emailOtpSendIpLimiter,
  emailOtpSendCooldownLimiter,
  emailOtpSendUserLimiter,
  emailOtpVerifyLimiter,
  forgotOtpIpLimiter,
  forgotOtpCooldownLimiter,
  forgotOtpAccountLimiter,
  resetOtpIpLimiter,
  resetOtpAccountLimiter
} = require('../utils/otpSecurity');

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many authentication attempts. Please try again later.' }
});

// Ensure production responses never contain development OTP previews
router.use(enforceProductionOtpRedaction);

// All auth routes run within the resolved active tenant context
router.use(tenantResolver);

const recordMemberRegistrationUsage = (req, res, next) => {
  const originalJson = res.json.bind(res);
  res.json = (body) => {
    if (res.statusCode < 400 && body?.success && body?.user?._id && req.tenantId) {
      recordUsageEvent({
        tenantId: req.tenantId,
        eventType: 'member_registered',
        quantity: 1,
        unit: 'count',
        referenceId: `user:${body.user._id}`,
        actorUserId: body.user._id,
        metadata: { role: body.user.role || 'member' }
      }).catch(() => {});
    }
    return originalJson(body);
  };
  next();
};

router.post('/register', authLimiter, requireNonGracePeriod, recordMemberRegistrationUsage, register);
router.post(
  '/login',
  authLimiter,
  rejectNonStringBodyFields(['loginIdentifier', 'password']),
  ensureActiveUserForAuth(),
  login
);
router.post(
  '/forgot-password',
  forgotOtpIpLimiter,
  rejectNonStringBodyFields(['loginIdentifier', 'email']),
  forgotOtpCooldownLimiter,
  forgotOtpAccountLimiter,
  ensureActiveUserForAuth({ antiEnumerationForgot: true }),
  forgotPassword
);
router.post(
  '/reset-password',
  resetOtpIpLimiter,
  rejectNonStringBodyFields(['loginIdentifier', 'email', 'otp', 'newPassword']),
  resetOtpAccountLimiter,
  ensureActiveUserForAuth(),
  resetPassword
);
router.post(
  '/send-email-otp',
  protect,
  emailOtpSendIpLimiter,
  emailOtpSendCooldownLimiter,
  emailOtpSendUserLimiter,
  sendEmailOtp
);
router.post(
  '/verify-email-otp',
  protect,
  rejectNonStringBodyFields(['otp']),
  emailOtpVerifyLimiter,
  verifyEmailOtp
);
router.get('/me', protect, getMe);
router.put('/password', protect, changePassword);

module.exports = router;
