const bcrypt = require('bcryptjs');
const User = require('../models/User');
const {
  MailerError,
  sendEmail,
  isSmtpConfigured,
  isValidEmailAddress
} = require('../utils/mailer');
const { buildOtpEmail } = require('../utils/emailTemplates');
const { handleControllerError } = require('../utils/inputValidation');
const {
  OTP_EXPIRY_MS,
  MAX_OTP_ATTEMPTS,
  OTP_LOCKOUT_MS,
  OTP_COOLDOWN_MS,
  generateSecureOtp,
  hashOtp,
  verifyOtpHash,
  shouldExposeDevOtp,
  normalizeIdentifier
} = require('../utils/otpSecurity');

const formatAuthUser = (user) => ({
  id: user._id,
  _id: user._id,
  email: user.email,
  phone: user.phone,
  role: user.role,
  personal: user.personal,
  religious: user.religious,
  professional: user.professional,
  location: user.location,
  membership: user.membership,
  verification: user.verification,
  photos: user.photos
});

const GENERIC_FORGOT_MESSAGE =
  'If a matching active account exists, a 6-digit password reset code has been sent to your registered email.';

/**
 * Send Email Verification OTP (Authenticated active member/admin)
 * POST /api/auth/send-email-otp
 */
const sendEmailOtp = async (req, res) => {
  try {
    if (req.user.verification?.isEmailVerified) {
      return res.status(400).json({ success: false, message: 'Your email address is already verified.' });
    }

    const user = await User.findById(req.user._id).select(
      '+security.emailOtpLockedUntil +security.emailOtpLastSentAt email personal verification'
    );
    if (!user) {
      return res.status(404).json({ success: false, message: 'Account not found.' });
    }

    if (!isValidEmailAddress(user.email)) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_EMAIL_ADDRESS',
        message: 'Your account does not have a valid registered email address.'
      });
    }

    const now = new Date();
    if (user.security?.emailOtpLockedUntil && user.security.emailOtpLockedUntil > now) {
      return res.status(429).json({
        success: false,
        message: 'Email verification is temporarily locked due to too many failed attempts. Please try again later.'
      });
    }

    const lastSentMs = user.security?.emailOtpLastSentAt
      ? new Date(user.security.emailOtpLastSentAt).getTime()
      : 0;
    if (OTP_COOLDOWN_MS > 0 && lastSentMs && now.getTime() - lastSentMs < OTP_COOLDOWN_MS) {
      return res.status(429).json({
        success: false,
        message: 'Please wait a few seconds before requesting another email verification code.'
      });
    }

    const prevLastSentAt = user.security?.emailOtpLastSentAt || null;
    const otp = generateSecureOtp();
    const otpHash = hashOtp(otp);
    const expiresAt = new Date(now.getTime() + OTP_EXPIRY_MS);

    const claimQuery = { _id: user._id, tenantId: req.tenantId };
    if (OTP_COOLDOWN_MS > 0) {
      claimQuery.$or = [
        { 'security.emailOtpLastSentAt': null },
        { 'security.emailOtpLastSentAt': { $exists: false } },
        { 'security.emailOtpLastSentAt': { $lte: new Date(now.getTime() - OTP_COOLDOWN_MS) } }
      ];
    }

    const claimed = await User.findOneAndUpdate(
      claimQuery,
      {
        $set: {
          'security.emailOtpHash': otpHash,
          'security.emailOtpExpires': expiresAt,
          'security.emailOtpAttempts': 0,
          'security.emailOtpLockedUntil': null,
          'security.emailOtpLastSentAt': now
        }
      },
      { new: true }
    );
    if (!claimed) {
      return res.status(429).json({
        success: false,
        message: 'Please wait a few seconds before requesting another email verification code.'
      });
    }

    const portalName = req.tenant?.name || 'Matrimony Portal';
    const emailTemplate = buildOtpEmail({
      portalName,
      primaryColor: req.tenant?.branding?.colors?.primary,
      firstName: user.personal?.firstName || 'Member',
      otp,
      purpose: 'email_verification',
      expiryMinutes: Math.round(OTP_EXPIRY_MS / 60000)
    });

    try {
      await sendEmail({
        to: user.email,
        brandName: portalName,
        subject: emailTemplate.subject,
        text: emailTemplate.text,
        html: emailTemplate.html,
        sensitiveTokens: [otp]
      });
    } catch (deliveryError) {
      await User.updateOne(
        { _id: user._id, tenantId: req.tenantId },
        {
          $set: { 'security.emailOtpLastSentAt': prevLastSentAt },
          $unset: { 'security.emailOtpHash': 1, 'security.emailOtpExpires': 1 }
        }
      ).catch(() => {});

      return res.status(deliveryError instanceof MailerError ? deliveryError.status : 503).json({
        success: false,
        code: deliveryError?.code || 'EMAIL_DELIVERY_FAILED',
        message: 'Unable to send verification email at this time. Please try again shortly.'
      });
    }

    const responseBody = {
      success: true,
      message: `Verification code sent to ${user.email}.`
    };
    if (shouldExposeDevOtp(isSmtpConfigured())) {
      responseBody.devPreviewOtp = otp;
    }

    return res.json(responseBody);
  } catch (error) {
    return handleControllerError(res, error, 'SendEmailOtp');
  }
};

