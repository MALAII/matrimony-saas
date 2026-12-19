const crypto = require('crypto');
const Tenant = require('../models/Tenant');
const User = require('../models/User');
const Payment = require('../models/Payment');
const Report = require('../models/Report');
const SuperAdminAuditLog = require('../models/SuperAdminAuditLog');
const { createAndEmitNotification } = require('./notificationController');
const { disconnectUserSockets } = require('../utils/socketSession');
const { recordUsageEvent, resolveSubscriptionState } = require('../utils/usageLedger');
const { sendEmail } = require('../utils/mailer');
const {
  buildAgencyWelcomeEmail,
  buildKycStatusEmail,
  buildPaymentReceiptEmail
} = require('../utils/emailTemplates');
const { SAAS_PLAN_CONFIG } = require('../utils/saasPlans');
const { COUNTABLE_MEMBER_FILTER, getTenantMemberUsage } = require('../utils/memberQuota');
const {
  escapeRegex,
  isValidObjectId,
  parseStringParam,
  parseBoundedInt,
  isPlainObject,
  handleControllerError
} = require('../utils/inputValidation');
const { assertTenantAvailable } = require('../middlewares/tenantResolver');
const { isUserActive } = require('../middlewares/auth');
const { getJwtSecret } = require('../config/securityConfig');
const { validateAgencySubdomain } = require('../utils/subdomain');
const {
  createGatewayOrder,
  signSandboxConfirmToken,
  verifyGatewayAuthorization
} = require('../utils/paymentGateway');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const resolveMembershipPlans = (tenant) => {
  if (tenant?.membershipPlans && tenant.membershipPlans.length > 0) {
    return tenant.membershipPlans;
  }
  return Tenant.DEFAULT_MEMBERSHIP_PLANS;
};

/**
 * Register a new Tenant (Agency / Matchmaker company onboarding)
 * POST /api/tenants/onboard
 */
const onboardTenant = async (req, res) => {
  try {
    if (!isPlainObject(req.body)) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'Invalid JSON request payload.' });
    }

    const forbiddenKeys = ['tenantId', '_id', 'isActive', 'saasSubscription', 'quotaVersion', 'role', 'maintenanceAlerts'];
    if (forbiddenKeys.some((key) => req.body[key] !== undefined)) {
      return res.status(400).json({
        success: false,
        code: 'FORBIDDEN_ONBOARDING_FIELDS',
        message: 'Server-controlled tenant fields cannot be supplied during onboarding.'
      });
    }

    const { 
      companyName, 
      subdomain, 
      adminEmail, 
      adminPhone, 
      adminPassword, 
      adminFirstName, 
      adminLastName,
      brandColors,
      tagline
    } = req.body;

    if (!companyName || !subdomain || !adminEmail || !adminPassword) {
      return res.status(400).json({ 
        success: false, 
        message: 'Please provide companyName, subdomain, adminEmail, and adminPassword.' 
      });
    }

    if (
      typeof companyName !== 'string' ||
      typeof subdomain !== 'string' ||
      typeof adminEmail !== 'string' ||
      typeof adminPassword !== 'string'
    ) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'Invalid input field types.' });
    }

    const cleanCompanyName = companyName.trim();
    const subdomainCheck = validateAgencySubdomain(subdomain);
    if (!subdomainCheck.ok) {
      return res.status(400).json({
        success: false,
        code: subdomainCheck.code,
        message: subdomainCheck.message
      });
    }
    const cleanSubdomain = subdomainCheck.subdomain;
    const cleanAdminEmail = adminEmail.toLowerCase().trim();

    if (cleanCompanyName.length < 2 || cleanCompanyName.length > 100) {
      return res.status(400).json({ success: false, message: 'companyName must be between 2 and 100 characters.' });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanAdminEmail) || cleanAdminEmail.length > 120) {
      return res.status(400).json({ success: false, message: 'Please provide a valid adminEmail address.' });
    }
    if (adminPassword.length < 6 || adminPassword.length > 128) {
      return res.status(400).json({ success: false, message: 'adminPassword must be between 6 and 128 characters.' });
    }
    if (brandColors !== undefined && !isPlainObject(brandColors)) {
      return res.status(400).json({ success: false, message: 'brandColors must be an object.' });
    }
    const phoneCheck = parseStringParam(adminPhone, { field: 'adminPhone', maxLength: 25 });
    if (!phoneCheck.ok) {
      return res.status(400).json({ success: false, message: phoneCheck.message });
    }
    const taglineCheck = parseStringParam(tagline, { field: 'tagline', maxLength: 160 });
    if (!taglineCheck.ok) {
      return res.status(400).json({ success: false, message: taglineCheck.message });
    }

    // Check if subdomain already exists
    const existingTenant = await Tenant.findOne({ subdomain: cleanSubdomain });
    if (existingTenant) {
      return res.status(400).json({ 
        success: false, 
        message: `Subdomain '${cleanSubdomain}' is already taken. Please choose another one.` 
      });
    }

    // Create the Tenant document (always enforce server-side trial plan & member quota)
    const tenant = await Tenant.create({
      name: cleanCompanyName,
      subdomain: cleanSubdomain,
      contact: {
        email: cleanAdminEmail,
        phone: phoneCheck.value
      },
      branding: {
        colors: brandColors || { primary: '#E11D48', secondary: '#4F46E5', accent: '#F59E0B' },
        tagline: taglineCheck.value || 'Find Your Perfect Life Partner'
      },
      saasSubscription: {
        plan: 'trial',
        status: 'trialing',
        maxMembers: SAAS_PLAN_CONFIG.trial.defaultMaxMembers
      }
    });

    // Hash admin password
    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(adminPassword, salt);

    // Create Tenant Admin User
    const adminUser = await User.create({
      tenantId: tenant._id,
      email: adminEmail.toLowerCase().trim(),
      phone: adminPhone || '0000000000',
      passwordHash,
      role: 'tenant_admin',
      profileFor: 'self',
      personal: {
        firstName: adminFirstName || 'Admin',
        lastName: adminLastName || companyName,
        gender: 'other',
        dob: new Date('1990-01-01')
      },
      religious: { religion: 'All' },
      verification: {
        isEmailVerified: true,
        isPhoneVerified: true
      }
    });

    // Generate JWT
    const token = jwt.sign(
      { id: adminUser._id, tenantId: tenant._id, role: adminUser.role },
      getJwtSecret(),
      { expiresIn: process.env.JWT_EXPIRES_IN || '7d' }
    );

    await recordUsageEvent({
      tenantId: tenant._id,
      eventType: 'agency_onboarded',
      quantity: 1,
      unit: 'count',
      referenceId: `tenant:${tenant._id}`,
      actorUserId: adminUser._id,
      metadata: {
        subdomain: tenant.subdomain,
        plan: tenant.saasSubscription?.plan || 'trial'
      }
    });

    const portalUrl = `http://${tenant.subdomain}.localhost:3000`;
    const agencyEmail = buildAgencyWelcomeEmail({
      companyName: tenant.name,
      subdomain: tenant.subdomain,
      portalUrl,
      planName: tenant.saasSubscription?.plan || 'trial',
      maxMembers: tenant.saasSubscription?.maxMembers || SAAS_PLAN_CONFIG.trial.defaultMaxMembers
    });
    sendEmail({
      to: cleanAdminEmail,
      brandName: 'MatrimonyCloud SaaS',
      subject: agencyEmail.subject,
      text: agencyEmail.text,
      html: agencyEmail.html
    }).catch((err) => console.error('[Agency Welcome Email Error]:', err.code || err.message));

    res.status(201).json({
      success: true,
      message: 'Matrimony tenant agency successfully onboarded!',
      tenant: {
        id: tenant._id,
        name: tenant.name,
        subdomain: tenant.subdomain,
        portalUrl: `http://${tenant.subdomain}.localhost:3000`,
        branding: tenant.branding,
        saasSubscription: tenant.saasSubscription
      },
      adminToken: token
    });
  } catch (error) {
    return handleControllerError(res, error, 'OnboardTenant');
  }
};

