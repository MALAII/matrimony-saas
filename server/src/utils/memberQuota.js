const crypto = require('crypto');
const Tenant = require('../models/Tenant');
const User = require('../models/User');
const { resolveSubscriptionState } = require('./usageLedger');

const LEASE_TTL_MS = 30 * 1000;

/**
 * Canonical filter for valid registered members counted toward a tenant's member quota.
 * Excludes staff roles (tenant_admin, moderator) and any soft-deleted records.
 */
const COUNTABLE_MEMBER_FILTER = {
  role: 'member',
  isDeleted: { $ne: true },
  deletedAt: null
};

const normalizeMemberIdentity = ({ email, phone }) => ({
  email: String(email || '').toLowerCase().trim(),
  phone: String(phone || '').trim()
});

const getTenantMemberUsage = async (tenantId, tenantDoc = null) => {
  const tenant =
    tenantDoc ||
    (await Tenant.findById(tenantId).select('saasSubscription createdAt'));

  const subState = resolveSubscriptionState(tenant || {});
  const maxMembers = subState.maxMembers;
  const currentMembers = tenant
    ? await User.countDocuments({ tenantId: tenant._id, ...COUNTABLE_MEMBER_FILTER })
    : 0;
  const remainingMembers = Math.max(0, maxMembers - currentMembers);
  const isQuotaReached = currentMembers >= maxMembers;
  const isOverQuota = currentMembers > maxMembers;
  const quotaUsagePct =
    maxMembers > 0 ? Math.min(100, Math.round((currentMembers / maxMembers) * 100)) : 100;

  return {
    currentMembers,
    maxMembers,
    remainingMembers,
    isQuotaReached,
    isOverQuota,
    quotaUsagePct
  };
};

/**
 * Atomically reserve a temporary member quota slot on the Tenant document using
 * optimistic Compare-And-Swap (quotaVersion) + bounded in-flight leases.
 * Guarantees concurrent registrations and simultaneous duplicates cannot exceed maxMembers.
 */
