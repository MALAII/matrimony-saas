const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const Tenant = require('../models/Tenant');
const User = require('../models/User');
const Interest = require('../models/Interest');
const Message = require('../models/Message');
const Payment = require('../models/Payment');
const UsageLedger = require('../models/UsageLedger');
const SuperAdminAuditLog = require('../models/SuperAdminAuditLog');
const { USAGE_EVENT_TYPES } = UsageLedger;
const { AUDIT_ACTIONS } = SuperAdminAuditLog;
const { SAAS_PLAN_CONFIG: PLAN_CONFIG } = require('../utils/saasPlans');
const { resolveSubscriptionState } = require('../utils/usageLedger');
const { COUNTABLE_MEMBER_FILTER, getTenantMemberUsage } = require('../utils/memberQuota');
const { disconnectTenantSockets } = require('../utils/socketSession');
const { getSchedulerStatus } = require('../jobs/scheduler');
const { getJwtSecret } = require('../config/securityConfig');
const {
  MailerError,
  sendEmail,
  isValidEmailAddress
} = require('../utils/mailer');
const { buildAdminPasswordResetEmail } = require('../utils/emailTemplates');
const {
  escapeRegex,
  isValidObjectId,
  parseStringParam,
  parseBoundedInt,
  isPlainObject,
  handleControllerError
} = require('../utils/inputValidation');

const ALLOWED_SAAS_PLANS = ['trial', 'starter', 'growth', 'enterprise'];
const ALLOWED_SUB_STATUSES = ['trialing', 'active', 'past_due', 'expired', 'canceled'];
const ALLOWED_PAYMENT_STATUSES = ['created', 'paid', 'failed', 'refunded'];
const ALLOWED_BILLING_CYCLES = ['monthly', 'yearly'];
const ALLOWED_PAYMENT_PROVIDERS = ['demo_checkout', 'razorpay', 'stripe'];

const parseDateRange = (rawStart, rawEnd) => {
  const result = { ok: true, startDate: null, endDate: null };

  if (rawStart !== undefined && rawStart !== null && String(rawStart).trim() !== '') {
    const startStr = String(rawStart).trim();
    const d = new Date(startStr);
    if (Number.isNaN(d.getTime())) {
      return { ok: false, message: 'Invalid startDate filter.' };
    }
    result.startDate = d;
  }

  if (rawEnd !== undefined && rawEnd !== null && String(rawEnd).trim() !== '') {
    const endStr = String(rawEnd).trim();
    const isDateOnly = /^\d{4}-\d{2}-\d{2}$/.test(endStr);
    const d = new Date(isDateOnly ? `${endStr}T23:59:59.999Z` : endStr);
    if (Number.isNaN(d.getTime())) {
      return { ok: false, message: 'Invalid endDate filter.' };
    }
    result.endDate = d;
  }

  if (result.startDate && result.endDate && result.startDate > result.endDate) {
    return { ok: false, message: 'startDate cannot be later than endDate.' };
  }

  return result;
};

const roundCurrency = (val) => Math.round((Number(val) || 0) * 100) / 100;

const recordSuperAdminAudit = async ({
  actorEmail,
  action,
  tenantId,
  targetUserId = null,
  summary,
  metadata = {},
  req = null
}) => {
  try {
    return await SuperAdminAuditLog.create({
      actorEmail: String(actorEmail || process.env.SUPER_ADMIN_EMAIL || 'super_admin').toLowerCase().trim(),
      actorRole: 'super_admin',
      action,
      tenantId,
      targetUserId: targetUserId || null,
      summary: String(summary || action),
      metadata: metadata && typeof metadata === 'object' ? metadata : {},
      ipAddress: req?.ip || ''
    });
  } catch (err) {
    console.error('[SuperAdmin AuditLog Error]:', err.message);
    return null;
  }
};

const buildDeduplicatedSaasMatchPipeline = ({ tenantObjectId = null, dateRange = null } = {}) => {
  const match = { billingScope: 'b2b_saas' };
  if (tenantObjectId) {
    match.tenantId = tenantObjectId;
  }

  const effectiveMatch = {};
  if (dateRange?.startDate) effectiveMatch.$gte = dateRange.startDate;
  if (dateRange?.endDate) effectiveMatch.$lte = dateRange.endDate;

  return [
    { $match: match },
    {
      $addFields: {
        effectiveDate: { $ifNull: ['$paidAt', '$createdAt'] },
        dedupeKey: {
          $ifNull: [
            '$gatewayPaymentId',
            { $ifNull: ['$transactionRef', { $toString: '$_id' }] }
          ]
        }
      }
    },
    ...(Object.keys(effectiveMatch).length > 0 ? [{ $match: { effectiveDate: effectiveMatch } }] : []),
    { $sort: { createdAt: 1, _id: 1 } },
    {
      $group: {
        _id: '$dedupeKey',
        doc: { $first: '$$ROOT' }
      }
    },
    { $replaceRoot: { newRoot: '$doc' } }
  ];
};

/**
 * Middleware: Require Platform Super Admin JWT
 */
const protectSuperAdmin = (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ success: false, message: 'Super Admin authentication required.' });
    }

    const token = authHeader.split(' ')[1];
    const decoded = jwt.verify(token, getJwtSecret());

    if (decoded.role !== 'super_admin') {
      return res.status(403).json({ success: false, message: 'Forbidden: Super Admin access required.' });
    }

    req.superAdmin = decoded;
    next();
  } catch (error) {
    return res.status(401).json({ success: false, message: 'Invalid or expired Super Admin token.' });
  }
};

const INSECURE_SUPER_ADMIN_PASSWORDS = new Set([
  'superadmin123',
  'replace_with_strong_password',
  'changeme',
  'change_me',
  'password',
  'password123',
  'admin123',
  '12345678'
]);

/**
 * Super Admin Login
 * POST /api/super-admin/login
 */
