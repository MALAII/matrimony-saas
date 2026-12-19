const UsageLedger = require('../models/UsageLedger');
const { SAAS_PLAN_CONFIG, getSaasGracePeriodDays } = require('./saasPlans');

/**
 * Idempotently record a tenant usage event in UsageLedger.
 * Unique compound index (tenantId, eventType, referenceId) guarantees duplicates are never created.
 */
const recordUsageEvent = async ({
  tenantId,
  eventType,
  quantity = 1,
  unit = 'count',
  referenceId,
  actorUserId = null,
  metadata = {},
  occurredAt = new Date()
}) => {
  if (!tenantId || !eventType || !referenceId) return { recorded: false, duplicate: false };

  try {
    const res = await UsageLedger.findOneAndUpdate(
      {
        tenantId,
        eventType,
        referenceId: String(referenceId)
      },
      {
        $setOnInsert: {
          tenantId,
          eventType,
          quantity: Math.max(0, Number(quantity) || 0),
          unit: String(unit || 'count'),
          referenceId: String(referenceId),
          actorUserId: actorUserId || null,
          metadata: metadata && typeof metadata === 'object' ? metadata : {},
          occurredAt: occurredAt instanceof Date ? occurredAt : new Date(occurredAt)
        }
      },
      {
        upsert: true,
        new: true,
        includeResultMetadata: true
      }
    );

    const inserted = Boolean(res?.lastErrorObject && res.lastErrorObject.updatedExisting === false);
    return {
      recorded: inserted,
      duplicate: !inserted,
      entry: res?.value || null
    };
  } catch (err) {
    if (err?.code === 11000) {
      return { recorded: false, duplicate: true };
    }
    console.error('[UsageLedger Record Error]:', err.message);
    return { recorded: false, duplicate: false, error: err.message };
  }
};

/**
 * Derive normalized subscription status, grace period, and expiry dates strictly from stored DB fields.
 * Rules:
 * - canceled -> canceled (blocked, no grace)
 * - explicit expired -> expired (blocked, no grace)
 * - trial / trialing past expiresAt -> expired immediately (trials have no grace period)
 * - paid plan (active/past_due) past expiresAt within configurable SAAS_GRACE_PERIOD_DAYS -> grace_period
 * - paid plan beyond grace period -> expired
 */
const resolveSubscriptionState = (tenantDoc, now = new Date(), options = {}) => {
  const sub = tenantDoc?.saasSubscription || {};
  const plan = sub.plan || 'trial';
  const rawStatus = sub.status || 'trialing';
  const startedAt = sub.startedAt || tenantDoc?.createdAt || null;
  const expiresAt = sub.expiresAt || null;

  const gracePeriodDays =
    typeof options.gracePeriodDays === 'number' && Number.isFinite(options.gracePeriodDays) && options.gracePeriodDays >= 0
      ? Math.floor(options.gracePeriodDays)
      : getSaasGracePeriodDays();

  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const expiryMs = expiresAt ? new Date(expiresAt).getTime() : null;
  const hasValidExpiry = expiryMs !== null && Number.isFinite(expiryMs);
  const pastExpiry = Boolean(hasValidExpiry && expiryMs <= nowMs);
  const isTrial = plan === 'trial' || rawStatus === 'trialing';

  let effectiveStatus = rawStatus;
  let isExpired = false;
  let inGracePeriod = false;
  let graceEndsAt = null;

  if (rawStatus === 'canceled') {
    effectiveStatus = 'canceled';
  } else if (rawStatus === 'expired') {
    effectiveStatus = 'expired';
    isExpired = true;
  } else if (pastExpiry) {
    if (!isTrial && gracePeriodDays > 0) {
      const graceEndsMs = expiryMs + gracePeriodDays * 86400000;
      if (nowMs <= graceEndsMs) {
        effectiveStatus = 'grace_period';
        inGracePeriod = true;
        graceEndsAt = new Date(graceEndsMs);
      } else {
        effectiveStatus = 'expired';
        isExpired = true;
      }
    } else {
      effectiveStatus = 'expired';
      isExpired = true;
    }
  }

  const parsedMax = Number(sub.maxMembers);
  const fallbackMax = SAAS_PLAN_CONFIG[plan]?.defaultMaxMembers || 500;
  const maxMembers = Number.isFinite(parsedMax) && parsedMax > 0 ? Math.floor(parsedMax) : fallbackMax;

  return {
    plan,
    rawStatus,
    effectiveStatus,
    isExpired,
    inGracePeriod,
    gracePeriodDays,
    graceEndsAt,
    billingCycle: sub.billingCycle || 'monthly',
    maxMembers,
    startedAt,
    expiresAt
  };
};

module.exports = {
  recordUsageEvent,
  resolveSubscriptionState
};