const reserveMemberSlot = async ({ tenantId, email, phone, maxAttempts = 40 }) => {
  const { email: normalizedEmail, phone: normalizedPhone } = normalizeMemberIdentity({ email, phone });
  const leaseId = typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : crypto.randomBytes(16).toString('hex');

  const existingUser = await User.findOne({
    tenantId,
    isDeleted: { $ne: true },
    deletedAt: null,
    $or: [{ email: normalizedEmail }, { phone: normalizedPhone }]
  }).select('_id');

  if (existingUser) {
    return {
      ok: false,
      status: 400,
      code: 'DUPLICATE_MEMBER',
      message: 'A user with this email or phone number already exists in this matrimony portal.'
    };
  }

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const now = new Date();

    // Clean up any stale crashed leases first
    await Tenant.updateOne(
      { _id: tenantId, 'quotaLeases.expiresAt': { $lte: now } },
      {
        $pull: { quotaLeases: { expiresAt: { $lte: now } } },
        $inc: { quotaVersion: 1 }
      }
    );

    const tenant = await Tenant.findById(tenantId).select(
      '+quotaVersion +quotaLeases isActive saasSubscription createdAt'
    );

    if (!tenant || !tenant.isActive) {
      return {
        ok: false,
        status: 403,
        code: 'TENANT_SUSPENDED',
        message: 'This matrimony portal is currently suspended or unavailable.'
      };
    }

    const subState = resolveSubscriptionState(tenant, now);
    if (subState.effectiveStatus === 'canceled') {
      return {
        ok: false,
        status: 403,
        code: 'SUBSCRIPTION_CANCELED',
        message: 'This matrimony portal is currently suspended or unavailable.'
      };
    }
    if (subState.isExpired) {
      return {
        ok: false,
        status: 403,
        code: 'SUBSCRIPTION_EXPIRED',
        message: "This agency's SaaS subscription has expired. Please contact the agency administrator to renew the plan."
      };
    }
    if (subState.inGracePeriod) {
      return {
        ok: false,
        status: 403,
        code: 'GRACE_PERIOD_RESTRICTED',
        message: 'This portal is currently in its subscription renewal grace period. New registrations and upgrades are paused until renewal.'
      };
    }

    const maxMembers = subState.maxMembers;
    const activeLeases = (tenant.quotaLeases || []).filter(
      (lease) => lease && lease.expiresAt && new Date(lease.expiresAt) > now
    );

    // Concurrent duplicate request with same email or phone fails fast without consuming a second slot
    if (activeLeases.some((lease) => lease.email === normalizedEmail || lease.phone === normalizedPhone)) {
      return {
        ok: false,
        status: 400,
        code: 'DUPLICATE_MEMBER',
        message: 'A user with this email or phone number already exists or is currently being registered in this matrimony portal.'
      };
    }

    const activeLeaseEmails = activeLeases.map((lease) => lease.email).filter(Boolean);
    const committedCount = await User.countDocuments({
      tenantId,
      ...COUNTABLE_MEMBER_FILTER,
      ...(activeLeaseEmails.length > 0 ? { email: { $nin: activeLeaseEmails } } : {})
    });

    if (committedCount + activeLeases.length >= maxMembers) {
      return {
        ok: false,
        status: 403,
        code: 'MEMBER_QUOTA_EXCEEDED',
        message: `This matrimony portal has reached its member capacity limit (${maxMembers} / ${maxMembers}). Please contact the portal administrator.`,
        usage: {
          currentMembers: committedCount,
          maxMembers
        }
      };
    }

    const expectedVersion = Number(tenant.quotaVersion) || 0;
    const leaseExpiresAt = new Date(Date.now() + LEASE_TTL_MS);

    const reserved = await Tenant.findOneAndUpdate(
      {
        _id: tenantId,
        isActive: true,
        $or: [
          { quotaVersion: expectedVersion },
          ...(expectedVersion === 0 ? [{ quotaVersion: { $exists: false } }] : [])
        ]
      },
      {
        $push: {
          quotaLeases: {
            leaseId,
            email: normalizedEmail,
            phone: normalizedPhone,
            expiresAt: leaseExpiresAt
          }
        },
        $inc: { quotaVersion: 1 }
      },
      { new: true }
    ).select('_id');

    if (reserved) {
      return {
        ok: true,
        leaseId,
        maxMembers
      };
    }

    const dupAfterContention = await User.findOne({
      tenantId,
      isDeleted: { $ne: true },
      deletedAt: null,
      $or: [{ email: normalizedEmail }, { phone: normalizedPhone }]
    }).select('_id');

    if (dupAfterContention) {
      return {
        ok: false,
        status: 400,
        code: 'DUPLICATE_MEMBER',
        message: 'A user with this email or phone number already exists in this matrimony portal.'
      };
    }

    await new Promise((resolve) => setTimeout(resolve, 2 + Math.floor(Math.random() * 10)));
  }

  return {
    ok: false,
    status: 503,
    code: 'QUOTA_CONTENTION_TIMEOUT',
    message: 'Registration service is temporarily busy. Please retry in a moment.'
  };
};

/**
 * Release an active quota reservation lease on registration completion or failure.
 */
const releaseMemberSlot = async (tenantId, leaseId) => {
  if (!tenantId || !leaseId) return;
  try {
    await Tenant.updateOne(
      { _id: tenantId, 'quotaLeases.leaseId': leaseId },
      {
        $pull: { quotaLeases: { leaseId } },
        $inc: { quotaVersion: 1 }
      }
    );
  } catch (err) {
    console.error('[Quota Lease Release Error]:', err.message);
  }
};

module.exports = {
  LEASE_TTL_MS,
  COUNTABLE_MEMBER_FILTER,
  getTenantMemberUsage,
  reserveMemberSlot,
  releaseMemberSlot
};
