const { validateAgencySubdomain } = require('../utils/subdomain');

const MIN_PRODUCTION_JWT_SECRET_LENGTH = 32;
const DEV_JWT_FALLBACK = 'super_secret_jwt_key_for_matrimony_saas_2026';

const INSECURE_JWT_PLACEHOLDERS = new Set([
  'super_secret_jwt_key_for_matrimony_saas_2026',
  'replace_with_a_strong_random_secret',
  'your_jwt_secret',
  'your-secret-key',
  'changeme',
  'change_me',
  'change-me',
  'secret',
  'jwt_secret',
  'jwt-secret',
  'password',
  '123456',
  '12345678',
  'default',
  'default_secret',
  'test_secret',
  'dev_secret',
  'mysecretkey',
  'example_secret',
  'placeholder'
]);

const isProductionEnv = () =>
  String(process.env.NODE_ENV || 'development').trim().toLowerCase() === 'production';

/**
 * Validates JWT_SECRET strength cleanly without ever exposing the raw secret in errors/logs.
 */
function validateJwtSecret(rawSecretInput, { isProduction = isProductionEnv() } = {}) {
  const rawSecret = arguments.length === 0 ? process.env.JWT_SECRET : rawSecretInput;
  if (!isProduction) {
    if (typeof rawSecret === 'string' && rawSecret.trim().length > 0) {
      return { ok: true, secret: rawSecret.trim(), usingDevFallback: false };
    }
    return { ok: true, secret: DEV_JWT_FALLBACK, usingDevFallback: true };
  }

  if (typeof rawSecret !== 'string' || !rawSecret.trim()) {
    return {
      ok: false,
      code: 'JWT_SECRET_MISSING',
      message: 'JWT_SECRET environment variable must be set when NODE_ENV=production.'
    };
  }

  const trimmed = rawSecret.trim();
  const lower = trimmed.toLowerCase();

  if (INSECURE_JWT_PLACEHOLDERS.has(lower)) {
    return {
      ok: false,
      code: 'JWT_SECRET_INSECURE',
      message: 'JWT_SECRET cannot use a known placeholder or default development value in production.'
    };
  }

  if (trimmed.length < MIN_PRODUCTION_JWT_SECRET_LENGTH) {
    return {
      ok: false,
      code: 'JWT_SECRET_WEAK',
      message: `JWT_SECRET must be at least ${MIN_PRODUCTION_JWT_SECRET_LENGTH} characters long in production.`
    };
  }

  if (/^(.)\1+$/.test(trimmed) || new Set(trimmed).size < 8) {
    return {
      ok: false,
      code: 'JWT_SECRET_WEAK',
      message: 'JWT_SECRET must contain sufficient character diversity in production.'
    };
  }

  return { ok: true, secret: trimmed, usingDevFallback: false };
}

/**
 * Returns the validated active JWT signing/verification secret (throws in production if unsafe/missing).
 */
const getJwtSecret = () => {
  const result = validateJwtSecret(process.env.JWT_SECRET, { isProduction: isProductionEnv() });
  if (!result.ok) {
    const err = new Error(result.message);
    err.code = result.code;
    err.status = 500;
    throw err;
  }
  return result.secret;
};

/**
 * Parses configured allowed browser origins from CORS_ALLOWED_ORIGINS, CORS_ORIGINS, and CLIENT_URL.
 */
const parseAllowedOrigins = () => {
  const rawSources = [
    process.env.CORS_ALLOWED_ORIGINS,
    process.env.CORS_ORIGINS,
    process.env.CLIENT_URL
  ]
    .filter((v) => typeof v === 'string' && v.trim().length > 0)
    .join(',');

  const entries = rawSources
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const originSet = new Set();
  const invalidOrigins = [];
  let hasWildcard = false;

  for (const entry of entries) {
    if (entry === '*') {
      hasWildcard = true;
      continue;
    }
    try {
      const parsed = new URL(entry);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        invalidOrigins.push(entry);
        continue;
      }
      originSet.add(parsed.origin.toLowerCase());
    } catch {
      invalidOrigins.push(entry);
    }
  }

  return {
    origins: Array.from(originSet),
    hasWildcard,
    invalidOrigins
  };
};

const isLocalDevOrigin = (parsedUrl) => {
  if (!parsedUrl || parsedUrl.protocol !== 'http:') return false;
  const host = parsedUrl.hostname.toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1') {
    return true;
  }
  if (host.endsWith('.localhost')) {
    const label = host.slice(0, -'.localhost'.length);
    return /^[a-z0-9-]+$/.test(label);
  }
  return false;
};

