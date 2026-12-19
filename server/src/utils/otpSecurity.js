const crypto = require('crypto');
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');

const OTP_EXPIRY_MS = 10 * 60 * 1000; // 10 minutes
const MAX_OTP_ATTEMPTS = 5;
const OTP_LOCKOUT_MS = 15 * 60 * 1000; // 15 minutes
const OTP_COOLDOWN_MS = Number(process.env.OTP_RESEND_COOLDOWN_MS || 5000);

/**
 * Generate a cryptographically secure 6-digit numeric OTP.
 */
const generateSecureOtp = () => String(crypto.randomInt(100000, 1000000));

const hashOtp = (otp) =>
  crypto.createHash('sha256').update(String(otp).trim()).digest('hex');

const verifyOtpHash = (rawOtp, expectedHash) => {
  if (typeof rawOtp !== 'string' || !rawOtp.trim() || typeof expectedHash !== 'string' || !expectedHash) {
    return false;
  }
  const candidate = Buffer.from(hashOtp(rawOtp), 'utf8');
  const stored = Buffer.from(expectedHash, 'utf8');
  if (candidate.length !== stored.length) return false;
  return crypto.timingSafeEqual(candidate, stored);
};

/**
 * Only allow dev OTP preview outside production when SMTP is unconfigured.
 */
const shouldExposeDevOtp = (smtpConfigured) => {
  const env = String(process.env.NODE_ENV || 'development').toLowerCase().trim();
  return env !== 'production' && !smtpConfigured;
};

/**
 * Recursively strip any development OTP preview fields from payloads in production.
 */
const scrubProductionOtpFields = (payload, nodeEnv = process.env.NODE_ENV) => {
  if (String(nodeEnv || '').toLowerCase().trim() !== 'production' || !payload || typeof payload !== 'object') {
    return payload;
  }

  if (Array.isArray(payload)) {
    return payload.map((item) => scrubProductionOtpFields(item, nodeEnv));
  }

  const sanitized = {};
  for (const [key, val] of Object.entries(payload)) {
    if (key === 'devPreviewOtp' || key === 'devOtp' || key === 'otpPreview') {
      continue;
    }
    sanitized[key] = typeof val === 'object' && val !== null ? scrubProductionOtpFields(val, nodeEnv) : val;
  }
  return sanitized;
};

/**
 * Express middleware that strips development OTP preview fields whenever NODE_ENV === 'production'.
 */
const enforceProductionOtpRedaction = (req, res, next) => {
  const originalJson = res.json.bind(res);
  res.json = (body) => originalJson(scrubProductionOtpFields(body, process.env.NODE_ENV));
  next();
};

/**
 * Normalize an email or phone identifier cleanly so case, spacing, or +91 formatting cannot bypass rate limits.
 * Returns null when input is missing or non-string (e.g., object/array parameter injection).
 */
const normalizeIdentifier = (raw) => {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') return null;

  const trimmed = raw.trim();
  if (!trimmed) return '';

  if (trimmed.includes('@')) {
    return trimmed.toLowerCase().replace(/\s+/g, '');
  }

  const compact = trimmed.replace(/[\s()-]/g, '').toLowerCase();
  const digitsOnly = compact.replace(/\D/g, '');
  if (digitsOnly.length === 12 && digitsOnly.startsWith('91')) {
    return digitsOnly.slice(-10);
  }
  if (digitsOnly.length === 11 && digitsOnly.startsWith('0')) {
    return digitsOnly.slice(-10);
  }
  return compact;
};

/**
 * Reject non-string / object / array payloads on specified body keys (prevents NoSQL/parameter manipulation).
 */
const rejectNonStringBodyFields = (fields = []) => {
  return (req, res, next) => {
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return res.status(400).json({ success: false, message: 'Invalid JSON request payload.' });
    }
    for (const field of fields) {
      if (body[field] !== undefined && body[field] !== null && typeof body[field] !== 'string') {
        return res.status(400).json({ success: false, message: `Invalid format for '${field}'.` });
      }
    }
    next();
  };
};

const buildJsonLimitHandler = (message) => ({
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message }
});

// Send Email OTP (Authenticated user): cooldown + burst limit per user & per IP
const emailOtpSendIpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 25,
  ...buildJsonLimitHandler('Too many OTP requests from this network. Please try again later.')
});