/**
 * Get Tenant Public Branding & Configuration (for frontend white-label rendering)
 * GET /api/tenants/config/:subdomain
 */
const getTenantConfig = async (req, res) => {
  try {
    const key = decodeURIComponent(req.params.subdomain || '')
      .toLowerCase()
      .trim()
      .replace(/^www\./, '');

    if (!key) {
      return res.status(400).json({ success: false, message: 'Subdomain or domain is required.' });
    }

    const tenant = await Tenant.findOne({
      $or: [{ subdomain: key }, { customDomain: key }]
    }).select('name subdomain customDomain branding contact saasSubscription config membershipPlans isActive');

    if (!tenant) {
      return res.status(404).json({ success: false, message: 'Matrimony portal not found.' });
    }

    const check = assertTenantAvailable(tenant, { allowExpired: false, allowGrace: true });
    if (!check.ok) {
      return res.status(check.status).json({
        success: false,
        code: check.code,
        message: check.message,
        portalName: tenant.name,
        subdomain: tenant.subdomain,
        subscriptionState: {
          plan: check.subscriptionState?.plan || tenant.saasSubscription?.plan || 'trial',
          effectiveStatus: check.subscriptionState?.effectiveStatus || (tenant.isActive ? 'expired' : 'suspended'),
          isExpired: Boolean(check.subscriptionState?.isExpired),
          inGracePeriod: Boolean(check.subscriptionState?.inGracePeriod),
          gracePeriodDays: check.subscriptionState?.gracePeriodDays ?? 0,
          startedAt: check.subscriptionState?.startedAt || null,
          expiresAt: check.subscriptionState?.expiresAt || null,
          graceEndsAt: check.subscriptionState?.graceEndsAt || null,
          isActive: Boolean(tenant.isActive)
        }
      });
    }

    const tenantObj = tenant.toObject();
    delete tenantObj.isActive;
    tenantObj.membershipPlans = resolveMembershipPlans(tenantObj);
    tenantObj.subscriptionState = check.subscriptionState;
    const memberUsage = await getTenantMemberUsage(tenant._id, tenant);
    tenantObj.quotaReached = memberUsage.isQuotaReached;

    res.json({
      success: true,
      tenant: tenantObj
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Update Tenant Branding & Custom Domain (Tenant Admin only)
 * PUT /api/tenants/branding
 */
const updateTenantBranding = async (req, res) => {
  try {
    if (!isPlainObject(req.body)) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'Invalid request body.' });
    }
    const { branding, contact, config, customDomain } = req.body;
    const tenant = await Tenant.findById(req.tenantId);

    if (!tenant) {
      return res.status(404).json({ success: false, message: 'Tenant not found.' });
    }

    if (customDomain !== undefined) {
      const domCheck = parseStringParam(customDomain, { field: 'customDomain', maxLength: 120 });
      if (!domCheck.ok) {
        return res.status(400).json({ success: false, message: domCheck.message });
      }
      const cleanedDomain = domCheck.value
        .toLowerCase()
        .replace(/^https?:\/\//, '')
        .replace(/^www\./, '')
        .split('/')[0];

      if (cleanedDomain) {
        const conflict = await Tenant.findOne({
          _id: { $ne: tenant._id },
          customDomain: cleanedDomain
        });
        if (conflict) {
          return res.status(400).json({
            success: false,
            message: `Custom domain '${cleanedDomain}' is already claimed by another portal.`
          });
        }
        tenant.customDomain = cleanedDomain;
      } else {
        tenant.customDomain = undefined;
      }
    }

    if (branding !== undefined) {
      if (!isPlainObject(branding)) {
        return res.status(400).json({ success: false, message: 'branding must be an object.' });
      }
      const existingBranding = tenant.branding?.toObject ? tenant.branding.toObject() : (tenant.branding || {});
      const existingColors = existingBranding.colors || {};
      const nextColors = { ...existingColors };
      if (branding.colors !== undefined) {
        if (!isPlainObject(branding.colors)) {
          return res.status(400).json({ success: false, message: 'branding.colors must be an object.' });
        }
        for (const cKey of ['primary', 'secondary', 'accent']) {
          if (branding.colors[cKey] !== undefined) {
            const cc = parseStringParam(branding.colors[cKey], { field: `colors.${cKey}`, maxLength: 30 });
            if (!cc.ok) return res.status(400).json({ success: false, message: cc.message });
            if (cc.value) nextColors[cKey] = cc.value;
          }
        }
      }
      const nextBranding = { ...existingBranding, colors: nextColors };
      for (const [bKey, maxLen] of [['tagline', 200], ['logoUrl', 300], ['faviconUrl', 300], ['bannerUrl', 300]]) {
        if (branding[bKey] !== undefined) {
          const bc = parseStringParam(branding[bKey], { field: `branding.${bKey}`, maxLength: maxLen });
          if (!bc.ok) return res.status(400).json({ success: false, message: bc.message });
          nextBranding[bKey] = bc.value;
        }
      }
      tenant.branding = nextBranding;
    }

    if (contact !== undefined) {
      if (!isPlainObject(contact)) {
        return res.status(400).json({ success: false, message: 'contact must be an object.' });
      }
      const existingContact = tenant.contact?.toObject ? tenant.contact.toObject() : (tenant.contact || {});
      const nextContact = { ...existingContact };
      for (const [cKey, maxLen] of [['email', 120], ['phone', 30], ['supportAddress', 250]]) {
        if (contact[cKey] !== undefined) {
          const cc = parseStringParam(contact[cKey], { field: `contact.${cKey}`, maxLength: maxLen, required: cKey === 'email' });
          if (!cc.ok) return res.status(400).json({ success: false, message: cc.message });
          nextContact[cKey] = cc.value;
        }
      }
      tenant.contact = nextContact;
    }

    if (config !== undefined) {
      if (!isPlainObject(config)) {
        return res.status(400).json({ success: false, message: 'config must be an object.' });
      }
      const existingConfig = tenant.config?.toObject ? tenant.config.toObject() : (tenant.config || {});
      const nextConfig = { ...existingConfig };
      if (config.currency !== undefined) {
        const cur = parseStringParam(config.currency, { field: 'config.currency', maxLength: 10 });
        if (!cur.ok) return res.status(400).json({ success: false, message: cur.message });
        if (cur.value) nextConfig.currency = cur.value.toUpperCase();
      }
      if (config.requireIdVerification !== undefined) {
        nextConfig.requireIdVerification = Boolean(config.requireIdVerification);
      }
      if (config.paymentGateway !== undefined) {
        if (!isPlainObject(config.paymentGateway)) {
          return res.status(400).json({ success: false, message: 'config.paymentGateway must be an object.' });
        }
        const existingGw = existingConfig.paymentGateway || {};
        const nextGw = { ...existingGw };
        if (config.paymentGateway.provider !== undefined) {
          if (typeof config.paymentGateway.provider !== 'string' || !['razorpay', 'stripe', 'none'].includes(config.paymentGateway.provider)) {
            return res.status(400).json({ success: false, message: "paymentGateway.provider must be 'razorpay', 'stripe', or 'none'." });
          }
          nextGw.provider = config.paymentGateway.provider;
        }
        if (config.paymentGateway.accountId !== undefined) {
          const ac = parseStringParam(config.paymentGateway.accountId, { field: 'paymentGateway.accountId', maxLength: 100 });
          if (!ac.ok) return res.status(400).json({ success: false, message: ac.message });
          nextGw.accountId = ac.value;
        }
        nextConfig.paymentGateway = nextGw;
      }
      tenant.config = nextConfig;
    }

    await tenant.save();

    res.json({
      success: true,
      message: 'Portal branding & domain updated successfully.',
      branding: tenant.branding,
      customDomain: tenant.customDomain || ''
    });
  } catch (error) {
    return handleControllerError(res, error, 'UpdateTenantBranding');
  }
};

/**
 * Update B2C Membership Plans (Tenant Admin only)
 * PUT /api/tenants/plans
 */
const updateTenantPlans = async (req, res) => {
  try {
    if (!isPlainObject(req.body)) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'Invalid request body.' });
    }
    const { membershipPlans } = req.body;
    if (!Array.isArray(membershipPlans) || membershipPlans.length === 0 || membershipPlans.length > 10) {
      return res.status(400).json({ success: false, message: 'Provide a valid list of 1-10 membership plans.' });
    }

    for (const p of membershipPlans) {
      if (!isPlainObject(p) || !['silver', 'gold', 'platinum'].includes(p.planType)) {
        return res.status(400).json({ success: false, message: "Each plan must specify planType 'silver', 'gold', or 'platinum'." });
      }
    }

    const tenant = await Tenant.findById(req.tenantId);
    if (!tenant) {
      return res.status(404).json({ success: false, message: 'Tenant not found.' });
    }

    tenant.membershipPlans = membershipPlans.map((p) => ({
      planType: p.planType,
      name: String(p.name || p.planType).trim().slice(0, 60),
      price: Math.max(0, Number(p.price) || 0),
      durationDays: Math.max(1, Number(p.durationDays) || 30),
      contactLimit: Math.max(1, Number(p.contactLimit) || 10),
      features: Array.isArray(p.features)
        ? p.features.slice(0, 15).map((f) => String(f).trim().slice(0, 120)).filter(Boolean)
        : [],
      isPopular: Boolean(p.isPopular)
    }));

    await tenant.save();

    res.json({
      success: true,
      message: 'B2C membership plans updated successfully.',
      membershipPlans: tenant.membershipPlans
    });
  } catch (error) {
    return handleControllerError(res, error, 'UpdateTenantPlans');
  }
};