/**
 * Verify Email OTP with attempt limits, single-use invalidation, and expiry check
 * POST /api/auth/verify-email-otp
 */
const verifyEmailOtp = async (req, res) => {
  try {
    const rawOtp = req.body?.otp;
    if (typeof rawOtp !== 'string' || !rawOtp.trim()) {
      return res.status(400).json({ success: false, message: 'Please enter the 6-digit verification code.' });
    }

    const user = await User.findById(req.user._id).select(
      '+security.emailOtpHash +security.emailOtpExpires +security.emailOtpAttempts +security.emailOtpLockedUntil'
    );
    if (!user) {
      return res.status(404).json({ success: false, message: 'Account not found.' });
    }

    const now = new Date();
    if (user.security?.emailOtpLockedUntil && user.security.emailOtpLockedUntil > now) {
      return res.status(429).json({
        success: false,
        message: 'Too many incorrect OTP attempts. Verification is temporarily locked.'
      });
    }

    const storedHash = user.security?.emailOtpHash;
    const storedExpiry = user.security?.emailOtpExpires;

    if (!storedHash || !storedExpiry || storedExpiry <= now) {
      if (storedHash || storedExpiry) {
        await User.updateOne(
          { _id: user._id },
          {
            $unset: {
              'security.emailOtpHash': 1,
              'security.emailOtpExpires': 1
            }
          }
        );
      }
      return res.status(400).json({
        success: false,
        message: 'Verification code is invalid or expired. Please request a new code.'
      });
    }

    if (!verifyOtpHash(rawOtp, storedHash)) {
      const nextAttempts = (user.security?.emailOtpAttempts || 0) + 1;
      if (nextAttempts >= MAX_OTP_ATTEMPTS) {
        await User.updateOne(
          { _id: user._id },
          {
            $set: {
              'security.emailOtpAttempts': nextAttempts,
              'security.emailOtpLockedUntil': new Date(now.getTime() + OTP_LOCKOUT_MS)
            },
            $unset: {
              'security.emailOtpHash': 1,
              'security.emailOtpExpires': 1
            }
          }
        );
        return res.status(429).json({
          success: false,
          message: 'Maximum incorrect OTP attempts reached. Verification temporarily locked.'
        });
      }

      await User.updateOne(
        { _id: user._id },
        { $set: { 'security.emailOtpAttempts': nextAttempts } }
      );
      return res.status(400).json({
        success: false,
        message: 'Invalid verification code. Please try again.'
      });
    }

    const updatedUser = await User.findByIdAndUpdate(
      user._id,
      {
        $set: {
          'verification.isEmailVerified': true,
          'security.emailOtpAttempts': 0,
          'security.emailOtpLockedUntil': null
        },
        $unset: {
          'security.emailOtpHash': 1,
          'security.emailOtpExpires': 1
        }
      },
      { new: true }
    ).select('-passwordHash -security');

    return res.json({
      success: true,
      message: 'Email verified successfully!',
      user: formatAuthUser(updatedUser)
    });
  } catch (error) {
    return handleControllerError(res, error, 'VerifyEmailOtp');
  }
};

/**
 * Forgot Password — Sends CSPRNG reset OTP without revealing account existence
 * POST /api/auth/forgot-password
 */
