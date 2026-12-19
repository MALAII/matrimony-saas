const mongoose = require('mongoose');
const Tenant = require('../models/Tenant');
const { resolveSubscriptionState } = require('../utils/usageLedger');

const BASE_ROOT_HOSTS = ['localhost', '127.0.0.1', 'matrimonysaas.com', 'www.matrimonysaas.com', 'api.matrimonysaas.com'];

const extractHostname = (raw) => {
  const val = String(raw || '').trim().toLowerCase();
  if (!val) return '';
  try {
    const parsed = val.includes('://') ? new URL(val).hostname : val.split('/')[0].split(':')[0];
    return parsed.toLowerCase().replace(/^www\./, '');
  } catch {
    return val.split('/')[0].split(':')[0].toLowerCase().replace(/^www\./, '');
  }
};

const isPlatformRootHost = (cleanHost) => {
  if (!cleanHost) return true;
  if (BASE_ROOT_HOSTS.includes(cleanHost)) return true;

  const rootDomain = extractHostname(process.env.ROOT_DOMAIN);
  if (rootDomain && (cleanHost === rootDomain || cleanHost === `api.${rootDomain}`)) {
    return true;
  }

  const configuredApiHosts = [
    extractHostname(process.env.RENDER_EXTERNAL_HOSTNAME),
    extractHostname(process.env.RENDER_EXTERNAL_URL),
    extractHostname(process.env.API_HOST),
    extractHostname(process.env.API_URL)
  ].filter(Boolean);

  if (configuredApiHosts.includes(cleanHost)) return true;

  // Treat shared PaaS API hosts (e.g. Render / Railway) as non-tenant hosts
  if (cleanHost.endsWith('.onrender.com') || cleanHost.endsWith('.railway.app')) {
    return true;
  }

  return false;
};

const assertTenantAvailable = (tenant, options = {}) => {
  const { allowExpired = false, allowGrace = true } = options;

  if (!tenant) {
    return {
      ok: false,
      status: 404,
      code: 'TENANT_NOT_FOUND',
      message: 'Tenant matrimony portal not found.'
    };
  }

  const subscriptionState = resolveSubscriptionState(tenant);

  if (!tenant.isActive || tenant.isDeleted || subscriptionState.effectiveStatus === 'canceled') {
    return {
      ok: false,
      status: 403,
      code: tenant.isDeleted
        ? 'TENANT_ARCHIVED'
        : !tenant.isActive
        ? 'TENANT_SUSPENDED'
        : 'SUBSCRIPTION_CANCELED',
      message: 'This matrimony portal is currently suspended or unavailable.',
      subscriptionState
    };
  }

  if (subscriptionState.isExpired && !allowExpired) {
    return {
      ok: false,
      status: 403,
      code: 'SUBSCRIPTION_EXPIRED',
      message: "This agency's SaaS subscription has expired. Please contact the agency administrator to renew the plan.",
      subscriptionState
    };
  }

  if (subscriptionState.inGracePeriod && !allowGrace) {
    return {
      ok: false,
      status: 403,
      code: 'GRACE_PERIOD_RESTRICTED',
      message: 'This portal is currently in its subscription renewal grace period. New registrations and upgrades are paused until renewal.',
      subscriptionState
    };
  }

  return { ok: true, subscriptionState };
};

/**
 * Multi-tenant resolver middleware
 * Resolves active, non-canceled, non-expired tenants (with optional billing-renewal bypass) and rejects conflicting tenant identifiers.
 * Supported hints:
 * 1. 'x-tenant-id' direct ObjectId header
 * 2. 'x-tenant-subdomain' header or ?tenant= query param (subdomain or customDomain)
 * 3. Non-root Hostname parsing (e.g. royal.localhost, royal.matrimonysaas.com, or custom domain)
 */
const createTenantResolver = ({ allowExpired = false, allowGrace = true } = {}) => async (req, res, next) => {
  try {
    const directTenantId = String(req.headers['x-tenant-id'] || '').trim();
    const explicitKey = String(req.headers['x-tenant-subdomain'] || req.query.tenant || '')
      .toLowerCase()
      .trim()
      .replace(/^www\./, '');
    const cleanHost = String(req.headers.host || '')
      .split(':')[0]
      .toLowerCase()
      .replace(/^www\./, '');

    if (directTenantId) {
      if (!/^[a-fA-F0-9]{24}$/.test(directTenantId) || !mongoose.Types.ObjectId.isValid(directTenantId)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid tenant identifier.'
        });
      }
    }

    const candidates = [];

    if (directTenantId) {
      const tenantById = await Tenant.findById(directTenantId);
      candidates.push({ source: 'x-tenant-id', tenant: tenantById });
    }

    if (explicitKey) {
      const tenantByKey = await Tenant.findOne({
        $or: [{ subdomain: explicitKey }, { customDomain: explicitKey }]
      });
      candidates.push({ source: 'subdomain', tenant: tenantByKey });
    }

    if (cleanHost && !isPlatformRootHost(cleanHost)) {
      let tenantByHost = null;
      if (cleanHost.endsWith('.localhost')) {
        const sub = cleanHost.slice(0, -'.localhost'.length);
        if (sub) {
          tenantByHost = await Tenant.findOne({ subdomain: sub });
        }
      } else {
        const parts = cleanHost.split('.');
        const orClauses = [{ customDomain: cleanHost }];
        if (parts.length > 2) {
          orClauses.push({ subdomain: parts[0] });
        }
        tenantByHost = await Tenant.findOne({ $or: orClauses });
      }
      candidates.push({ source: 'host', tenant: tenantByHost });
    }

    if (candidates.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Tenant matrimony portal not found. Please specify a valid subdomain, custom domain, or tenant header.'
      });
    }

    // Reject if multiple tenant hints were provided and do not all resolve to the exact same tenant
    if (candidates.length > 1) {
      const firstId = candidates[0].tenant ? String(candidates[0].tenant._id) : null;
      const allMatch = candidates.every((c) => c.tenant && String(c.tenant._id) === firstId);
      if (!allMatch) {
        return res.status(403).json({
          success: false,
          message: 'Conflicting tenant identifiers in request.'
        });
      }
    }

    const resolvedTenant = candidates[0].tenant;
    const check = assertTenantAvailable(resolvedTenant, { allowExpired, allowGrace });
    if (!check.ok) {
      return res.status(check.status).json({
        success: false,
        code: check.code,
        message: check.message
      });
    }

    req.tenant = resolvedTenant;
    req.tenantId = resolvedTenant._id;
    req.subscriptionState = check.subscriptionState;

    next();
  } catch (error) {
    console.error('[Tenant Resolver Error]:', error);
    res.status(500).json({ success: false, message: 'Internal tenant resolution error' });
  }
};

const tenantResolver = createTenantResolver();

const requireNonGracePeriod = (req, res, next) => {
  const check = assertTenantAvailable(req.tenant, { allowExpired: false, allowGrace: false });
  if (!check.ok) {
    return res.status(check.status).json({
      success: false,
      code: check.code,
      message: check.message
    });
  }
  req.subscriptionState = check.subscriptionState;
  next();
};

module.exports = tenantResolver;
module.exports.tenantResolver = tenantResolver;
module.exports.createTenantResolver = createTenantResolver;
module.exports.assertTenantAvailable = assertTenantAvailable;
module.exports.isPlatformRootHost = isPlatformRootHost;
module.exports.requireNonGracePeriod = requireNonGracePeriod;