const loginSuperAdmin = async (req, res) => {
  try {
    const { email, password } = req.body || {};
    const expectedEmail = String(process.env.SUPER_ADMIN_EMAIL || '').trim().toLowerCase();
    const expectedPassword = String(process.env.SUPER_ADMIN_PASSWORD || '');

    if (!expectedEmail || !expectedPassword) {
      return res.status(503).json({
        success: false,
        code: 'SUPER_ADMIN_AUTH_NOT_CONFIGURED',
        message: 'Super Admin authentication environment variables are not configured.'
      });
    }

    if (
      process.env.NODE_ENV === 'production' &&
      (expectedPassword.length < 12 || INSECURE_SUPER_ADMIN_PASSWORDS.has(expectedPassword.trim().toLowerCase()))
    ) {
      return res.status(503).json({
        success: false,
        code: 'SUPER_ADMIN_AUTH_NOT_CONFIGURED',
        message: 'Production Super Admin credentials must use strong configured environment variables.'
      });
    }

    if (
      typeof email !== 'string' ||
      typeof password !== 'string' ||
      !email.trim() ||
      email.trim().toLowerCase() !== expectedEmail ||
      password !== expectedPassword
    ) {
      return res.status(401).json({ success: false, message: 'Invalid Super Admin credentials.' });
    }

    const token = jwt.sign(
      { role: 'super_admin', email: expectedEmail },
      getJwtSecret(),
      { expiresIn: '7d' }
    );

    res.json({
      success: true,
      message: 'Super Admin signed in.',
      token,
      admin: { email: expectedEmail, role: 'super_admin' }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Get Platform-Wide SaaS Overview, Accurate B2B Revenue Analytics, & Agency List
 * GET /api/super-admin/overview?search=&status=&plan=&startDate=&endDate=
 */
const getPlatformOverview = async (req, res) => {
  try {
    const {
      search = '',
      status: statusFilter = '',
      plan: planFilter = '',
      startDate = '',
      endDate = ''
    } = req.query;

    const dateRange = parseDateRange(startDate, endDate);
    if (!dateRange.ok) {
      return res.status(400).json({ success: false, code: 'INVALID_DATE_RANGE', message: dateRange.message });
    }

    const now = new Date();
    const currentMonthStr = now.toISOString().slice(0, 7);

    const [
      tenants,
      memberStats,
      interestStats,
      messageStats,
      dedupedSaasInvoices,
      latestPaidInvoiceByTenant,
      verifiedB2cByCurrency,
      usageByTenantAgg,
      recentUsage
    ] = await Promise.all([
      Tenant.find().sort({ createdAt: -1 }),
      User.aggregate([
        { $match: COUNTABLE_MEMBER_FILTER },
        {
          $group: {
            _id: '$tenantId',
            memberCount: { $sum: 1 },
            activeMemberCount: {
              $sum: { $cond: [{ $eq: ['$status', 'active'] }, 1, 0] }
            },
            suspendedMemberCount: {
              $sum: { $cond: [{ $in: ['$status', ['suspended', 'deactivated']] }, 1, 0] }
            },
            verifiedCount: {
              $sum: { $cond: [{ $eq: ['$verification.verificationBadge', true] }, 1, 0] }
            },
            pendingKycCount: {
              $sum: { $cond: [{ $eq: ['$verification.kycStatus', 'pending'] }, 1, 0] }
            }
          }
        }
      ]),
      Interest.aggregate([{ $group: { _id: '$tenantId', interestCount: { $sum: 1 } } }]),
      Message.aggregate([{ $group: { _id: '$tenantId', messageCount: { $sum: 1 } } }]),
      Payment.aggregate(buildDeduplicatedSaasMatchPipeline({ dateRange })),
      Payment.aggregate([
        ...buildDeduplicatedSaasMatchPipeline(),
        { $match: { status: 'paid' } },
        { $sort: { paidAt: -1, createdAt: -1 } },
        {
          $group: {
            _id: '$tenantId',
            latestAmount: { $first: '$amount' },
            latestBillingCycle: { $first: '$billingCycle' },
            latestPlan: { $first: '$saasPlan' },
            latestPaidAt: { $first: '$effectiveDate' }
          }
        }
      ]),
      Payment.aggregate([
        { $match: { billingScope: 'b2c_member', status: 'paid' } },
        {
          $group: {
            _id: '$currency',
            totalAmount: { $sum: '$amount' },
            transactions: { $sum: 1 }
          }
        },
        { $sort: { _id: 1 } }
      ]),
      UsageLedger.aggregate([{ $group: { _id: '$tenantId', totalEvents: { $sum: 1 } } }]),
      UsageLedger.find()
        .populate('tenantId', 'name subdomain')
        .sort({ occurredAt: -1 })
        .limit(20)
        .lean()
    ]);

    const memberMap = new Map(memberStats.map((s) => [String(s._id), s]));
    const interestMap = new Map(interestStats.map((s) => [String(s._id), s.interestCount]));
    const messageMap = new Map(messageStats.map((s) => [String(s._id), s.messageCount]));
    const latestPaidMap = new Map(latestPaidInvoiceByTenant.map((s) => [String(s._id), s]));
    const usageCountMap = new Map(usageByTenantAgg.map((s) => [String(s._id), s.totalEvents]));

    // Aggregate exact B2B SaaS invoice metrics strictly from deduplicated B2B records
    const tenantB2bMap = new Map();
    const monthlyTrendMap = new Map();
    const planPaidStats = {};
    for (const planKey of ALLOWED_SAAS_PLANS) {
      planPaidStats[planKey] = {
        verifiedRevenueUsd: 0,
        monthlyRevenueUsd: 0,
        yearlyRevenueUsd: 0,
        paidCount: 0,
        failedCount: 0
      };
    }

    let verifiedSaasRevenueUsd = 0;
    let verifiedSaasPaymentsCount = 0;
    let monthlyBillingRevenueUsd = 0;
    let monthlyBillingPaymentsCount = 0;
    let yearlyBillingRevenueUsd = 0;
    let yearlyBillingPaymentsCount = 0;
    let currentMonthRevenueUsd = 0;
    let failedSaasPaymentsCount = 0;
    let failedSaasAmountUsd = 0;
    let pendingSaasPaymentsCount = 0;
    let refundedSaasPaymentsCount = 0;
    let refundedSaasAmountUsd = 0;

    for (const inv of dedupedSaasInvoices) {
      const tidStr = String(inv.tenantId);
      const amount = Number(inv.amount) || 0;
      const cycle = inv.billingCycle === 'yearly' ? 'yearly' : 'monthly';
      const planKey = ALLOWED_SAAS_PLANS.includes(inv.saasPlan) ? inv.saasPlan : 'starter';

      if (!tenantB2bMap.has(tidStr)) {
        tenantB2bMap.set(tidStr, {
          revenueUsd: 0,
          paidInvoicesCount: 0,
          monthlyRevenueUsd: 0,
          yearlyRevenueUsd: 0,
          failedCount: 0
        });
      }
      const tBucket = tenantB2bMap.get(tidStr);

      if (inv.status === 'paid') {
        verifiedSaasRevenueUsd += amount;
        verifiedSaasPaymentsCount += 1;
        tBucket.revenueUsd += amount;
        tBucket.paidInvoicesCount += 1;

        planPaidStats[planKey].verifiedRevenueUsd += amount;
        planPaidStats[planKey].paidCount += 1;

        if (cycle === 'yearly') {
          yearlyBillingRevenueUsd += amount;
          yearlyBillingPaymentsCount += 1;
          tBucket.yearlyRevenueUsd += amount;
          planPaidStats[planKey].yearlyRevenueUsd += amount;
        } else {
          monthlyBillingRevenueUsd += amount;
          monthlyBillingPaymentsCount += 1;
          tBucket.monthlyRevenueUsd += amount;
          planPaidStats[planKey].monthlyRevenueUsd += amount;
        }

        const txDate = inv.effectiveDate ? new Date(inv.effectiveDate) : new Date(inv.createdAt);
        const monthKey = !Number.isNaN(txDate.getTime()) ? txDate.toISOString().slice(0, 7) : currentMonthStr;
        if (monthKey === currentMonthStr) {
          currentMonthRevenueUsd += amount;
        }

        if (!monthlyTrendMap.has(monthKey)) {
          monthlyTrendMap.set(monthKey, {
            month: monthKey,
            revenueUsd: 0,
            monthlyCycleRevenueUsd: 0,
            yearlyCycleRevenueUsd: 0,
            transactions: 0
          });
        }
        const mRow = monthlyTrendMap.get(monthKey);
        mRow.revenueUsd += amount;
        mRow.transactions += 1;
        if (cycle === 'yearly') {
          mRow.yearlyCycleRevenueUsd += amount;
        } else {
          mRow.monthlyCycleRevenueUsd += amount;
        }
      } else if (inv.status === 'failed') {
        failedSaasPaymentsCount += 1;
        failedSaasAmountUsd += amount;
        tBucket.failedCount += 1;
        planPaidStats[planKey].failedCount += 1;
      } else if (inv.status === 'created') {
        pendingSaasPaymentsCount += 1;
      } else if (inv.status === 'refunded') {
        refundedSaasPaymentsCount += 1;
        refundedSaasAmountUsd += amount;
      }
    }

    let activeTenants = 0;
    let gracePeriodTenants = 0;
    let suspendedTenants = 0;
    let expiredTenants = 0;
    let trialTenants = 0;
    let canceledTenants = 0;
    let archivedTenants = 0;
    let totalMembers = 0;
    let activeMembers = 0;
    let verifiedMembers = 0;
    let totalInterests = 0;
    let totalMessages = 0;
    let activeMrrUsd = 0;

    const planCounters = {};
    for (const planKey of ALLOWED_SAAS_PLANS) {
      planCounters[planKey] = {
        plan: planKey,
        name: PLAN_CONFIG[planKey]?.name || planKey,
        count: 0,
        activeCount: 0,
        memberCount: 0,
        verifiedRevenueUsd: roundCurrency(planPaidStats[planKey].verifiedRevenueUsd),
        monthlyRevenueUsd: roundCurrency(planPaidStats[planKey].monthlyRevenueUsd),
        yearlyRevenueUsd: roundCurrency(planPaidStats[planKey].yearlyRevenueUsd),
        paidCount: planPaidStats[planKey].paidCount,
        failedCount: planPaidStats[planKey].failedCount
      };
    }

    const enrichedTenants = tenants.map((t) => {
      const idStr = String(t._id);
      const mStats = memberMap.get(idStr) || {
        memberCount: 0,
        activeMemberCount: 0,
        suspendedMemberCount: 0,
        verifiedCount: 0,
        pendingKycCount: 0
      };
      const interestCount = interestMap.get(idStr) || 0;
      const messageCount = messageMap.get(idStr) || 0;
      const revStats = tenantB2bMap.get(idStr) || {
        revenueUsd: 0,
        paidInvoicesCount: 0,
        monthlyRevenueUsd: 0,
        yearlyRevenueUsd: 0,
        failedCount: 0
      };
      const usageEventCount = usageCountMap.get(idStr) || 0;

      const subState = resolveSubscriptionState(t, now);
      const maxMembers = subState.maxMembers;
      const quotaUsagePct = maxMembers > 0 ? Math.min(100, Math.round((mStats.memberCount / maxMembers) * 100)) : 100;
      const isQuotaReached = mStats.memberCount >= maxMembers;
      const isOverQuota = mStats.memberCount > maxMembers;
      const remainingMembers = Math.max(0, maxMembers - mStats.memberCount);

      if (t.isDeleted) {
        archivedTenants++;
      } else if (!t.isActive) {
        suspendedTenants++;
      } else if (subState.effectiveStatus === 'expired') {
        expiredTenants++;
      } else if (subState.effectiveStatus === 'canceled') {
        canceledTenants++;
      } else {
        activeTenants++;
        if (subState.inGracePeriod) {
          gracePeriodTenants++;
        }
      }

      if (!t.isDeleted && subState.plan === 'trial' && subState.effectiveStatus !== 'expired' && subState.effectiveStatus !== 'canceled') {
        trialTenants++;
      }

      totalMembers += mStats.memberCount;
      activeMembers += mStats.activeMemberCount;
      verifiedMembers += mStats.verifiedCount;
      totalInterests += interestCount;
      totalMessages += messageCount;

      // Active MRR computed strictly from real paid B2B SaaS subscription invoices (annual plans normalized / 12)
      let tenantMrrContributionUsd = 0;
      const latestPaid = latestPaidMap.get(idStr);
      if (
        !t.isDeleted &&
        t.isActive &&
        (subState.effectiveStatus === 'active' || subState.inGracePeriod) &&
        latestPaid
      ) {
        const paidAmt = Number(latestPaid.latestAmount) || 0;
        const paidCycle = latestPaid.latestBillingCycle === 'yearly' ? 'yearly' : 'monthly';
        tenantMrrContributionUsd = paidCycle === 'yearly' ? roundCurrency(paidAmt / 12) : roundCurrency(paidAmt);
        activeMrrUsd += tenantMrrContributionUsd;
      }

      const bucket = planCounters[subState.plan] || planCounters.trial;
      bucket.count++;
      if (!t.isDeleted && t.isActive && subState.effectiveStatus !== 'expired' && subState.effectiveStatus !== 'canceled') {
        bucket.activeCount++;
      }
      bucket.memberCount += mStats.memberCount;

      return {
        ...t.toObject(),
        memberCount: mStats.memberCount,
        activeMemberCount: mStats.activeMemberCount,
        suspendedMemberCount: mStats.suspendedMemberCount,
        verifiedCount: mStats.verifiedCount,
        pendingKycCount: mStats.pendingKycCount,
        interestCount,
        messageCount,
        verifiedSaasRevenueUsd: roundCurrency(revStats.revenueUsd),
        paidSaasInvoicesCount: revStats.paidInvoicesCount,
        failedSaasPaymentsCount: revStats.failedCount,
        mrrContributionUsd: tenantMrrContributionUsd,
        usageEventCount,
        subscriptionState: {
          ...subState,
          quotaUsagePct,
          remainingMembers,
          isQuotaReached,
          isOverQuota
        }
      };
    });

    activeMrrUsd = roundCurrency(activeMrrUsd);
    const arrUsd = roundCurrency(activeMrrUsd * 12);
    verifiedSaasRevenueUsd = roundCurrency(verifiedSaasRevenueUsd);
    monthlyBillingRevenueUsd = roundCurrency(monthlyBillingRevenueUsd);
    yearlyBillingRevenueUsd = roundCurrency(yearlyBillingRevenueUsd);
    currentMonthRevenueUsd = roundCurrency(currentMonthRevenueUsd);
    failedSaasAmountUsd = roundCurrency(failedSaasAmountUsd);
    refundedSaasAmountUsd = roundCurrency(refundedSaasAmountUsd);

    const cleanSearch = String(search || '').trim().toLowerCase();
    const cleanStatus = String(statusFilter || '').trim().toLowerCase();
    const cleanPlan = String(planFilter || '').trim().toLowerCase();

    const filteredTenants = enrichedTenants.filter((t) => {
      if (cleanSearch) {
        const hit =
          t.name?.toLowerCase().includes(cleanSearch) ||
          t.subdomain?.toLowerCase().includes(cleanSearch) ||
          t.customDomain?.toLowerCase().includes(cleanSearch) ||
          t.contact?.email?.toLowerCase().includes(cleanSearch);
        if (!hit) return false;
      }

      if (cleanPlan && t.subscriptionState.plan !== cleanPlan) {
        return false;
      }

      if (cleanStatus) {
        if (cleanStatus === 'archived') {
          if (!t.isDeleted) return false;
        } else if (t.isDeleted) {
          return false;
        } else if (cleanStatus === 'suspended') {
          if (t.isActive) return false;
        } else if (cleanStatus === 'active') {
          if (!t.isActive || !['active', 'trialing', 'grace_period'].includes(t.subscriptionState.effectiveStatus)) {
            return false;
          }
        } else if (cleanStatus === 'trial') {
          if (!t.isActive || t.subscriptionState.effectiveStatus !== 'trialing') return false;
        } else if (['expired', 'canceled', 'past_due', 'grace_period'].includes(cleanStatus)) {
          if (t.subscriptionState.effectiveStatus !== cleanStatus) return false;
        }
      }

      return true;
    });

    const monthlyRevenueTrends = Array.from(monthlyTrendMap.values())
      .sort((a, b) => a.month.localeCompare(b.month))
      .slice(-12)
      .map((row) => ({
        month: row.month,
        revenueUsd: roundCurrency(row.revenueUsd),
        monthlyCycleRevenueUsd: roundCurrency(row.monthlyCycleRevenueUsd),
        yearlyCycleRevenueUsd: roundCurrency(row.yearlyCycleRevenueUsd),
        transactions: row.transactions
      }));

    res.json({
      success: true,
      dateFilter: {
        startDate: dateRange.startDate ? dateRange.startDate.toISOString() : null,
        endDate: dateRange.endDate ? dateRange.endDate.toISOString() : null
      },
      stats: {
        totalTenants: tenants.length,
        activeTenants,
        gracePeriodTenants,
        suspendedTenants,
        expiredTenants,
        trialTenants,
        canceledTenants,
        archivedTenants,
        totalMembers,
        activeMembers,
        verifiedMembers,
        totalInterests,
        totalMessages,
        verifiedSaasRevenueUsd,
        verifiedSaasPaymentsCount,
        monthlyBillingRevenueUsd,
        monthlyBillingPaymentsCount,
        yearlyBillingRevenueUsd,
        yearlyBillingPaymentsCount,
        currentMonthRevenueUsd,
        failedSaasPaymentsCount,
        failedSaasAmountUsd,
        pendingSaasPaymentsCount,
        refundedSaasPaymentsCount,
        refundedSaasAmountUsd,
        activeMrrUsd,
        arrUsd,
        verifiedB2cByCurrency: verifiedB2cByCurrency.map((row) => ({
          currency: row._id || 'INR',
          totalAmount: row.totalAmount,
          transactions: row.transactions
        }))
      },
      analytics: {
        verifiedSaasRevenueUsd,
        verifiedSaasPaymentsCount,
        monthlyBillingRevenueUsd,
        monthlyBillingPaymentsCount,
        yearlyBillingRevenueUsd,
        yearlyBillingPaymentsCount,
        currentMonthRevenueUsd,
        failedSaasPaymentsCount,
        failedSaasAmountUsd,
        pendingSaasPaymentsCount,
        refundedSaasPaymentsCount,
        refundedSaasAmountUsd,
        activeMrrUsd,
        arrUsd,
        monthlyRevenueTrends,
        planDistribution: ALLOWED_SAAS_PLANS.map((k) => planCounters[k]),
        verifiedB2cByCurrency: verifiedB2cByCurrency.map((row) => ({
          currency: row._id || 'INR',
          totalAmount: row.totalAmount,
          transactions: row.transactions
        }))
      },
      tenants: filteredTenants,
      recentUsage
    });
  } catch (error) {
    return handleControllerError(res, error, 'SuperAdminOverview');
  }
};

/**
 * Query Paginated, Deduplicated B2B SaaS Payment Ledger
 * GET /api/super-admin/payments?page=&limit=&tenantId=&status=&plan=&billingCycle=&provider=&startDate=&endDate=&search=
 */
const getB2bPaymentLedger = async (req, res) => {
  try {
    const pageCheck = parseBoundedInt(req.query.page, { field: 'page', defaultValue: 1, min: 1, max: 10000 });
    const limitCheck = parseBoundedInt(req.query.limit, { field: 'limit', defaultValue: 20, min: 1, max: 100 });
    if (!pageCheck.ok) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: pageCheck.message });
    }
    if (!limitCheck.ok) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: limitCheck.message });
    }

    const {
      tenantId = '',
      status = '',
      plan = '',
      billingCycle = '',
      provider = '',
      startDate = '',
      endDate = '',
      search = ''
    } = req.query;

    const filter = { billingScope: 'b2b_saas' };

    if (tenantId) {
      if (!isValidObjectId(String(tenantId))) {
        return res.status(400).json({ success: false, code: 'INVALID_IDENTIFIER', message: 'Invalid tenantId filter.' });
      }
      filter.tenantId = new mongoose.Types.ObjectId(String(tenantId));
    }

    if (status) {
      if (!ALLOWED_PAYMENT_STATUSES.includes(String(status))) {
        return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'Invalid status filter.' });
      }
      filter.status = String(status);
    }

    if (plan) {
      if (!['starter', 'growth', 'enterprise'].includes(String(plan))) {
        return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'Invalid plan filter.' });
      }
      filter.saasPlan = String(plan);
    }

    if (billingCycle) {
      if (!ALLOWED_BILLING_CYCLES.includes(String(billingCycle))) {
        return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'Invalid billingCycle filter.' });
      }
      filter.billingCycle = String(billingCycle);
    }

    if (provider) {
      if (!ALLOWED_PAYMENT_PROVIDERS.includes(String(provider))) {
        return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'Invalid provider filter.' });
      }
      filter.provider = String(provider);
    }

    const dateRange = parseDateRange(startDate, endDate);
    if (!dateRange.ok) {
      return res.status(400).json({ success: false, code: 'INVALID_DATE_RANGE', message: dateRange.message });
    }

    const searchCheck = parseStringParam(search, { field: 'search', maxLength: 80 });
    if (!searchCheck.ok) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: searchCheck.message });
    }

    if (searchCheck.value) {
      const safeRegex = new RegExp(escapeRegex(searchCheck.value), 'i');
      filter.$or = [
        { receiptNumber: safeRegex },
        { transactionRef: safeRegex },
        { gatewayOrderId: safeRegex },
        { gatewayPaymentId: safeRegex },
        { planName: safeRegex }
      ];
    }

    const page = pageCheck.value;
    const limit = limitCheck.value;
    const skip = (page - 1) * limit;

    const effectiveMatch = {};
    if (dateRange.startDate) effectiveMatch.$gte = dateRange.startDate;
    if (dateRange.endDate) effectiveMatch.$lte = dateRange.endDate;

    const basePipeline = [
      { $match: filter },
      {
        $addFields: {
          effectiveDate: { $ifNull: ['$paidAt', '$createdAt'] }
        }
      },
      ...(Object.keys(effectiveMatch).length > 0 ? [{ $match: { effectiveDate: effectiveMatch } }] : [])
    ];

    const [facetResult] = await Payment.aggregate([
      ...basePipeline,
      { $sort: { effectiveDate: -1, _id: -1 } },
      {
        $facet: {
          metadata: [{ $count: 'total' }],
          rows: [
            { $skip: skip },
            { $limit: limit },
            {
              $lookup: {
                from: 'tenants',
                localField: 'tenantId',
                foreignField: '_id',
                as: 'tenantDoc'
              }
            },
            {
              $addFields: {
                tenant: {
                  $let: {
                    vars: { t: { $arrayElemAt: ['$tenantDoc', 0] } },
                    in: {
                      _id: '$$t._id',
                      name: '$$t.name',
                      subdomain: '$$t.subdomain',
                      isActive: '$$t.isActive',
                      isDeleted: '$$t.isDeleted'
                    }
                  }
                }
              }
            },
            { $project: { tenantDoc: 0 } }
          ],
          dedupedSummary: [
            {
              $addFields: {
                dedupeKey: {
                  $ifNull: [
                    '$gatewayPaymentId',
                    { $ifNull: ['$transactionRef', { $toString: '$_id' }] }
                  ]
                }
              }
            },
            {
              $group: {
                _id: '$dedupeKey',
                status: { $first: '$status' },
                amount: { $first: '$amount' },
                billingCycle: { $first: '$billingCycle' }
              }
            },
            {
              $group: {
                _id: null,
                totalCollectedUsd: {
                  $sum: { $cond: [{ $eq: ['$status', 'paid'] }, '$amount', 0] }
                },
                paidCount: {
                  $sum: { $cond: [{ $eq: ['$status', 'paid'] }, 1, 0] }
                },
                monthlyCollectedUsd: {
                  $sum: {
                    $cond: [
                      { $and: [{ $eq: ['$status', 'paid'] }, { $ne: ['$billingCycle', 'yearly'] }] },
                      '$amount',
                      0
                    ]
                  }
                },
                yearlyCollectedUsd: {
                  $sum: {
                    $cond: [
                      { $and: [{ $eq: ['$status', 'paid'] }, { $eq: ['$billingCycle', 'yearly'] }] },
                      '$amount',
                      0
                    ]
                  }
                },
                failedCount: {
                  $sum: { $cond: [{ $eq: ['$status', 'failed'] }, 1, 0] }
                },
                failedAmountUsd: {
                  $sum: { $cond: [{ $eq: ['$status', 'failed'] }, '$amount', 0] }
                },
                pendingCount: {
                  $sum: { $cond: [{ $eq: ['$status', 'created'] }, 1, 0] }
                },
                refundedCount: {
                  $sum: { $cond: [{ $eq: ['$status', 'refunded'] }, 1, 0] }
                },
                refundedAmountUsd: {
                  $sum: { $cond: [{ $eq: ['$status', 'refunded'] }, '$amount', 0] }
                }
              }
            }
          ]
        }
      }
    ]);

    const total = facetResult?.metadata?.[0]?.total || 0;
    const rawSummary = facetResult?.dedupedSummary?.[0] || {};
    const payments = facetResult?.rows || [];

    return res.json({
      success: true,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(total / limit))
      },
      summary: {
        totalCollectedUsd: roundCurrency(rawSummary.totalCollectedUsd),
        paidCount: rawSummary.paidCount || 0,
        monthlyCollectedUsd: roundCurrency(rawSummary.monthlyCollectedUsd),
        yearlyCollectedUsd: roundCurrency(rawSummary.yearlyCollectedUsd),
        failedCount: rawSummary.failedCount || 0,
        failedAmountUsd: roundCurrency(rawSummary.failedAmountUsd),
        pendingCount: rawSummary.pendingCount || 0,
        refundedCount: rawSummary.refundedCount || 0,
        refundedAmountUsd: roundCurrency(rawSummary.refundedAmountUsd)
      },
      payments
    });
  } catch (error) {
    return handleControllerError(res, error, 'SuperAdminPaymentLedger');
  }
};