/**
 * Get Agency Admin Metrics & Statistics
 * GET /api/tenants/admin/stats
 */
const getTenantStats = async (req, res) => {
  try {
    const tenantId = req.tenantId;

    const [totalMembers, bridesCount, groomsCount, verifiedCount, pendingKycCount, openReportsCount, revenueAgg, recentPayments] =
      await Promise.all([
        User.countDocuments({ tenantId, ...COUNTABLE_MEMBER_FILTER }),
        User.countDocuments({ tenantId, ...COUNTABLE_MEMBER_FILTER, 'personal.gender': 'female' }),
        User.countDocuments({ tenantId, ...COUNTABLE_MEMBER_FILTER, 'personal.gender': 'male' }),
        User.countDocuments({ tenantId, ...COUNTABLE_MEMBER_FILTER, 'verification.verificationBadge': true }),
        User.countDocuments({ tenantId, ...COUNTABLE_MEMBER_FILTER, 'verification.kycStatus': 'pending' }),
        Report.countDocuments({ tenantId, status: 'open' }),
        Payment.aggregate([
          { $match: { tenantId, status: 'paid', billingScope: { $ne: 'b2b_saas' } } },
          { $group: { _id: null, total: { $sum: '$amount' }, count: { $sum: 1 } } }
        ]),
        Payment.find({ tenantId, status: 'paid', billingScope: { $ne: 'b2b_saas' } })
          .populate('userId', 'personal.firstName personal.lastName email')
          .sort({ createdAt: -1 })
          .limit(10)
      ]);

    const tenant = await Tenant.findById(tenantId).select(
      'name subdomain customDomain branding contact saasSubscription config membershipPlans isActive createdAt'
    );
    const tenantObj = tenant.toObject();
    tenantObj.membershipPlans = resolveMembershipPlans(tenantObj);
    const subscriptionState = resolveSubscriptionState(tenant);
    const maxMembers = subscriptionState.maxMembers;
    const remainingMembers = Math.max(0, maxMembers - totalMembers);
    const isQuotaReached = totalMembers >= maxMembers;
    const isOverQuota = totalMembers > maxMembers;
    const quotaUsagePct = maxMembers > 0 ? Math.min(100, Math.round((totalMembers / maxMembers) * 100)) : 100;
    tenantObj.subscriptionState = {
      ...subscriptionState,
      quotaUsagePct,
      remainingMembers,
      isQuotaReached,
      isOverQuota
    };

    res.json({
      success: true,
      stats: {
        totalMembers,
        bridesCount,
        groomsCount,
        verifiedCount,
        pendingKycCount,
        openReportsCount,
        b2cRevenue: revenueAgg[0]?.total || 0,
        b2cOrdersCount: revenueAgg[0]?.count || 0,
        recentPayments,
        maxMembers,
        remainingMembers,
        isQuotaReached,
        isOverQuota,
        quotaUsagePct,
        saasPlan: subscriptionState.plan,
        saasStatus: subscriptionState.effectiveStatus,
        subscriptionState: tenantObj.subscriptionState,
        tenant: tenantObj
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Get Agency Member List (with search & filters)
 * GET /api/tenants/admin/members
 */
const getTenantMembers = async (req, res) => {
  try {
    const { status, gender, search, page = 1, limit = 100 } = req.query;

    const statusCheck = parseStringParam(status, { field: 'status', maxLength: 30 });
    if (!statusCheck.ok || (statusCheck.value && !['active', 'pending_approval', 'suspended', 'deactivated'].includes(statusCheck.value))) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'Invalid member status filter.' });
    }

    const genderCheck = parseStringParam(gender, { field: 'gender', maxLength: 20 });
    if (!genderCheck.ok || (genderCheck.value && !['male', 'female', 'other'].includes(genderCheck.value))) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'Invalid gender filter.' });
    }

    const searchCheck = parseStringParam(search, { field: 'search', maxLength: 80 });
    if (!searchCheck.ok) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: searchCheck.message });
    }

    const pageCheck = parseBoundedInt(page, { defaultValue: 1, min: 1, max: 1000, field: 'page' });
    if (!pageCheck.ok) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: pageCheck.message });
    }
    const limitCheck = parseBoundedInt(limit, { defaultValue: 100, min: 1, max: 200, field: 'limit' });
    if (!limitCheck.ok) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: limitCheck.message });
    }

    const query = { tenantId: req.tenantId, ...COUNTABLE_MEMBER_FILTER };

    if (statusCheck.value) query.status = statusCheck.value;
    if (genderCheck.value) query['personal.gender'] = genderCheck.value;
    if (searchCheck.value) {
      const safeRegex = new RegExp(escapeRegex(searchCheck.value), 'i');
      query.$or = [
        { 'personal.firstName': safeRegex },
        { 'personal.lastName': safeRegex },
        { email: safeRegex },
        { phone: safeRegex }
      ];
    }

    const skip = (pageCheck.value - 1) * limitCheck.value;
    const [members, totalCount] = await Promise.all([
      User.find(query)
        .select('personal email phone role status verification membership createdAt photos')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limitCheck.value),
      User.countDocuments(query)
    ]);

    res.json({
      success: true,
      total: totalCount,
      page: pageCheck.value,
      limit: limitCheck.value,
      totalPages: Math.ceil(totalCount / limitCheck.value),
      members
    });
  } catch (error) {
    return handleControllerError(res, error, 'GetTenantMembers');
  }
};

