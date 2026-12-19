const nodemailer = require('nodemailer');

let cachedTransporter = null;
let cachedConfigKey = null;
let testTransportOverride = null;

class MailerError extends Error {
  constructor(code, message, status = 503, retryable = false) {
    super(message);
    this.name = 'MailerError';
    this.code = code;
    this.status = status;
    this.retryable = retryable;
  }
}

const clampInt = (raw, fallback, min, max) => {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(num)));
};

const stripCrlf = (value) => String(value ?? '').replace(/[\r\n]+/g, ' ').trim();

const isValidEmailAddress = (email) => {
  if (typeof email !== 'string') return false;
  const trimmed = email.trim();
  return trimmed.length > 0 && trimmed.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(trimmed);
};

const maskEmailForLog = (email) => {
  const str = String(email || '').trim();
  const atIdx = str.indexOf('@');
  if (atIdx <= 1) return '***';
  const local = str.slice(0, atIdx);
  const domain = str.slice(atIdx + 1);
  return `${local[0]}***${local[local.length - 1]}@${domain}`;
};

const getSmtpConfig = () => {
  const nodeEnv = String(process.env.NODE_ENV || 'development').trim().toLowerCase();
  const isProduction = nodeEnv === 'production';
  const host = String(process.env.SMTP_HOST || '').trim();
  const user = String(process.env.SMTP_USER || '').trim();
  const pass = String(process.env.SMTP_PASS || '').trim();
  const rawPort = process.env.SMTP_PORT !== undefined && String(process.env.SMTP_PORT).trim() !== ''
    ? Number(process.env.SMTP_PORT)
    : 587;
  const portValid = Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535;
  const port = portValid ? rawPort : 587;
  const secure = String(process.env.SMTP_SECURE || '').trim().toLowerCase() === 'true' || port === 465;
  const defaultFrom = stripCrlf(process.env.SMTP_FROM || '');

  const anySmtpField = Boolean(host || user || pass);
  const hasAllSmtp = Boolean(host && user && pass && portValid);

  let configStatus = 'none';
  if (hasAllSmtp) {
    configStatus = 'smtp';
  } else if (anySmtpField || !portValid) {
    configStatus = 'partial';
  }

  return {
    nodeEnv,
    isProduction,
    host,
    port,
    portValid,
    secure,
    user,
    pass,
    defaultFrom,
    configStatus,
    connectionTimeout: clampInt(process.env.SMTP_CONNECTION_TIMEOUT_MS, 5000, 200, 60000),
    greetingTimeout: clampInt(process.env.SMTP_GREETING_TIMEOUT_MS, 5000, 200, 60000),
    socketTimeout: clampInt(process.env.SMTP_SOCKET_TIMEOUT_MS, 10000, 200, 60000),
    maxRetries: clampInt(process.env.SMTP_MAX_RETRIES, 2, 0, 5),
    retryDelayMs: clampInt(process.env.SMTP_RETRY_DELAY_MS, 250, 10, 10000)
  };
};

const isSmtpConfigured = () => getSmtpConfig().configStatus === 'smtp';

const redactEmailLogText = (text, config = null, extraSecrets = []) => {
  let out = String(text ?? '');
  if (config?.pass) {
    out = out.split(config.pass).join('[REDACTED_PASS]');
  }
  if (config?.user) {
    out = out.split(config.user).join('[REDACTED_USER]');
  }
  for (const secret of extraSecrets) {
    if (secret && String(secret).length >= 4) {
      out = out.split(String(secret)).join('[REDACTED]');
    }
  }
  out = out.replace(/(auth|password|pass|secret|token)=([^\s&]+)/gi, '$1=[REDACTED]');
  out = out.replace(/\/\/([^:\s]+):([^@\s]+)@/g, '//[REDACTED]:[REDACTED]@');
  out = out.replace(/(\bfor\s+)([^\s:]+):([^\s]+)/gi, '$1[REDACTED_USER]:[REDACTED_PASS]');
  return out;
};

const clearMailerCache = () => {
  cachedTransporter = null;
  cachedConfigKey = null;
};

const setMailerTransportForTest = (transportOrNull) => {
  testTransportOverride = transportOrNull || null;
  clearMailerCache();
};

const getTransporter = (cfg = getSmtpConfig()) => {
  if (testTransportOverride) {
    return { transporter: testTransportOverride, mode: 'mock_transport' };
  }

  if (cfg.configStatus === 'partial') {
    throw new MailerError(
      'EMAIL_MISCONFIGURED',
      !cfg.portValid
        ? 'Invalid SMTP_PORT configuration.'
        : 'Partial SMTP configuration detected. Provide SMTP_HOST, SMTP_USER, and SMTP_PASS together.',
      503,
      false
    );
  }

  if (cfg.isProduction && cfg.configStatus !== 'smtp') {
    throw new MailerError(
      'EMAIL_NOT_CONFIGURED',
      'Transactional SMTP configuration is required in production mode.',
      503,
      false
    );
  }

  if (cfg.configStatus === 'smtp') {
    const key = `${cfg.host}:${cfg.port}:${cfg.secure}:${cfg.user}:${cfg.connectionTimeout}:${cfg.greetingTimeout}:${cfg.socketTimeout}`;
    if (!cachedTransporter || cachedConfigKey !== key) {
      cachedTransporter = nodemailer.createTransport({
        host: cfg.host,
        port: cfg.port,
        secure: cfg.secure,
        auth: {
          user: cfg.user,
          pass: cfg.pass
        },
        connectionTimeout: cfg.connectionTimeout,
        greetingTimeout: cfg.greetingTimeout,
        socketTimeout: cfg.socketTimeout
      });
      cachedConfigKey = key;
    }
    return { transporter: cachedTransporter, mode: 'smtp' };
  }

  // Strictly limited to non-production dev/test environments when SMTP is intentionally omitted
  const sandboxKey = 'sandbox_json';
  if (!cachedTransporter || cachedConfigKey !== sandboxKey) {
    cachedTransporter = nodemailer.createTransport({ jsonTransport: true });
    cachedConfigKey = sandboxKey;
  }
  return { transporter: cachedTransporter, mode: 'sandbox_json' };
};