/**
 * Get Single Agency Details, Admin Directory, Subscription Timeline, Payments, Usage & Audit Logs
 * GET /api/super-admin/tenants/:id
 */
const getTenantDetailsBySuperAdmin = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, code: 'INVALID_IDENTIFIER', message: 'Invalid tenant ID.' });
    }

    const tenant = await Tenant.findById(req.params.id);
    if (!tenant) {
      return res.status(404).json({ success: false, message: 'Tenant agency not found.' });
    }

    const now = new Date();
    const tenantId = tenant._id;

    const [
      memberBreakdownAgg,
      admins,
      interestCount,
      messageCount,
      payments,
      usageSummaryAgg,
      recentUsage,
      auditLogs
    ] = await Promise.all([
      User.aggregate([
        { $match: { tenantId, ...COUNTABLE_MEMBER_FILTER } },
        {
          $group: {
            _id: null,
            totalMembers: { $sum: 1 },
            activeMembers: { $sum: { $cond: [{ $eq: ['$status', 'active'] }, 1, 0] } },
            suspendedMembers: { $sum: { $cond: [{ $in: ['$status', ['suspended', 'deactivated']] }, 1, 0] } },
            pendingApprovalMembers: { $sum: { $cond: [{ $eq: ['$status', 'pending_approval'] }, 1, 0] } },
            verifiedMembers: { $sum: { $cond: [{ $eq: ['$verification.verificationBadge', true] }, 1, 0] } },
            pendingKycMembers: { $sum: { $cond: [{ $eq: ['$verification.kycStatus', 'pending'] }, 1, 0] } }
          }
        }
      ]),
      User.find({ tenantId, role: 'tenant_admin', isDeleted: { $ne: true } })
        .select('_id email personal.firstName personal.lastName status verification.isEmailVerified createdAt')
        .sort({ createdAt: 1 })
        .lean(),
      Interest.countDocuments({ tenantId }),
      Message.countDocuments({ tenantId }),
      Payment.find({ tenantId })
        .select(
          'billingScope planType saasPlan billingCycle planName amount currency provider gatewayMode gatewayOrderId gatewayPaymentId receiptNumber transactionRef status paidAt createdAt'
        )
        .sort({ createdAt: -1 })
        .limit(50)
        .lean(),
      UsageLedger.aggregate([
        { $match: { tenantId } },
        {
          $group: {
            _id: '$eventType',
            eventsCount: { $sum: 1 },
            totalQuantity: { $sum: '$quantity' },
            lastOccurredAt: { $max: '$occurredAt' }
          }
        },
        { $sort: { eventsCount: -1 } }
      ]),
      UsageLedger.find({ tenantId }).sort({ occurredAt: -1 }).limit(30).lean(),
      SuperAdminAuditLog.find({ tenantId }).sort({ createdAt: -1 }).limit(25).lean()
    ]);

    const mb = memberBreakdownAgg[0] || {
      totalMembers: 0,
      activeMembers: 0,
      suspendedMembers: 0,
      pendingApprovalMembers: 0,
      verifiedMembers: 0,
      pendingKycMembers: 0
    };

    const subState = resolveSubscriptionState(tenant, now);
    const quotaUsagePct =
      subState.maxMembers > 0 ? Math.min(100, Math.round((mb.totalMembers / subState.maxMembers) * 100)) : 100;
    const isQuotaReached = mb.totalMembers >= subState.maxMembers;
    const isOverQuota = mb.totalMembers > subState.maxMembers;
    const remainingMembers = Math.max(0, subState.maxMembers - mb.totalMembers);

    let verifiedSaasRevenueUsd = 0;
    let verifiedSaasInvoicesCount = 0;
    let monthlyCollectedUsd = 0;
    let yearlyCollectedUsd = 0;
    let failedSaasCount = 0;
    const seenB2bKeys = new Set();
    const b2cTotals = {};

    for (const p of payments) {
      if (p.billingScope === 'b2b_saas') {
        const key = String(p.gatewayPaymentId || p.transactionRef || p._id);
        if (seenB2bKeys.has(key)) continue;
        seenB2bKeys.add(key);

        if (p.status === 'paid') {
          const amt = Number(p.amount) || 0;
          verifiedSaasRevenueUsd += amt;
          verifiedSaasInvoicesCount++;
          if (p.billingCycle === 'yearly') monthlyCollectedUsd += 0;
          if (p.billingCycle === 'yearly') yearlyCollectedUsd += amt;
          else monthlyCollectedUsd += amt;
        } else if (p.status === 'failed') {
          failedSaasCount++;
        }
      } else if (p.status === 'paid') {
        const cur = p.currency || 'INR';
        if (!b2cTotals[cur]) b2cTotals[cur] = { currency: cur, totalAmount: 0, transactions: 0 };
        b2cTotals[cur].totalAmount += Number(p.amount) || 0;
        b2cTotals[cur].transactions++;
      }
    }

    res.json({
      success: true,
      tenant: {
        ...tenant.toObject(),
        subscriptionState: { ...subState, quotaUsagePct, remainingMembers, isQuotaReached, isOverQuota }
      },
      admins,
      memberBreakdown: {
        ...mb,
        interestCount,
        messageCount
      },
      revenue: {
        verifiedSaasRevenueUsd: roundCurrency(verifiedSaasRevenueUsd),
        verifiedSaasInvoicesCount,
        monthlyCollectedUsd: roundCurrency(monthlyCollectedUsd),
        yearlyCollectedUsd: roundCurrency(yearlyCollectedUsd),
        failedSaasCount,
        verifiedB2cByCurrency: Object.values(b2cTotals)
      },
      payments,
      usageSummary: usageSummaryAgg.map((row) => ({
        eventType: row._id,
        eventsCount: row.eventsCount,
        totalQuantity: row.totalQuantity,
        lastOccurredAt: row.lastOccurredAt
      })),
      recentUsage,
      auditLogs
    });
  } catch (error) {
    return handleControllerError(res, error, 'SuperAdminTenantDetails');
  }
};