/**
 * Update Member Moderation Status (Activate, Suspend, Toggle Verified Badge, Review KYC)
 * PUT /api/tenants/admin/members/:id/status
 */
const updateMemberStatus = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, code: 'INVALID_IDENTIFIER', message: 'Invalid member ID.' });
    }
    if (!isPlainObject(req.body)) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'Invalid request body.' });
    }

    const { status, verificationBadge, kycStatus, kycNotes } = req.body;
    const allowedStatuses = ['active', 'pending_approval', 'suspended', 'deactivated'];

    if (status !== undefined && (typeof status !== 'string' || !allowedStatuses.includes(status))) {
      return res.status(400).json({
        success: false,
        message: "Status must be one of 'active', 'pending_approval', 'suspended', or 'deactivated'."
      });
    }
    if (kycStatus !== undefined && (typeof kycStatus !== 'string' || !['approved', 'rejected', 'pending'].includes(kycStatus))) {
      return res.status(400).json({
        success: false,
        message: "kycStatus must be 'pending', 'approved', or 'rejected'."
      });
    }
    const notesCheck = parseStringParam(kycNotes, { field: 'kycNotes', maxLength: 500 });
    if (!notesCheck.ok) {
      return res.status(400).json({ success: false, message: notesCheck.message });
    }

    const member = await User.findOne({ _id: req.params.id, tenantId: req.tenantId });

    if (!member) {
      return res.status(404).json({ success: false, message: 'Member not found on this matrimony portal.' });
    }

    if (status && status !== 'active' && String(member._id) === String(req.user._id)) {
      return res.status(400).json({
        success: false,
        message: 'You cannot suspend or deactivate your own administrator account.'
      });
    }

    if (status) member.status = status;
    if (verificationBadge !== undefined) {
      member.verification.verificationBadge = Boolean(verificationBadge);
      member.verification.isGovtIdVerified = Boolean(verificationBadge);
    }
    if (kycStatus && ['approved', 'rejected', 'pending'].includes(kycStatus)) {
      member.verification.kycStatus = kycStatus;
      if (kycStatus === 'approved') {
        member.verification.verificationBadge = true;
        member.verification.isGovtIdVerified = true;
        member.verification.kycNotes = kycNotes || 'ID Document Verified by Agency Admin';
      } else if (kycStatus === 'rejected') {
        member.verification.verificationBadge = false;
        member.verification.isGovtIdVerified = false;
        member.verification.kycNotes = kycNotes || 'Document unclear or mismatched. Please re-upload.';
      }
    }

    await member.save();

    if (member.status !== 'active') {
      await disconnectUserSockets(
        req.app.get('io'),
        req.tenantId,
        member._id,
        'Your account was suspended or deactivated. Please contact support.'
      );
    }

    if (kycStatus && ['approved', 'rejected'].includes(kycStatus)) {
      await createAndEmitNotification(req.app, {
        tenantId: req.tenantId,
        userId: member._id,
        type: 'kyc_reviewed',
        title: kycStatus === 'approved' ? 'KYC Verified!' : 'KYC Needs Attention',
        message:
          kycStatus === 'approved'
            ? 'Your Government ID was approved. Your profile now displays the Verified badge.'
            : member.verification.kycNotes,
        link: '/profile/edit'
      });

      if (member.email) {
        const portalName = req.tenant?.name || 'Matrimony Portal';
        const kycTemplate = buildKycStatusEmail({
          portalName,
          primaryColor: req.tenant?.branding?.colors?.primary,
          firstName: member.personal?.firstName || 'Member',
          approved: kycStatus === 'approved',
          notes: member.verification.kycNotes || ''
        });
        sendEmail({
          to: member.email,
          brandName: portalName,
          subject: kycTemplate.subject,
          text: kycTemplate.text,
          html: kycTemplate.html
        }).catch((err) => console.error('[KYC Email Error]:', err.code || err.message));
      }
    }

    res.json({
      success: true,
      message: 'Member moderation status updated successfully.',
      member
    });
  } catch (error) {
    return handleControllerError(res, error, 'UpdateMemberStatus');
  }
};

