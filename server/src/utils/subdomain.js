const MIN_SUBDOMAIN_LENGTH = 3;
const MAX_SUBDOMAIN_LENGTH = 40;

/**
 * Centralized blocklist of platform/infrastructure subdomains reserved against agency tenant registration.
 */
const RESERVED_SUBDOMAINS = new Set([
  'www',
  'api',
  'admin',
  'super-admin',
  'superadmin',
  'app',
  'mail',
  'email',
  'smtp',
  'webmail',
  'support',
  'help',
  'status',
  'docs',
  'blog',
  'static',
  'assets',
  'cdn',
  'media',
  'uploads',
  'files',
  'dashboard',
  'portal',
  'auth',
  'login',
  'register',
  'billing',
  'webhooks',
  'webhook',
  'root',
  'localhost',
  'ns1',
  'ns2',
  'ftp',
  'cpanel',
  'test',
  'dev',
  'staging',
  'prod',
  'production',
  'internal',
  'system'
]);

/**
 * Strictly normalizes and validates an agency subdomain without silently stripping invalid characters.
 */
const validateAgencySubdomain = (rawSubdomain) => {
  if (typeof rawSubdomain !== 'string') {
    return {
      ok: false,
      code: 'INVALID_SUBDOMAIN_TYPE',
      message: 'Subdomain must be a valid string.'
    };
  }

  const normalized = rawSubdomain.trim().toLowerCase();
  if (!normalized) {
    return {
      ok: false,
      code: 'SUBDOMAIN_REQUIRED',
      message: 'Subdomain is required.'
    };
  }

  if (normalized.length < MIN_SUBDOMAIN_LENGTH || normalized.length > MAX_SUBDOMAIN_LENGTH) {
    return {
      ok: false,
      code: 'INVALID_SUBDOMAIN_LENGTH',
      message: `Subdomain must be between ${MIN_SUBDOMAIN_LENGTH} and ${MAX_SUBDOMAIN_LENGTH} characters.`
    };
  }

  if (!/^[a-z0-9-]+$/.test(normalized)) {
    return {
      ok: false,
      code: 'INVALID_SUBDOMAIN_FORMAT',
      message: 'Subdomain may only contain letters, numbers, and hyphens (no spaces or special characters).'
    };
  }

  if (normalized.startsWith('-') || normalized.endsWith('-') || normalized.includes('--')) {
    return {
      ok: false,
      code: 'INVALID_SUBDOMAIN_FORMAT',
      message: 'Subdomain cannot begin or end with a hyphen or contain consecutive hyphens.'
    };
  }

  if (RESERVED_SUBDOMAINS.has(normalized)) {
    return {
      ok: false,
      code: 'RESERVED_SUBDOMAIN',
      message: `The subdomain '${normalized}' is reserved and cannot be registered.`
    };
  }

  return {
    ok: true,
    subdomain: normalized
  };
};

module.exports = {
  MIN_SUBDOMAIN_LENGTH,
  MAX_SUBDOMAIN_LENGTH,
  RESERVED_SUBDOMAINS,
  validateAgencySubdomain
};