const isConfiguredTenantSubdomainOrigin = (parsedUrl, isProduction) => {
  if (String(process.env.CORS_ALLOW_TENANT_SUBDOMAINS || '').trim().toLowerCase() !== 'true') {
    return false;
  }
  const rootDomain = String(process.env.ROOT_DOMAIN || '')
    .trim()
    .toLowerCase()
    .replace(/^www\./, '');
  if (!rootDomain || rootDomain === 'localhost') return false;
  if (isProduction && parsedUrl.protocol !== 'https:') return false;

  const host = parsedUrl.hostname.toLowerCase();
  if (host === rootDomain || host === `www.${rootDomain}`) return true;
  if (!host.endsWith(`.${rootDomain}`)) return false;

  const sub = host.slice(0, -(rootDomain.length + 1));
  return validateAgencySubdomain(sub).ok;
};

/**
 * Evaluates whether an incoming HTTP/WebSocket Origin header is permitted by the active CORS policy.
 */
const isOriginAllowed = (requestOrigin, { isProduction = isProductionEnv() } = {}) => {
  // Requests without an Origin header (curl, server-to-server, native health checks) do not use CORS
  if (!requestOrigin) {
    return { allowed: true, reason: 'no_origin_header' };
  }

  let parsed;
  try {
    parsed = new URL(String(requestOrigin).trim());
  } catch {
    return { allowed: false, code: 'CORS_ORIGIN_DENIED', reason: 'malformed_origin' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { allowed: false, code: 'CORS_ORIGIN_DENIED', reason: 'invalid_protocol' };
  }

  const normalizedOrigin = parsed.origin.toLowerCase();
  const { origins } = parseAllowedOrigins();

  if (origins.includes(normalizedOrigin)) {
    return { allowed: true, reason: 'explicit_allowlist' };
  }

  if (isConfiguredTenantSubdomainOrigin(parsed, isProduction)) {
    return { allowed: true, reason: 'tenant_subdomain' };
  }

  if (!isProduction && isLocalDevOrigin(parsed)) {
    return { allowed: true, reason: 'local_dev_origin' };
  }

  return { allowed: false, code: 'CORS_ORIGIN_DENIED', reason: 'origin_not_allowed' };
};

const createCorsOptions = () => ({
  origin: (origin, callback) => {
    const check = isOriginAllowed(origin);
    if (check.allowed) {
      return callback(null, true);
    }
    const err = new Error('Cross-origin request blocked by CORS policy.');
    err.status = 403;
    err.code = 'CORS_ORIGIN_DENIED';
    return callback(err);
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: [
    'Content-Type',
    'Authorization',
    'x-tenant-id',
    'x-tenant-subdomain',
    'x-razorpay-signature',
    'stripe-signature'
  ],
  optionsSuccessStatus: 204
});

const createSocketCorsOptions = () => ({
  origin: (origin, callback) => {
    const check = isOriginAllowed(origin);
    if (check.allowed) {
      return callback(null, true);
    }
    const err = new Error('Socket cross-origin connection blocked by CORS policy.');
    return callback(err, false);
  },
  methods: ['GET', 'POST'],
  credentials: true
});

/**
 * Validates critical startup configuration in production without logging sensitive secrets.
 */
const assertProductionSecurityConfig = () => {
  const prod = isProductionEnv();
  const jwtCheck = validateJwtSecret(process.env.JWT_SECRET, { isProduction: prod });
  if (!jwtCheck.ok) {
    const err = new Error(jwtCheck.message);
    err.code = jwtCheck.code;
    throw err;
  }

  const { origins, hasWildcard, invalidOrigins } = parseAllowedOrigins();
  if (prod) {
    if (hasWildcard) {
      const err = new Error(
        'Wildcard "*" CORS origin cannot be used in production when credentialed requests are enabled.'
      );
      err.code = 'CORS_WILDCARD_FORBIDDEN';
      throw err;
    }
    if (invalidOrigins.length > 0) {
      const err = new Error('Invalid origin URL found in CORS configuration.');
      err.code = 'CORS_CONFIG_INVALID';
      throw err;
    }
    if (origins.length === 0) {
      const err = new Error(
        'Production requires at least one explicit trusted origin via CORS_ALLOWED_ORIGINS or CLIENT_URL.'
      );
      err.code = 'CORS_ORIGIN_MISSING';
      throw err;
    }
  }

  return {
    mode: prod ? 'production' : 'development',
    usingDevJwtFallback: jwtCheck.usingDevFallback,
    explicitOriginsCount: origins.length
  };
};

module.exports = {
  MIN_PRODUCTION_JWT_SECRET_LENGTH,
  INSECURE_JWT_PLACEHOLDERS,
  isProductionEnv,
  validateJwtSecret,
  getJwtSecret,
  parseAllowedOrigins,
  isOriginAllowed,
  createCorsOptions,
  createSocketCorsOptions,
  assertProductionSecurityConfig
};