/**
 * Get Safety Reports Queue for Agency Admin
 * GET /api/tenants/admin/reports
 */
const getTenantReports = async (req, res) => {
  try {
    const reports = await Report.find({ tenantId: req.tenantId })
      .populate('reporterId', 'personal.firstName personal.lastName email')
      .populate('reportedUserId', 'personal.firstName personal.lastName email status')
      .sort({ createdAt: -1 })
      .limit(50);

    res.json({
      success: true,
      total: reports.length,
      reports
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Resolve or Dismiss a Safety Report (optionally suspending reported member)
 * PUT /api/tenants/admin/reports/:id
 */
const resolveTenantReport = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, code: 'INVALID_IDENTIFIER', message: 'Invalid report ID.' });
    }
    if (!isPlainObject(req.body)) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'Invalid request body.' });
    }

    const { status = 'resolved', adminNote = '', suspendUser = false } = req.body;
    if (typeof status !== 'string' || !['resolved', 'dismissed'].includes(status)) {
      return res.status(400).json({ success: false, message: "Status must be 'resolved' or 'dismissed'." });
    }
    const noteCheck = parseStringParam(adminNote, { field: 'adminNote', maxLength: 1000 });
    if (!noteCheck.ok) {
      return res.status(400).json({ success: false, message: noteCheck.message });
    }

    const report = await Report.findOne({ _id: req.params.id, tenantId: req.tenantId });
    if (!report) {
      return res.status(404).json({ success: false, message: 'Safety report not found.' });
    }

    report.status = status;
    report.adminNote = noteCheck.value;
    await report.save();

    if (suspendUser && report.reportedUserId) {
      await User.updateOne(
        { _id: report.reportedUserId, tenantId: req.tenantId },
        { $set: { status: 'suspended' } }
      );
      await disconnectUserSockets(
        req.app.get('io'),
        req.tenantId,
        report.reportedUserId,
        'Your account was suspended by an administrator.'
      );
    }

    res.json({
      success: true,
      message: suspendUser ? 'Report resolved and reported member suspended.' : `Report marked as ${status}.`,
      report
    });
  } catch (error) {
    return handleControllerError(res, error, 'ResolveTenantReport');
  }
};