/**
 * Update Tenant Plan, Subscription Status, Quota, Suspension Toggle, or Restore Archive
 * PUT /api/super-admin/tenants/:id
 */
const updateTenantBySuperAdmin = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, code: 'INVALID_IDENTIFIER', message: 'Invalid tenant ID.' });
    }
    if (!isPlainObject(req.body)) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'Invalid request body.' });
    }

    const { isActive, plan, status, maxMembers, expiresAt, restoreArchived } = req.body;

    if (isActive !== undefined && typeof isActive !== 'boolean') {
      return res.status(400).json({ success: false, message: 'isActive must be a boolean.' });
    }
    if (plan !== undefined && !ALLOWED_SAAS_PLANS.includes(plan)) {
      return res.status(400).json({
        success: false,
        message: `plan must be one of [${ALLOWED_SAAS_PLANS.join(', ')}].`
      });
    }
    if (status !== undefined && !ALLOWED_SUB_STATUSES.includes(status)) {
      return res.status(400).json({
        success: false,
        message: `status must be one of [${ALLOWED_SUB_STATUSES.join(', ')}].`
      });
    }
    if (maxMembers !== undefined && (!Number.isFinite(Number(maxMembers)) || Number(maxMembers) <= 0)) {
      return res.status(400).json({ success: false, message: 'maxMembers must be a positive number.' });
    }

    const tenant = await Tenant.findById(req.params.id);
    if (!tenant) {
      return res.status(404).json({ success: false, message: 'Tenant agency not found.' });
    }

    if (tenant.isDeleted && restoreArchived !== true) {
      return res.status(400).json({
        success: false,
        code: 'TENANT_ARCHIVED_RESTORE_REQUIRED',
        message: 'This agency is archived. Restore it explicitly before modifying its configuration.'
      });
    }

    const prevIsActive = tenant.isActive;
    const prevWasArchived = Boolean(tenant.isDeleted);
    const prevPlan = tenant.saasSubscription?.plan;
    const prevStatus = tenant.saasSubscription?.status;
    const prevMaxMembers = tenant.saasSubscription?.maxMembers;
    const now = new Date();

    if (tenant.isDeleted && restoreArchived === true) {
      tenant.isDeleted = false;
      tenant.deletedAt = null;
      tenant.archivedBy = '';
      tenant.archiveReason = '';
      if (isActive === undefined) {
        tenant.isActive = true;
      }
    }

    if (typeof isActive === 'boolean') {
      tenant.isActive = isActive;
    }

    if (plan && PLAN_CONFIG[plan]) {
      tenant.saasSubscription.plan = plan;
      if (!tenant.saasSubscription.startedAt) {
        tenant.saasSubscription.startedAt = now;
      }
      if (maxMembers === undefined) {
        tenant.saasSubscription.maxMembers = PLAN_CONFIG[plan].defaultMaxMembers;
      }
      if (!status && plan !== 'trial') {
        tenant.saasSubscription.status = 'active';
      }
    }

    if (status) {
      tenant.saasSubscription.status = status;
      if (status === 'active' && !tenant.saasSubscription.startedAt) {
        tenant.saasSubscription.startedAt = now;
      }
    }

    if (maxMembers !== undefined) {
      tenant.saasSubscription.maxMembers = Math.floor(Number(maxMembers));
    }

    if (expiresAt !== undefined) {
      const parsedExpiry = new Date(expiresAt);
      if (Number.isNaN(parsedExpiry.getTime())) {
        return res.status(400).json({ success: false, message: 'Invalid expiresAt timestamp.' });
      }
      tenant.saasSubscription.expiresAt = parsedExpiry;
    }

    await tenant.save();

    const subState = resolveSubscriptionState(tenant, now);
    const memberUsage = await getTenantMemberUsage(tenant._id, tenant);

    if (!tenant.isActive || tenant.isDeleted || subState.isExpired || subState.effectiveStatus === 'canceled') {
      await disconnectTenantSockets(req.app?.get ? req.app.get('io') : null, tenant._id);
    }

    const actorEmail = req.superAdmin?.email || process.env.SUPER_ADMIN_EMAIL || 'super_admin';
    if (prevWasArchived && !tenant.isDeleted) {
      await recordSuperAdminAudit({
        actorEmail,
        action: 'tenant_restored',
        tenantId: tenant._id,
        summary: `Restored archived agency '${tenant.name}' (${tenant.subdomain}).`,
        metadata: { subdomain: tenant.subdomain },
        req
      });
    } else if (typeof isActive === 'boolean' && isActive !== prevIsActive) {
      await recordSuperAdminAudit({
        actorEmail,
        action: isActive ? 'tenant_reactivated' : 'tenant_suspended',
        tenantId: tenant._id,
        summary: isActive
          ? `Reactivated portal access for '${tenant.name}' (${tenant.subdomain}).`
          : `Suspended portal access for '${tenant.name}' (${tenant.subdomain}).`,
        metadata: { subdomain: tenant.subdomain, previousIsActive: prevIsActive, nextIsActive: isActive },
        req
      });
    }

    if (
      plan !== undefined ||
      status !== undefined ||
      maxMembers !== undefined ||
      expiresAt !== undefined
    ) {
      await recordSuperAdminAudit({
        actorEmail,
        action: 'tenant_subscription_updated',
        tenantId: tenant._id,
        summary: `Updated subscription settings for '${tenant.name}' (${tenant.subdomain}).`,
        metadata: {
          previous: { plan: prevPlan, status: prevStatus, maxMembers: prevMaxMembers },
          next: {
            plan: tenant.saasSubscription.plan,
            status: tenant.saasSubscription.status,
            maxMembers: tenant.saasSubscription.maxMembers,
            expiresAt: tenant.saasSubscription.expiresAt
          }
        },
        req
      });
    }

    res.json({
      success: true,
      message: memberUsage.isOverQuota
        ? `Updated ${tenant.name} (${memberUsage.currentMembers}/${memberUsage.maxMembers} members: existing members preserved; new registrations blocked until below limit).`
        : `Updated ${tenant.name} successfully.`,
      tenant: {
        ...tenant.toObject(),
        memberUsage,
        subscriptionState: {
          ...subState,
          ...memberUsage
        }
      }
    });
  } catch (error) {
    return handleControllerError(res, error, 'UpdateTenantSuperAdmin');
  }
};