const isTransientMailError = (err) => {
  if (!err) return false;
  if (err instanceof MailerError) return Boolean(err.retryable);
  const code = String(err.code || '').toUpperCase();
  const transientCodes = new Set([
    'ETIMEDOUT',
    'ESOCKET',
    'ECONNRESET',
    'ECONNREFUSED',
    'EAI_AGAIN',
    'EHOSTUNREACH',
    'ENOTFOUND',
    'EPIPE',
    'EMAIL_TIMEOUT'
  ]);
  if (transientCodes.has(code)) return true;

  const responseCode = Number(err.responseCode);
  if (Number.isFinite(responseCode) && responseCode >= 400 && responseCode < 500) {
    return true;
  }

  const msg = String(err.message || '').toLowerCase();
  if (msg.includes('timeout') || msg.includes('timed out') || msg.includes('connection closed')) {
    return true;
  }
  return false;
};

/**
 * Verifies active SMTP transport connectivity cleanly without leaking credentials.
 */
const verifyEmailConnection = async () => {
  const cfg = getSmtpConfig();
  try {
    const { transporter, mode } = getTransporter(cfg);
    if (mode === 'sandbox_json') {
      return { ok: true, mode, verified: false };
    }
    if (typeof transporter.verify === 'function') {
      await transporter.verify();
    }
    return { ok: true, mode, verified: true };
  } catch (err) {
    const detail = redactEmailLogText(err?.message || err, cfg);
    console.error(`[Mailer Verify Error]: code=${err?.code || 'VERIFY_FAILED'} detail=${detail}`);
    return {
      ok: false,
      mode: cfg.configStatus,
      code: err?.code || 'EMAIL_VERIFY_FAILED',
      message: detail
    };
  }
};

/**
 * Send transactional email via configured SMTP (with transient retry handling) or non-production dev fallback.
 */
const sendEmail = async ({
  to,
  subject,
  text,
  html,
  brandName = 'MatrimonyCloud SaaS',
  retries = null,
  sensitiveTokens = []
}) => {
  if (!isValidEmailAddress(to)) {
    throw new MailerError('INVALID_RECIPIENT', 'A valid recipient email address is required.', 400, false);
  }
  const cleanTo = stripCrlf(to).toLowerCase();
  const cleanSubject = stripCrlf(subject);
  if (!cleanSubject) {
    throw new MailerError('INVALID_SUBJECT', 'Email subject is required.', 400, false);
  }

  const cleanBrand = stripCrlf(brandName).replace(/["<>]/g, '') || 'MatrimonyCloud SaaS';
  const cfg = getSmtpConfig();
  const { transporter, mode } = getTransporter(cfg);
  const from = cfg.defaultFrom || `"${cleanBrand}" <no-reply@matrimonysaas.com>`;
  const maxRetries = retries !== null && Number.isInteger(retries) && retries >= 0 ? Math.min(retries, 5) : cfg.maxRetries;

  let lastError = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const info = await transporter.sendMail({
        from,
        to: cleanTo,
        subject: cleanSubject,
        text: text || undefined,
        html: html || undefined
      });

      if (mode === 'sandbox_json') {
        console.log(`[Mailer Preview -> ${cleanTo}] Subject: ${cleanSubject}`);
      }

      return {
        mode,
        attempts: attempt + 1,
        messageId: info?.messageId || `msg_${Date.now()}`
      };
    } catch (err) {
      lastError = err;
      const transient = isTransientMailError(err);
      const detail = redactEmailLogText(err?.message || err, cfg, sensitiveTokens);

      if (transient && attempt < maxRetries) {
        const delayMs = cfg.retryDelayMs * (2 ** attempt);
        console.warn(
          `[Mailer Retry ${attempt + 1}/${maxRetries} -> ${maskEmailForLog(cleanTo)}] code=${err?.code || err?.responseCode || 'TRANSIENT'} detail=${detail}`
        );
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }

      console.error(
        `[Mailer Delivery Failed -> ${maskEmailForLog(cleanTo)}] mode=${mode} code=${err?.code || err?.responseCode || 'SEND_FAILED'} detail=${detail}`
      );
      if (err instanceof MailerError) throw err;
      throw new MailerError(
        transient ? 'EMAIL_DELIVERY_TRANSIENT_FAILURE' : 'EMAIL_DELIVERY_FAILED',
        'Failed to deliver transactional email.',
        503,
        transient
      );
    }
  }

  throw lastError;
};

module.exports = {
  MailerError,
  getSmtpConfig,
  isSmtpConfigured,
  isValidEmailAddress,
  redactEmailLogText,
  maskEmailForLog,
  clearMailerCache,
  setMailerTransportForTest,
  verifyEmailConnection,
  isTransientMailError,
  sendEmail
};