/**
 * Idempotently fulfill a B2B SaaS agency subscription Payment
 */
const fulfillSaasSubscriptionPayment = async (paymentId, paymentMeta = {}) => {
  const paidAt = new Date();
  const receiptNumber = `SAAS-${paidAt.getFullYear()}${String(paidAt.getMonth() + 1).padStart(2, '0')}-${String(
    paymentId
  )
    .slice(-6)
    .toUpperCase()}`;

  const updateFields = {
    status: 'paid',
    paidAt,
    receiptNumber
  };
  if (paymentMeta.gatewayPaymentId) {
    updateFields.gatewayPaymentId = paymentMeta.gatewayPaymentId;
    updateFields.transactionRef = paymentMeta.gatewayPaymentId;
  }
  if (paymentMeta.provider) {
    updateFields.provider = paymentMeta.provider;
  }

  const updatedPayment = await Payment.findOneAndUpdate(
    { _id: paymentId, status: { $nin: ['paid', 'refunded'] } },
    { $set: updateFields },
    { new: true }
  );

  if (!updatedPayment) {
    const existing = await Payment.findById(paymentId);
    const tenant = existing ? await Tenant.findById(existing.tenantId) : null;
    return { alreadyProcessed: true, payment: existing, tenant };
  }

  const planMeta = SAAS_PLAN_CONFIG[updatedPayment.saasPlan] || SAAS_PLAN_CONFIG.starter;
  const tenantDoc = await Tenant.findById(updatedPayment.tenantId);
  const now = new Date();

  if (!tenantDoc || !tenantDoc.isActive) {
    await recordUsageEvent({
      tenantId: updatedPayment.tenantId,
      eventType: 'saas_subscription_paid',
      quantity: updatedPayment.amount,
      unit: updatedPayment.currency || 'USD',
      referenceId: `payment:${updatedPayment._id}`,
      actorUserId: updatedPayment.userId,
      metadata: {
        saasPlan: updatedPayment.saasPlan,
        billingCycle: updatedPayment.billingCycle,
        durationDays: updatedPayment.durationDays,
        receiptNumber: updatedPayment.receiptNumber,
        tenantSuspended: Boolean(tenantDoc && !tenantDoc.isActive)
      },
      occurredAt: updatedPayment.paidAt || now
    });
    return { alreadyProcessed: false, payment: updatedPayment, tenant: tenantDoc || null };
  }

  const prevStatus = tenantDoc.saasSubscription?.status;
  const isResumableWindow =
    ['active', 'trialing', 'past_due'].includes(prevStatus) &&
    tenantDoc.saasSubscription?.expiresAt &&
    new Date(tenantDoc.saasSubscription.expiresAt) > now;
  const baseDate = isResumableWindow ? new Date(tenantDoc.saasSubscription.expiresAt) : now;
  const newExpiry = new Date(baseDate.getTime() + updatedPayment.durationDays * 24 * 60 * 60 * 1000);

  const updateSubFields = {
    'saasSubscription.plan': updatedPayment.saasPlan,
    'saasSubscription.status': 'active',
    'saasSubscription.maxMembers': planMeta.defaultMaxMembers,
    'saasSubscription.billingCycle': updatedPayment.billingCycle || 'monthly',
    'saasSubscription.expiresAt': newExpiry
  };
  if (
    !tenantDoc?.saasSubscription?.startedAt ||
    ['trialing', 'expired', 'canceled'].includes(prevStatus) ||
    !tenantDoc?.saasSubscription?.expiresAt ||
    new Date(tenantDoc.saasSubscription.expiresAt) <= now
  ) {
    updateSubFields['saasSubscription.startedAt'] = now;
  }

  const updatedTenant = await Tenant.findByIdAndUpdate(
    updatedPayment.tenantId,
    { $set: updateSubFields },
    { new: true }
  );

  await recordUsageEvent({
    tenantId: updatedPayment.tenantId,
    eventType: 'saas_subscription_paid',
    quantity: updatedPayment.amount,
    unit: updatedPayment.currency || 'USD',
    referenceId: `payment:${updatedPayment._id}`,
    actorUserId: updatedPayment.userId,
    metadata: {
      saasPlan: updatedPayment.saasPlan,
      billingCycle: updatedPayment.billingCycle,
      durationDays: updatedPayment.durationDays,
      receiptNumber: updatedPayment.receiptNumber
    },
    occurredAt: updatedPayment.paidAt || now
  });

  if (updatedTenant?.contact?.email) {
    const saasReceipt = buildPaymentReceiptEmail({
      portalName: 'MatrimonyCloud SaaS',
      primaryColor: updatedTenant.branding?.colors?.primary,
      recipientName: updatedTenant.name || 'Agency Partner',
      subject: `Agency Subscription Active: ${planMeta.name} (${receiptNumber})`,
      heading: 'Agency SaaS Subscription Receipt',
      intro: `Your platform subscription for ${updatedTenant.name} has been activated on the ${planMeta.name} plan (${updatedPayment.billingCycle}).`,
      detailRows: [
        { label: 'Agency', value: updatedTenant.name },
        { label: 'SaaS Plan', value: `${planMeta.name} (${updatedPayment.billingCycle})` },
        { label: 'Amount Paid', value: `${updatedPayment.currency || 'USD'} ${updatedPayment.amount}` },
        { label: 'Member Quota', value: String(planMeta.defaultMaxMembers) },
        { label: 'Valid Until', value: newExpiry.toISOString().slice(0, 10) },
        { label: 'Receipt #', value: receiptNumber }
      ]
    });
    sendEmail({
      to: updatedTenant.contact.email,
      brandName: 'MatrimonyCloud SaaS',
      subject: saasReceipt.subject,
      text: saasReceipt.text,
      html: saasReceipt.html
    }).catch((err) => console.error('[SaaS Receipt Email Error]:', err.code || err.message));
  }

  return { alreadyProcessed: false, payment: updatedPayment, tenant: updatedTenant };
};