/**
 * Safely Soft-Delete / Archive a Tenant Portal (never destroys Tenant, User, Payment, or Ledger rows)
 * DELETE /api/super-admin/tenants/:id
 * POST /api/super-admin/tenants/:id/archive
 */
const archiveTenantBySuperAdmin = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, code: 'INVALID_IDENTIFIER', message: 'Invalid tenant ID.' });
    }
    const body = req.body || {};
    if (!isPlainObject(body)) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'Invalid request body.' });
    }

    const tenant = await Tenant.findById(req.params.id);
    if (!tenant) {
      return res.status(404).json({ success: false, message: 'Tenant agency not found.' });
    }

    if (tenant.isDeleted) {
      return res.status(400).json({ success: false, code: 'ALREADY_ARCHIVED', message: 'Tenant is already archived.' });
    }

    const confirmSub = String(body.confirmSubdomain || '').toLowerCase().trim();
    const confirmed = body.confirmArchive === true || (confirmSub && confirmSub === String(tenant.subdomain).toLowerCase());
    if (!confirmed) {
      return res.status(400).json({
        success: false,
        code: 'ARCHIVE_CONFIRMATION_REQUIRED',
        message: `Provide confirmArchive: true or confirmSubdomain matching '${tenant.subdomain}' to archive this portal.`
      });
    }

    const reasonCheck = parseStringParam(body.reason, { field: 'reason', maxLength: 300 });
    if (!reasonCheck.ok) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: reasonCheck.message });
    }

    const now = new Date();
    const actorEmail = req.superAdmin?.email || process.env.SUPER_ADMIN_EMAIL || 'super_admin';

    tenant.isDeleted = true;
    tenant.deletedAt = now;
    tenant.isActive = false;
    tenant.archivedBy = actorEmail;
    tenant.archiveReason = reasonCheck.value || 'Archived by platform Super Admin';
    tenant.saasSubscription.status = 'canceled';
    await tenant.save();

    await disconnectTenantSockets(
      req.app?.get ? req.app.get('io') : null,
      tenant._id,
      'This matrimony portal has been archived.'
    );

    await recordSuperAdminAudit({
      actorEmail,
      action: 'tenant_archived',
      tenantId: tenant._id,
      summary: `Soft-archived agency '${tenant.name}' (${tenant.subdomain}). Member & payment records preserved.`,
      metadata: {
        subdomain: tenant.subdomain,
        reason: tenant.archiveReason,
        archivedAt: now
      },
      req
    });

    return res.json({
      success: true,
      message: `Agency '${tenant.name}' archived safely. Historical member and payment records are preserved.`,
      tenant: tenant.toObject()
    });
  } catch (error) {
    return handleControllerError(res, error, 'ArchiveTenantSuperAdmin');
  }
};