const forgotPassword = async (req, res) => {
  try {
    const rawIdentifier = String(req.body?.loginIdentifier || req.body?.email || '').trim();
    if (!rawIdentifier) {
      return res.status(400).json({ success: false, message: 'Please provide your registered email or phone number.' });
    }

    const normalized = normalizeIdentifier(rawIdentifier);
    const queryOr = [{ email: rawIdentifier.toLowerCase() }, { phone: rawIdentifier }];
    if (normalized && normalized !== rawIdentifier.toLowerCase()) {
      queryOr.push({ email: normalized }, { phone: normalized });
    }

    const user = await User.findOne({
      tenantId: req.tenantId,
      $or: queryOr
    }).select('+security.resetPasswordLockedUntil +security.resetPasswordLastSentAt status email personal');

    const now = new Date();
    if (
      !user ||
      user.status !== 'active' ||
      !isValidEmailAddress(user.email) ||
      (user.security?.resetPasswordLockedUntil && user.security.resetPasswordLockedUntil > now)
    ) {
      return res.json({ success: true, message: GENERIC_FORGOT_MESSAGE });
    }

    const lastSentMs = user.security?.resetPasswordLastSentAt
      ? new Date(user.security.resetPasswordLastSentAt).getTime()
      : 0;
    if (OTP_COOLDOWN_MS > 0 && lastSentMs && now.getTime() - lastSentMs < OTP_COOLDOWN_MS) {
      return res.status(429).json({
        success: false,
        message: 'Please wait a few seconds before requesting another reset code.'
      });
    }

    const prevLastSentAt = user.security?.resetPasswordLastSentAt || null;
    const otp = generateSecureOtp();
    const otpHash = hashOtp(otp);
    const expiresAt = new Date(now.getTime() + OTP_EXPIRY_MS);

    const claimQuery = { _id: user._id, tenantId: req.tenantId, status: 'active' };
    if (OTP_COOLDOWN_MS > 0) {
      claimQuery.$or = [
        { 'security.resetPasswordLastSentAt': null },
        { 'security.resetPasswordLastSentAt': { $exists: false } },
        { 'security.resetPasswordLastSentAt': { $lte: new Date(now.getTime() - OTP_COOLDOWN_MS) } }
      ];
    }

    const claimed = await User.findOneAndUpdate(
      claimQuery,
      {
        $set: {
          'security.resetPasswordOtpHash': otpHash,
          'security.resetPasswordExpires': expiresAt,
          'security.resetPasswordAttempts': 0,
          'security.resetPasswordLockedUntil': null,
          'security.resetPasswordLastSentAt': now
        }
      },
      { new: true }
    );
    if (!claimed) {
      return res.status(429).json({
        success: false,
        message: 'Please wait a few seconds before requesting another reset code.'
      });
    }

    const portalName = req.tenant?.name || 'Matrimony Portal';
    const emailTemplate = buildOtpEmail({
      portalName,
      primaryColor: req.tenant?.branding?.colors?.primary,
      firstName: user.personal?.firstName || 'Member',
      otp,
      purpose: 'password_reset',
      expiryMinutes: Math.round(OTP_EXPIRY_MS / 60000)
    });

    try {
      await sendEmail({
        to: user.email,
        brandName: portalName,
        subject: emailTemplate.subject,
        text: emailTemplate.text,
        html: emailTemplate.html,
        sensitiveTokens: [otp]
      });
    } catch (deliveryError) {
      await User.updateOne(
        { _id: user._id, tenantId: req.tenantId },
        {
          $set: { 'security.resetPasswordLastSentAt': prevLastSentAt },
          $unset: { 'security.resetPasswordOtpHash': 1, 'security.resetPasswordExpires': 1 }
        }
      ).catch(() => {});

      return res.status(deliveryError instanceof MailerError ? deliveryError.status : 503).json({
        success: false,
        code: deliveryError?.code || 'EMAIL_DELIVERY_FAILED',
        message: 'Unable to send password reset email at this time. Please try again shortly.'
      });
    }

    const responseBody = {
      success: true,
      message: GENERIC_FORGOT_MESSAGE
    };
    if (shouldExposeDevOtp(isSmtpConfigured())) {
      responseBody.devPreviewOtp = otp;
    }

    return res.json(responseBody);
  } catch (error) {
    return handleControllerError(res, error, 'ForgotPassword');
  }
};