const emailOtpSendCooldownLimiter = rateLimit({
  windowMs: OTP_COOLDOWN_MS,
  max: 1,
  skipFailedRequests: true,
  requestWasSuccessful: (req, res) => res.statusCode < 500,
  keyGenerator: (req) => `email_otp_cd:${req.tenantId || 'no_tenant'}:${req.user?._id || ipKeyGenerator(req.ip)}`,
  ...buildJsonLimitHandler('Please wait a few seconds before requesting another email verification code.')
});

const emailOtpSendUserLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 3,
  skipFailedRequests: true,
  requestWasSuccessful: (req, res) => res.statusCode < 500,
  keyGenerator: (req) => `email_otp_user:${req.tenantId || 'no_tenant'}:${req.user?._id || ipKeyGenerator(req.ip)}`,
  ...buildJsonLimitHandler('Maximum email OTP send limit reached. Please try again after 15 minutes.')
});

// Verify Email OTP (Authenticated user): per IP & per user
const emailOtpVerifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyGenerator: (req) => `email_otp_verify:${req.tenantId || 'no_tenant'}:${req.user?._id || ipKeyGenerator(req.ip)}`,
  ...buildJsonLimitHandler('Too many email OTP verification attempts. Please try again later.')
});

// Forgot Password OTP (Public tenant-scoped): per IP + normalized identifier cooldown + burst limit
const forgotOtpIpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 25,
  ...buildJsonLimitHandler('Too many password reset requests from this network. Please try again later.')
});

const forgotOtpCooldownLimiter = rateLimit({
  windowMs: OTP_COOLDOWN_MS,
  max: 1,
  skipFailedRequests: true,
  requestWasSuccessful: (req, res) => res.statusCode < 500,
  keyGenerator: (req) => {
    const idKey = normalizeIdentifier(req.body?.loginIdentifier || req.body?.email || '') || ipKeyGenerator(req.ip);
    return `forgot_cd:${req.tenantId || 'no_tenant'}:${idKey}`;
  },
  ...buildJsonLimitHandler('Please wait a few seconds before requesting another reset code.')
});

const forgotOtpAccountLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 3,
  skipFailedRequests: true,
  requestWasSuccessful: (req, res) => res.statusCode < 500,
  keyGenerator: (req) => {
    const idKey = normalizeIdentifier(req.body?.loginIdentifier || req.body?.email || '') || ipKeyGenerator(req.ip);
    return `forgot_acct:${req.tenantId || 'no_tenant'}:${idKey}`;
  },
  ...buildJsonLimitHandler('Too many password reset OTP requests for this account. Please try again later.')
});

// Reset Password Verification (Public tenant-scoped): per IP & per normalized identifier
const resetOtpIpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  ...buildJsonLimitHandler('Too many password reset verification attempts from this network. Please try again later.')
});

const resetOtpAccountLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyGenerator: (req) => {
    const idKey = normalizeIdentifier(req.body?.loginIdentifier || req.body?.email || '') || ipKeyGenerator(req.ip);
    return `reset_acct:${req.tenantId || 'no_tenant'}:${idKey}`;
  },
  ...buildJsonLimitHandler('Too many password reset verification attempts. Please try again later.')
});

// Agency Onboarding: per IP & per normalized agency email / subdomain
const onboardIpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 40,
  ...buildJsonLimitHandler('Too many agency onboarding attempts from this network. Please try again later.')
});

const onboardTargetLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 3,
  keyGenerator: (req) => {
    const emailKey = normalizeIdentifier(req.body?.adminEmail || '');
    const subKey = String(req.body?.subdomain || '').toLowerCase().trim().replace(/[^a-z0-9-]/g, '');
    return `onboard:${emailKey || subKey || ipKeyGenerator(req.ip)}`;
  },
  ...buildJsonLimitHandler('Too many onboarding attempts for this agency identifier. Please try again later.')
});

module.exports = {
  OTP_EXPIRY_MS,
  MAX_OTP_ATTEMPTS,
  OTP_LOCKOUT_MS,
  OTP_COOLDOWN_MS,
  generateSecureOtp,
  hashOtp,
  verifyOtpHash,
  shouldExposeDevOtp,
  scrubProductionOtpFields,
  enforceProductionOtpRedaction,
  normalizeIdentifier,
  rejectNonStringBodyFields,
  emailOtpSendIpLimiter,
  emailOtpSendCooldownLimiter,
  emailOtpSendUserLimiter,
  emailOtpVerifyLimiter,
  forgotOtpIpLimiter,
  forgotOtpCooldownLimiter,
  forgotOtpAccountLimiter,
  resetOtpIpLimiter,
  resetOtpAccountLimiter,
  onboardIpLimiter,
  onboardTargetLimiter
};