/**
 * Super Admin Workflow: Initiate a Secure Single-Use Password Reset for a Tenant Admin
 * POST /api/super-admin/tenants/:id/reset-admin-password
 */
const initiateTenantAdminPasswordReset = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, code: 'INVALID_IDENTIFIER', message: 'Invalid tenant ID.' });
    }

    const body = req.body || {};
    if (!isPlainObject(body)) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'Invalid request body.' });
    }

    const tenant = await Tenant.findById(req.params.id);
    if (!tenant) {
      return res.status(404).json({ success: false, message: 'Tenant agency not found.' });
    }

    if (tenant.isDeleted) {
      return res.status(400).json({
        success: false,
        code: 'TENANT_ARCHIVED',
        message: 'Cannot initiate password reset for an archived agency.'
      });
    }

    const adminFilter = {
      tenantId: tenant._id,
      role: 'tenant_admin',
      isDeleted: { $ne: true }
    };
    if (body.adminUserId !== undefined && body.adminUserId !== null && String(body.adminUserId).trim() !== '') {
      if (!isValidObjectId(String(body.adminUserId))) {
        return res.status(400).json({ success: false, code: 'INVALID_IDENTIFIER', message: 'Invalid adminUserId.' });
      }
      adminFilter._id = new mongoose.Types.ObjectId(String(body.adminUserId));
    }

    const targetAdmin = await User.findOne(adminFilter)
      .sort({ createdAt: 1 })
      .select('_id tenantId email personal.firstName status +security.adminResetTokenHash +security.adminResetExpires');

    if (!targetAdmin) {
      return res.status(404).json({ success: false, message: 'No tenant administrator account found for this agency.' });
    }

    if (targetAdmin.status !== 'active') {
      return res.status(400).json({
        success: false,
        code: 'ADMIN_INACTIVE',
        message: 'Cannot initiate password reset for a suspended or inactive administrator.'
      });
    }

    if (!isValidEmailAddress(targetAdmin.email)) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_ADMIN_EMAIL',
        message: 'Target tenant administrator does not have a valid email address.'
      });
    }

    const rawExpiryMins = Number(process.env.ADMIN_RESET_TOKEN_EXPIRY_MINUTES || 30);
    const expiryMinutes = Number.isFinite(rawExpiryMins)
      ? Math.max(5, Math.min(120, Math.floor(rawExpiryMins)))
      : 30;

    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const now = new Date();
    const expiresAt = new Date(now.getTime() + expiryMinutes * 60 * 1000);
    const actorEmail = req.superAdmin?.email || process.env.SUPER_ADMIN_EMAIL || 'super_admin';

    await User.updateOne(
      { _id: targetAdmin._id, tenantId: tenant._id, role: 'tenant_admin' },
      {
        $set: {
          'security.adminResetTokenHash': tokenHash,
          'security.adminResetExpires': expiresAt,
          'security.adminResetInitiatedBy': actorEmail,
          'security.adminResetInitiatedAt': now
        }
      }
    );

    const clientBase = String(process.env.CLIENT_URL || 'http://localhost:3000').replace(/\/+$/, '');
    const resetUrl = `${clientBase}/tenant/${encodeURIComponent(tenant.subdomain)}/admin?resetToken=${encodeURIComponent(rawToken)}`;
    const emailTemplate = buildAdminPasswordResetEmail({
      portalName: tenant.name || 'Matrimony Portal',
      primaryColor: tenant.branding?.colors?.primary,
      adminFirstName: targetAdmin.personal?.firstName || 'Administrator',
      initiatedBy: actorEmail,
      resetUrl,
      expiryMinutes
    });

    try {
      await sendEmail({
        to: targetAdmin.email,
        brandName: tenant.name || 'MatrimonyCloud SaaS',
        subject: emailTemplate.subject,
        text: emailTemplate.text,
        html: emailTemplate.html,
        sensitiveTokens: [rawToken]
      });
    } catch (mailErr) {
      await User.updateOne(
        { _id: targetAdmin._id, tenantId: tenant._id },
        {
          $unset: {
            'security.adminResetTokenHash': 1,
            'security.adminResetExpires': 1
          }
        }
      ).catch(() => {});

      return res.status(mailErr instanceof MailerError ? mailErr.status : 503).json({
        success: false,
        code: mailErr?.code || 'EMAIL_DELIVERY_FAILED',
        message: 'Unable to send administrator password reset email right now.'
      });
    }

    await recordSuperAdminAudit({
      actorEmail,
      action: 'tenant_admin_password_reset_initiated',
      tenantId: tenant._id,
      targetUserId: targetAdmin._id,
      summary: `Initiated password reset for '${targetAdmin.email}' (${tenant.subdomain}).`,
      metadata: {
        adminEmail: targetAdmin.email,
        expiresAt
      },
      req
    });

    // Strictly never include raw reset token or passwordHash in API response or logs
    return res.json({
      success: true,
      message: `Password reset email dispatched to ${targetAdmin.email}.`,
      targetAdmin: {
        _id: targetAdmin._id,
        email: targetAdmin.email
      },
      initiatedBy: actorEmail,
      initiatedAt: now,
      expiresAt
    });
  } catch (error) {
    return handleControllerError(res, error, 'InitiateTenantAdminPasswordReset');
  }
};