/**
 * Reset Password via OTP with attempt limit, lockout, single-use invalidation, and expiry enforcement
 * POST /api/auth/reset-password
 */
const resetPassword = async (req, res) => {
  try {
    const rawIdentifier = String(req.body?.loginIdentifier || req.body?.email || '').trim();
    const rawOtp = req.body?.otp;
    const newPassword = req.body?.newPassword;

    if (!rawIdentifier || typeof rawOtp !== 'string' || !rawOtp.trim() || typeof newPassword !== 'string') {
      return res.status(400).json({
        success: false,
        message: 'Email/phone, reset code, and new password are required.'
      });
    }

    if (newPassword.length < 6) {
      return res.status(400).json({
        success: false,
        message: 'New password must be at least 6 characters.'
      });
    }

    const normalized = normalizeIdentifier(rawIdentifier);
    const queryOr = [{ email: rawIdentifier.toLowerCase() }, { phone: rawIdentifier }];
    if (normalized && normalized !== rawIdentifier.toLowerCase()) {
      queryOr.push({ email: normalized }, { phone: normalized });
    }

    const user = await User.findOne({
      tenantId: req.tenantId,
      $or: queryOr
    }).select(
      '+security.resetPasswordOtpHash +security.resetPasswordExpires +security.resetPasswordAttempts +security.resetPasswordLockedUntil status'
    );

    if (!user) {
      return res.status(400).json({ success: false, message: 'Invalid or expired reset code.' });
    }

    if (user.status !== 'active') {
      return res.status(403).json({
        success: false,
        message: 'Your account is suspended or deactivated. Please contact support.'
      });
    }

    const now = new Date();
    if (user.security?.resetPasswordLockedUntil && user.security.resetPasswordLockedUntil > now) {
      return res.status(429).json({
        success: false,
        message: 'Too many incorrect reset code attempts. Please try again later.'
      });
    }

    const storedHash = user.security?.resetPasswordOtpHash;
    const storedExpiry = user.security?.resetPasswordExpires;

    if (!storedHash || !storedExpiry || storedExpiry <= now) {
      if (storedHash || storedExpiry) {
        await User.updateOne(
          { _id: user._id },
          {
            $unset: {
              'security.resetPasswordOtpHash': 1,
              'security.resetPasswordExpires': 1
            }
          }
        );
      }
      return res.status(400).json({ success: false, message: 'Invalid or expired reset code.' });
    }

    if (!verifyOtpHash(rawOtp, storedHash)) {
      const nextAttempts = (user.security?.resetPasswordAttempts || 0) + 1;
      if (nextAttempts >= MAX_OTP_ATTEMPTS) {
        await User.updateOne(
          { _id: user._id },
          {
            $set: {
              'security.resetPasswordAttempts': nextAttempts,
              'security.resetPasswordLockedUntil': new Date(now.getTime() + OTP_LOCKOUT_MS)
            },
            $unset: {
              'security.resetPasswordOtpHash': 1,
              'security.resetPasswordExpires': 1
            }
          }
        );
        return res.status(429).json({
          success: false,
          message: 'Maximum incorrect reset attempts reached. Password reset temporarily locked.'
        });
      }

      await User.updateOne(
        { _id: user._id },
        { $set: { 'security.resetPasswordAttempts': nextAttempts } }
      );
      return res.status(400).json({ success: false, message: 'Invalid or expired reset code.' });
    }

    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(newPassword, salt);

    await User.updateOne(
      { _id: user._id, tenantId: req.tenantId },
      {
        $set: {
          passwordHash,
          'security.resetPasswordAttempts': 0,
          'security.resetPasswordLockedUntil': null
        },
        $unset: {
          'security.resetPasswordOtpHash': 1,
          'security.resetPasswordExpires': 1
        }
      }
    );

    return res.json({
      success: true,
      message: 'Password reset successful. You can now sign in with your new password.'
    });
  } catch (error) {
    return handleControllerError(res, error, 'ResetPassword');
  }
};

module.exports = {
  sendEmailOtp,
  verifyEmailOtp,
  forgotPassword,
  resetPassword
};