/**
 * Billing-Scoped Admin Authentication for Expired Agency Renewal
 * POST /api/tenants/admin/subscription/renew-auth
 */
const renewAuthTenantAdmin = async (req, res) => {
  try {
    const { loginIdentifier, password } = req.body;
    if (!loginIdentifier || !password) {
      return res.status(400).json({ success: false, message: 'Email/phone and password are required.' });
    }

    const normalized = String(loginIdentifier).trim();
    const user = await User.findOne({
      tenantId: req.tenantId,
      $or: [{ email: normalized.toLowerCase() }, { phone: normalized }]
    });

    if (!user) {
      return res.status(401).json({ success: false, message: 'Invalid credentials.' });
    }

    const isMatch = await bcrypt.compare(String(password), user.passwordHash);
    if (!isMatch) {
      return res.status(401).json({ success: false, message: 'Invalid credentials.' });
    }

    if (user.role !== 'tenant_admin') {
      return res.status(403).json({
        success: false,
        code: 'BILLING_ADMIN_ONLY',
        message: 'Only agency administrators can sign in to renew an expired SaaS subscription.'
      });
    }

    if (!isUserActive(user)) {
      return res.status(403).json({
        success: false,
        message: 'Your administrator account is suspended or deactivated. Please contact platform support.'
      });
    }

    const token = jwt.sign(
      { id: user._id, tenantId: req.tenantId, role: user.role },
      getJwtSecret(),
      { expiresIn: process.env.JWT_EXPIRES_IN || '7d' }
    );

    res.json({
      success: true,
      token,
      subscriptionState: req.subscriptionState || resolveSubscriptionState(req.tenant),
      user: {
        _id: user._id,
        role: user.role,
        email: user.email,
        personal: {
          firstName: user.personal?.firstName,
          lastName: user.personal?.lastName
        }
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Tenant-Scoped Endpoint to Complete a Super-Admin-Initiated Password Reset
 * POST /api/tenants/admin/complete-password-reset
 */
const completeTenantAdminPasswordReset = async (req, res) => {
  try {
    const rawToken = req.body?.token;
    const newPassword = req.body?.newPassword;

    if (typeof rawToken !== 'string' || rawToken.trim().length < 32) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_OR_EXPIRED_RESET_TOKEN',
        message: 'Invalid or expired password reset token.'
      });
    }

    if (typeof newPassword !== 'string' || newPassword.length < 6 || newPassword.length > 128) {
      return res.status(400).json({
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'newPassword must be between 6 and 128 characters.'
      });
    }

    const tokenHash = crypto.createHash('sha256').update(rawToken.trim()).digest('hex');
    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(newPassword, salt);
    const now = new Date();

    const updatedAdmin = await User.findOneAndUpdate(
      {
        tenantId: req.tenantId,
        role: 'tenant_admin',
        status: 'active',
        isDeleted: { $ne: true },
        'security.adminResetTokenHash': tokenHash,
        'security.adminResetExpires': { $gt: now }
      },
      {
        $set: { passwordHash },
        $unset: {
          'security.adminResetTokenHash': 1,
          'security.adminResetExpires': 1
        }
      },
      { new: true }
    ).select('_id email personal.firstName +security.adminResetInitiatedBy');

    if (!updatedAdmin) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_OR_EXPIRED_RESET_TOKEN',
        message: 'Invalid or expired password reset token.'
      });
    }

    await SuperAdminAuditLog.create({
      actorEmail: updatedAdmin.security?.adminResetInitiatedBy || process.env.SUPER_ADMIN_EMAIL || 'super_admin',
      actorRole: 'super_admin',
      action: 'tenant_admin_password_reset_completed',
      tenantId: req.tenantId,
      targetUserId: updatedAdmin._id,
      summary: `Completed administrator password reset for '${updatedAdmin.email}' (${req.tenant?.subdomain || ''}).`,
      metadata: {
        adminEmail: updatedAdmin.email,
        completedAt: now
      },
      ipAddress: req.ip || ''
    }).catch((err) => console.error('[AdminResetAudit Error]:', err.message));

    return res.json({
      success: true,
      message: 'Administrator password updated successfully. You may now sign in with your new password.'
    });
  } catch (error) {
    return handleControllerError(res, error, 'CompleteTenantAdminPasswordReset');
  }
};

/**
 * Get Current Agency SaaS Subscription, Available Tiers & Billing Invoices
 * GET /api/tenants/admin/subscription
 */