/**
 * Query Platform Usage Ledger (Tenant-isolated records, filterable by tenantId & eventType)
 * GET /api/super-admin/usage-ledger?tenantId=&eventType=&limit=
 */
const getUsageLedger = async (req, res) => {
  try {
    const { tenantId = '', eventType = '', limit = 50 } = req.query;
    const filter = {};

    if (tenantId) {
      if (!isValidObjectId(String(tenantId))) {
        return res.status(400).json({ success: false, message: 'Invalid tenantId filter.' });
      }
      filter.tenantId = new mongoose.Types.ObjectId(String(tenantId));
    }

    if (eventType) {
      if (!USAGE_EVENT_TYPES.includes(String(eventType))) {
        return res.status(400).json({ success: false, message: 'Invalid eventType filter.' });
      }
      filter.eventType = String(eventType);
    }

    const safeLimit = Math.min(200, Math.max(1, Number(limit) || 50));

    const [entries, summaryAgg] = await Promise.all([
      UsageLedger.find(filter)
        .populate('tenantId', 'name subdomain isActive isDeleted')
        .sort({ occurredAt: -1 })
        .limit(safeLimit)
        .lean(),
      UsageLedger.aggregate([
        { $match: filter },
        {
          $group: {
            _id: '$eventType',
            eventsCount: { $sum: 1 },
            totalQuantity: { $sum: '$quantity' },
            lastOccurredAt: { $max: '$occurredAt' }
          }
        },
        { $sort: { eventsCount: -1 } }
      ])
    ]);

    res.json({
      success: true,
      total: entries.length,
      eventTypes: USAGE_EVENT_TYPES,
      summary: summaryAgg.map((row) => ({
        eventType: row._id,
        eventsCount: row.eventsCount,
        totalQuantity: row.totalQuantity,
        lastOccurredAt: row.lastOccurredAt
      })),
      entries
    });
  } catch (error) {
    return handleControllerError(res, error, 'SuperAdminUsageLedger');
  }
};

/**
 * Query Super Admin Audit Logs (paginated & filterable by tenantId, action, date range)
 * GET /api/super-admin/audit-logs
 */
const getAuditLogs = async (req, res) => {
  try {
    const pageCheck = parseBoundedInt(req.query.page, { field: 'page', defaultValue: 1, min: 1, max: 10000 });
    const limitCheck = parseBoundedInt(req.query.limit, { field: 'limit', defaultValue: 25, min: 1, max: 100 });
    if (!pageCheck.ok) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: pageCheck.message });
    }
    if (!limitCheck.ok) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: limitCheck.message });
    }

    const { tenantId = '', action = '', startDate = '', endDate = '' } = req.query;
    const filter = {};

    if (tenantId) {
      if (!isValidObjectId(String(tenantId))) {
        return res.status(400).json({ success: false, code: 'INVALID_IDENTIFIER', message: 'Invalid tenantId filter.' });
      }
      filter.tenantId = new mongoose.Types.ObjectId(String(tenantId));
    }

    if (action) {
      if (!AUDIT_ACTIONS.includes(String(action))) {
        return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'Invalid audit action filter.' });
      }
      filter.action = String(action);
    }

    const dateRange = parseDateRange(startDate, endDate);
    if (!dateRange.ok) {
      return res.status(400).json({ success: false, code: 'INVALID_DATE_RANGE', message: dateRange.message });
    }
    if (dateRange.startDate || dateRange.endDate) {
      filter.createdAt = {};
      if (dateRange.startDate) filter.createdAt.$gte = dateRange.startDate;
      if (dateRange.endDate) filter.createdAt.$lte = dateRange.endDate;
    }

    const page = pageCheck.value;
    const limit = limitCheck.value;
    const skip = (page - 1) * limit;

    const [total, logs] = await Promise.all([
      SuperAdminAuditLog.countDocuments(filter),
      SuperAdminAuditLog.find(filter)
        .populate('tenantId', 'name subdomain isActive isDeleted')
        .populate('targetUserId', 'email role')
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
        .lean()
    ]);

    return res.json({
      success: true,
      actions: AUDIT_ACTIONS,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(total / limit))
      },
      logs
    });
  } catch (error) {
    return handleControllerError(res, error, 'SuperAdminAuditLogs');
  }
};

/**
 * Operational monitoring for scheduled background maintenance jobs
 * GET /api/super-admin/jobs
 */
const getBackgroundJobsStatus = async (req, res) => {
  try {
    const status = await getSchedulerStatus();
    res.json({
      success: true,
      ...status
    });
  } catch (error) {
    return handleControllerError(res, error, 'SuperAdminJobsStatus');
  }
};

module.exports = {
  protectSuperAdmin,
  loginSuperAdmin,
  getPlatformOverview,
  getB2bPaymentLedger,
  getTenantDetailsBySuperAdmin,
  updateTenantBySuperAdmin,
  archiveTenantBySuperAdmin,
  initiateTenantAdminPasswordReset,
  getUsageLedger,
  getAuditLogs,
  getBackgroundJobsStatus,
  recordSuperAdminAudit
};