const getTenantSubscription = async (req, res) => {
  try {
    const [tenant, invoices] = await Promise.all([
      Tenant.findById(req.tenantId).select('name subdomain saasSubscription config isActive createdAt'),
      Payment.find({ tenantId: req.tenantId, billingScope: 'b2b_saas' })
        .sort({ createdAt: -1 })
        .limit(20)
        .lean()
    ]);

    const subscriptionState = resolveSubscriptionState(tenant);
    const memberUsage = await getTenantMemberUsage(req.tenantId, tenant);

    res.json({
      success: true,
      subscription: tenant?.saasSubscription,
      subscriptionState,
      memberUsage,
      isActive: Boolean(tenant?.isActive),
      plans: Object.values(SAAS_PLAN_CONFIG).filter((p) => p.plan !== 'trial'),
      invoices
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Create a B2B SaaS Subscription Upgrade Order
 * POST /api/tenants/admin/subscription/create-order
 */
const createTenantSubscriptionOrder = async (req, res) => {
  try {
    const { plan = 'growth', billingCycle = 'monthly', provider = 'stripe' } = req.body;
    const planMeta = SAAS_PLAN_CONFIG[plan];

    if (!planMeta || plan === 'trial') {
      return res.status(400).json({ success: false, message: 'Please choose starter, growth, or enterprise SaaS plan.' });
    }
    if (!['monthly', 'yearly'].includes(billingCycle)) {
      return res.status(400).json({ success: false, message: "billingCycle must be 'monthly' or 'yearly'." });
    }
    if (!['demo_checkout', 'razorpay', 'stripe'].includes(provider)) {
      return res.status(400).json({ success: false, message: 'Unsupported payment provider.' });
    }

    const amount = billingCycle === 'yearly' ? planMeta.priceYearlyUsd : planMeta.priceMonthlyUsd;
    const durationDays = billingCycle === 'yearly' ? 365 : 30;
    const clientBase = (req.headers.origin || process.env.CLIENT_URL || 'http://localhost:3000').replace(/\/$/, '');
    const adminBase = `${clientBase}/tenant/${req.tenant.subdomain}/admin`;
    const draftReceipt = `SAAS-${Date.now().toString(36).toUpperCase()}`;

    const gatewayOrder = await createGatewayOrder({
      provider,
      amount,
      currency: 'USD',
      receipt: draftReceipt,
      notes: {
        billingScope: 'b2b_saas',
        tenantId: req.tenantId.toString(),
        subdomain: req.tenant.subdomain,
        saasPlan: plan,
        billingCycle,
        planName: planMeta.name
      },
      successUrl: `${adminBase}?saas_payment=success&session_id={CHECKOUT_SESSION_ID}`,
      cancelUrl: `${adminBase}?saas_payment=canceled`
    });

    const payment = await Payment.create({
      tenantId: req.tenantId,
      userId: req.user._id,
      billingScope: 'b2b_saas',
      saasPlan: plan,
      billingCycle,
      planName: `${planMeta.name} (${billingCycle})`,
      amount,
      currency: 'USD',
      contactCreditsAdded: 0,
      durationDays,
      provider,
      gatewayMode: gatewayOrder.mode,
      gatewayOrderId: gatewayOrder.orderId,
      transactionRef: gatewayOrder.orderId,
      receiptNumber: draftReceipt,
      status: 'created'
    });

    const allowSandboxConfirm =
      gatewayOrder.mode === 'sandbox' && process.env.NODE_ENV !== 'production';

    res.status(201).json({
      success: true,
      order: {
        paymentRecordId: payment._id,
        orderId: gatewayOrder.orderId,
        amount,
        currency: 'USD',
        provider,
        mode: gatewayOrder.mode,
        keyId: gatewayOrder.keyId,
        checkoutUrl: gatewayOrder.checkoutUrl,
        sandboxConfirmToken: allowSandboxConfirm
          ? signSandboxConfirmToken(gatewayOrder.orderId, req.user._id)
          : undefined,
        saasPlan: planMeta,
        billingCycle
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Verify & Fulfill B2B SaaS Agency Subscription Payment
 * POST /api/tenants/admin/subscription/verify-payment
 */
const verifyTenantSubscriptionPayment = async (req, res) => {
  try {
    const { orderId, paymentId, signature, sandboxConfirmToken } = req.body;
    if (!orderId) {
      return res.status(400).json({ success: false, message: 'orderId is required.' });
    }

    const payment = await Payment.findOne({
      tenantId: req.tenantId,
      billingScope: 'b2b_saas',
      gatewayOrderId: orderId
    });

    if (!payment) {
      return res.status(404).json({ success: false, message: 'SaaS subscription order not found.' });
    }

    if (payment.status === 'paid') {
      const tenant = await Tenant.findById(req.tenantId).select('name subdomain saasSubscription isActive createdAt');
      return res.json({
        success: true,
        alreadyProcessed: true,
        message: 'Subscription payment already verified.',
        payment,
        subscription: tenant?.saasSubscription,
        subscriptionState: tenant ? resolveSubscriptionState(tenant) : undefined
      });
    }

    if (payment.status === 'refunded') {
      return res.status(409).json({
        success: false,
        code: 'PAYMENT_REFUNDED',
        message: 'This subscription payment was refunded and cannot be fulfilled.'
      });
    }

    const authCheck = await verifyGatewayAuthorization({
      payment,
      userId: req.user._id,
      paymentId,
      signature,
      sandboxConfirmToken
    });
    if (!authCheck.valid) {
      return res.status(400).json({ success: false, message: authCheck.error });
    }

    const duplicateGatewayPayment = await Payment.findOne({
      gatewayPaymentId: authCheck.paymentId,
      _id: { $ne: payment._id }
    }).select('_id');
    if (duplicateGatewayPayment) {
      return res.status(409).json({
        success: false,
        message: 'This payment reference has already been used for another order.'
      });
    }

    const result = await fulfillSaasSubscriptionPayment(payment._id, {
      gatewayPaymentId: authCheck.paymentId
    });

    res.json({
      success: true,
      alreadyProcessed: result.alreadyProcessed,
      message: `Agency upgraded to ${result.payment.planName}!`,
      payment: result.payment,
      subscription: result.tenant?.saasSubscription,
      subscriptionState: result.tenant ? resolveSubscriptionState(result.tenant) : undefined
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

module.exports = {
  resolveMembershipPlans,
  onboardTenant,
  getTenantConfig,
  updateTenantBranding,
  updateTenantPlans,
  getTenantStats,
  getTenantMembers,
  updateMemberStatus,
  getTenantReports,
  resolveTenantReport,
  fulfillSaasSubscriptionPayment,
  renewAuthTenantAdmin,
  completeTenantAdminPasswordReset,
  getTenantSubscription,
  createTenantSubscriptionOrder,
  verifyTenantSubscriptionPayment
};
