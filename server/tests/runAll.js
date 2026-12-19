require('dotenv').config();
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const mongoose = require('mongoose');

const { computeCompatibility } = require('../src/utils/compatibility');
const { applyProfilePrivacy } = require('../src/utils/privacy');
const { parseUploadPath } = require('../src/controllers/fileController');
const { assertTenantAvailable, isPlatformRootHost } = require('../src/middlewares/tenantResolver');
const { isUserActive } = require('../src/middlewares/auth');
const {
  generateSecureOtp,
  hashOtp,
  verifyOtpHash,
  normalizeIdentifier,
  shouldExposeDevOtp,
  scrubProductionOtpFields
} = require('../src/utils/otpSecurity');
const { recordUsageEvent, resolveSubscriptionState } = require('../src/utils/usageLedger');
const {
  COUNTABLE_MEMBER_FILTER,
  getTenantMemberUsage,
  reserveMemberSlot,
  releaseMemberSlot
} = require('../src/utils/memberQuota');
const {
  escapeRegex,
  isValidObjectId,
  parseStringParam,
  parseBoundedInt,
  handleControllerError
} = require('../src/utils/inputValidation');
const { runSubscriptionMaintenanceJob } = require('../src/jobs/subscriptionMaintenance');
const { runQuotaLeaseCleanupJob } = require('../src/jobs/quotaLeaseCleanup');
const {
  getJobConfig,
  acquireJobLock,
  runLockedJob,
  startScheduler,
  stopScheduler
} = require('../src/jobs/scheduler');
const {
  detectMagicFileType,
  uploadPhoto: uploadPhotoMw,
  uploadKyc: uploadKycMw
} = require('../src/middlewares/upload');
const storageProvider = require('../src/utils/storageProvider');
const mailer = require('../src/utils/mailer');
const emailTemplates = require('../src/utils/emailTemplates');
const { migrateLocalUploads } = require('../src/scripts/migrateUploadsToCloudinary');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const {
  assertProductionSecurityConfig,
  validateJwtSecret,
  getJwtSecret,
  parseAllowedOrigins,
  isOriginAllowed,
  createCorsOptions,
  createSocketCorsOptions
} = require('../src/config/securityConfig');
const { RESERVED_SUBDOMAINS, validateAgencySubdomain } = require('../src/utils/subdomain');
const { spawn, spawnSync } = require('node:child_process');
const { createHealthRouter } = require('../src/routes/healthRoutes');
const { checkDatabaseReadiness } = require('../src/config/db');
const JobExecution = require('../src/models/JobExecution');
const cors = require('cors');
const jwt = require('jsonwebtoken');
const express = require('express');
const {
  getSandboxSecret,
  signOrderPayment,
  signSandboxConfirmToken,
  verifyOrderPaymentSignature,
  verifyRazorpayWebhookSignature,
  verifyStripeWebhookSignature,
  verifyGatewayAuthorization
} = require('../src/utils/paymentGateway');
const { sendEmail } = require('../src/utils/mailer');

const API_BASE = process.env.TEST_API_BASE || 'http://localhost:5000';
const SANDBOX_SECRET = getSandboxSecret();

test('compatibility engine computes bounded percentage score', () => {
  const viewer = {
    personal: { gender: 'female' },
    religious: { religion: 'Hindu', caste: 'Brahmin' },
    lifestyle: { diet: 'veg' },
    location: { city: 'Mumbai', state: 'Maharashtra' },
    preferences: { minAge: 24, maxAge: 34, minHeightCm: 165, maxHeightCm: 190, religions: ['Hindu'], diet: ['veg'] }
  };
  const candidate = {
    personal: { gender: 'male', dob: '1997-05-01', heightCm: 175 },
    religious: { religion: 'Hindu', caste: 'Brahmin' },
    lifestyle: { diet: 'veg' },
    location: { city: 'Mumbai', state: 'Maharashtra' },
    verification: { verificationBadge: true }
  };
  const res = computeCompatibility(viewer, candidate);
  assert.ok(res && res.score >= 80 && res.score <= 100);
  assert.ok(Array.isArray(res.breakdown) && res.breakdown.length > 0);
});

test('privacy helper enforces request_only, blurred, all_members, and accepted_interests_only', () => {
  const target = {
    _id: 'user_target',
    phone: '9876543210',
    email: 'target@example.com',
    photos: [{ url: '/uploads/secret.jpg', isProfilePicture: true }],
    privacy: { photoVisibility: 'request_only', phoneVisibility: 'accepted_interests_only' }
  };
  const viewer = { _id: 'user_viewer' };

  const masked = applyProfilePrivacy(target, { viewer, connection: null, isUnlocked: false, maskContact: true });
  assert.equal(masked.isPhotoLocked, true);
  assert.deepEqual(masked.photos, []);
  assert.equal(masked.hiddenPhotoCount, 1);
  assert.equal(masked.isContactLocked, true);
  assert.equal(masked.isAcceptedOnlyContact, true);
  assert.ok(!masked.phone.includes('9876543210'));

  const accepted = applyProfilePrivacy(target, {
    viewer,
    connection: { status: 'accepted' },
    isUnlocked: false,
    maskContact: true
  });
  assert.equal(accepted.isPhotoLocked, false);
  assert.equal(accepted.photos.length, 1);
  assert.equal(accepted.isContactLocked, false);
  assert.equal(accepted.phone, '9876543210');

  const allMembers = applyProfilePrivacy(
    { ...target, privacy: { photoVisibility: 'blurred', phoneVisibility: 'all_members' } },
    { viewer, connection: null, isUnlocked: false, maskContact: true }
  );
  assert.equal(allMembers.photoPrivacyMode, 'blurred');
  assert.equal(allMembers.isPhotoLocked, true);
  assert.equal(allMembers.isContactLocked, false);
  assert.equal(allMembers.phone, '9876543210');
});

test('file path parser blocks traversal, invalid extensions, and malformed tenant paths', () => {
  const validTenantId = '6b1d157f590e4cc750b1ab36';
  const okPhoto = parseUploadPath(`/tenants/${validTenantId}/photos/user1_123.png`, `/uploads/tenants/${validTenantId}/photos/user1_123.png`);
  assert.equal(okPhoto.valid, true);
  assert.equal(okPhoto.mimeType, 'image/png');

  const okKyc = parseUploadPath(`/tenants/${validTenantId}/kyc/user1_456.pdf`, `/uploads/tenants/${validTenantId}/kyc/user1_456.pdf`);
  assert.equal(okKyc.valid, true);
  assert.equal(okKyc.mimeType, 'application/pdf');

  assert.equal(parseUploadPath('/tenants/../../etc/passwd', '/uploads/tenants/../../etc/passwd').valid, false);
  assert.equal(parseUploadPath(`/tenants/${validTenantId}/kyc/%2e%2e/secret.pdf`, `/uploads/tenants/${validTenantId}/kyc/%2e%2e/secret.pdf`).valid, false);
  assert.equal(parseUploadPath(`/tenants/${validTenantId}/photos/shell.html`, `/uploads/tenants/${validTenantId}/photos/shell.html`).valid, false);
  assert.equal(parseUploadPath(`/tenants/${validTenantId}/photos/doc.pdf`, `/uploads/tenants/${validTenantId}/photos/doc.pdf`).valid, false);
  assert.equal(parseUploadPath(`/tenants/${validTenantId}/kyc/.env`, `/uploads/tenants/${validTenantId}/kyc/.env`).valid, false);
  assert.equal(parseUploadPath('/tenants/invalid-id/kyc/doc.pdf', '/uploads/tenants/invalid-id/kyc/doc.pdf').valid, false);
  assert.equal(parseUploadPath(`/tenants/${validTenantId}/other/doc.pdf`, `/uploads/tenants/${validTenantId}/other/doc.pdf`).valid, false);
});

test('tenant availability guard rejects missing, suspended, and canceled tenants', () => {
  assert.equal(assertTenantAvailable(null).status, 404);
  assert.equal(assertTenantAvailable({ isActive: false, saasSubscription: { status: 'active' } }).status, 403);
  assert.equal(assertTenantAvailable({ isActive: true, saasSubscription: { status: 'canceled' } }).status, 403);
  assert.equal(assertTenantAvailable({ isActive: true, saasSubscription: { status: 'trialing' } }).ok, true);
  assert.equal(assertTenantAvailable({ isActive: true, saasSubscription: { status: 'active' } }).ok, true);
});

test('tenantResolver treats Render/Railway/API platform hosts as non-tenant root hosts while preserving isolation', async () => {
  const { createTenantResolver } = require('../src/middlewares/tenantResolver');
  const Tenant = require('../src/models/Tenant');

  assert.equal(isPlatformRootHost('localhost'), true);
  assert.equal(isPlatformRootHost('matrimonysaas.com'), true);
  assert.equal(isPlatformRootHost('api.matrimonysaas.com'), true);
  assert.equal(isPlatformRootHost('matrimony-saas.onrender.com'), true);
  assert.equal(isPlatformRootHost('royal.matrimonysaas.com'), false);
  assert.equal(isPlatformRootHost('customagency.example'), false);

  const origFindOne = Tenant.findOne;
  const origFindById = Tenant.findById;
  const tenantA = {
    _id: new mongoose.Types.ObjectId(),
    subdomain: 'alpha',
    isActive: true,
    saasSubscription: { plan: 'trial', status: 'trialing', expiresAt: new Date(Date.now() + 86400000) }
  };
  const tenantB = {
    _id: new mongoose.Types.ObjectId(),
    subdomain: 'beta',
    isActive: true,
    saasSubscription: { plan: 'trial', status: 'trialing', expiresAt: new Date(Date.now() + 86400000) }
  };
  Tenant.findOne = async (q) => {
    const key = q?.$or?.[0]?.subdomain || q?.subdomain;
    if (key === 'alpha') return tenantA;
    if (key === 'beta') return tenantB;
    return null;
  };
  Tenant.findById = async (id) => (String(id) === String(tenantA._id) ? tenantA : String(id) === String(tenantB._id) ? tenantB : null);

  const runMw = (headers) =>
    new Promise((resolve) => {
      const res = {
        statusCode: 200,
        body: null,
        status(code) { this.statusCode = code; return this; },
        json(payload) { this.body = payload; resolve({ nextCalled: false, statusCode: this.statusCode, body: payload }); }
      };
      const req = { headers, query: {} };
      createTenantResolver()(req, res, () => resolve({ nextCalled: true, tenantId: String(req.tenantId) }));
    });

  try {
    // Render host + valid subdomain header resolves cleanly
    const okRender = await runMw({ host: 'matrimony-saas.onrender.com', 'x-tenant-subdomain': 'alpha' });
    assert.equal(okRender.nextCalled, true);
    assert.equal(okRender.tenantId, String(tenantA._id));

    // Render host + NO tenant hints still returns 404
    const missingHints = await runMw({ host: 'matrimony-saas.onrender.com' });
    assert.equal(missingHints.nextCalled, false);
    assert.equal(missingHints.statusCode, 404);

    // Render host + mismatched x-tenant-id vs x-tenant-subdomain STILL returns 403 conflict
    const mismatchHeaders = await runMw({
      host: 'matrimony-saas.onrender.com',
      'x-tenant-id': String(tenantA._id),
      'x-tenant-subdomain': 'beta'
    });
    assert.equal(mismatchHeaders.nextCalled, false);
    assert.equal(mismatchHeaders.statusCode, 403);

    // Tenant subdomain Host + conflicting header STILL returns 403 conflict
    const mismatchHost = await runMw({
      host: 'alpha.matrimonysaas.com',
      'x-tenant-subdomain': 'beta'
    });
    assert.equal(mismatchHost.nextCalled, false);
    assert.equal(mismatchHost.statusCode, 403);
  } finally {
    Tenant.findOne = origFindOne;
    Tenant.findById = origFindById;
  }
});

test('active user status helper rejects suspended, deactivated, pending, and missing users', () => {
  assert.equal(isUserActive({ status: 'active' }), true);
  assert.equal(isUserActive({ status: 'suspended' }), false);
  assert.equal(isUserActive({ status: 'deactivated' }), false);
  assert.equal(isUserActive({ status: 'pending_approval' }), false);
  assert.equal(isUserActive(null), false);
});

test('OTP security helpers enforce CSPRNG digits, SHA-256 hashing, identifier normalization, and production redaction', () => {
  for (let i = 0; i < 20; i++) {
    const code = generateSecureOtp();
    assert.match(code, /^\d{6}$/);
    const num = Number(code);
    assert.ok(num >= 100000 && num <= 999999);
  }

  const otp = generateSecureOtp();
  const digest = hashOtp(otp);
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.notEqual(digest, otp);
  assert.equal(verifyOtpHash(otp, digest), true);
  assert.equal(verifyOtpHash(` ${otp} `, digest), true);
  assert.equal(verifyOtpHash('000000', digest), false);
  assert.equal(verifyOtpHash({ $ne: '' }, digest), false);

  assert.equal(normalizeIdentifier(' User@Example.com '), 'user@example.com');
  assert.equal(normalizeIdentifier('+91 98765-43210'), '9876543210');
  assert.equal(normalizeIdentifier('919876543210'), '9876543210');
  assert.equal(normalizeIdentifier({ $ne: '' }), null);

  const prevEnv = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'development';
    assert.equal(shouldExposeDevOtp(false), true);
    assert.equal(shouldExposeDevOtp(true), false);

    process.env.NODE_ENV = 'production';
    assert.equal(shouldExposeDevOtp(false), false);
    assert.equal(shouldExposeDevOtp(true), false);

    const redacted = scrubProductionOtpFields(
      { success: true, devPreviewOtp: '123456', nested: { devOtp: '654321', ok: true } },
      'production'
    );
    assert.equal(redacted.devPreviewOtp, undefined);
    assert.equal(redacted.nested.devOtp, undefined);
    assert.equal(redacted.nested.ok, true);
  } finally {
    process.env.NODE_ENV = prevEnv;
  }
});

test('subscription state resolver derives active, trialing, grace_period, expired, and canceled states from DB dates', () => {
  const future = new Date(Date.now() + 7 * 86400000);
  const pastWithinGrace = new Date(Date.now() - 86400000);
  const pastBeyondGrace = new Date(Date.now() - 5 * 86400000);
  const created = new Date('2026-01-01T00:00:00Z');

  const trialState = resolveSubscriptionState({ createdAt: created, saasSubscription: { plan: 'trial', status: 'trialing', expiresAt: future } });
  assert.equal(trialState.effectiveStatus, 'trialing');
  assert.equal(trialState.isExpired, false);
  assert.equal(trialState.inGracePeriod, false);
  assert.equal(String(trialState.startedAt), String(created));

  const expiredTrial = resolveSubscriptionState({ createdAt: created, saasSubscription: { plan: 'trial', status: 'trialing', expiresAt: pastWithinGrace } });
  assert.equal(expiredTrial.effectiveStatus, 'expired');
  assert.equal(expiredTrial.isExpired, true);
  assert.equal(expiredTrial.inGracePeriod, false);
  assert.equal(expiredTrial.graceEndsAt, null);

  const graceActive = resolveSubscriptionState({ createdAt: created, saasSubscription: { plan: 'growth', status: 'active', expiresAt: pastWithinGrace } });
  assert.equal(graceActive.effectiveStatus, 'grace_period');
  assert.equal(graceActive.isExpired, false);
  assert.equal(graceActive.inGracePeriod, true);
  assert.ok(graceActive.graceEndsAt instanceof Date);

  const graceDisabled = resolveSubscriptionState(
    { createdAt: created, saasSubscription: { plan: 'growth', status: 'active', expiresAt: pastWithinGrace } },
    new Date(),
    { gracePeriodDays: 0 }
  );
  assert.equal(graceDisabled.effectiveStatus, 'expired');
  assert.equal(graceDisabled.isExpired, true);
  assert.equal(graceDisabled.inGracePeriod, false);

  const expiredActive = resolveSubscriptionState({ createdAt: created, saasSubscription: { plan: 'growth', status: 'active', expiresAt: pastBeyondGrace } });
  assert.equal(expiredActive.effectiveStatus, 'expired');
  assert.equal(expiredActive.isExpired, true);
  assert.equal(expiredActive.inGracePeriod, false);

  const canceledState = resolveSubscriptionState({ createdAt: created, saasSubscription: { plan: 'starter', status: 'canceled', expiresAt: pastBeyondGrace } });
  assert.equal(canceledState.effectiveStatus, 'canceled');
  assert.equal(canceledState.isExpired, false);
  assert.equal(canceledState.inGracePeriod, false);

  // assertTenantAvailable guard matrix
  assert.equal(assertTenantAvailable({ isActive: true, saasSubscription: { plan: 'growth', status: 'active', expiresAt: pastWithinGrace } }, { allowGrace: true }).ok, true);
  const graceBlocked = assertTenantAvailable({ isActive: true, saasSubscription: { plan: 'growth', status: 'active', expiresAt: pastWithinGrace } }, { allowGrace: false });
  assert.equal(graceBlocked.ok, false);
  assert.equal(graceBlocked.code, 'GRACE_PERIOD_RESTRICTED');

  assert.equal(assertTenantAvailable({ isActive: true, saasSubscription: { plan: 'growth', status: 'active', expiresAt: pastBeyondGrace } }, { allowExpired: false }).code, 'SUBSCRIPTION_EXPIRED');
  assert.equal(assertTenantAvailable({ isActive: true, saasSubscription: { plan: 'growth', status: 'active', expiresAt: pastBeyondGrace } }, { allowExpired: true }).ok, true);
  assert.equal(assertTenantAvailable({ isActive: false, saasSubscription: { plan: 'growth', status: 'active', expiresAt: pastBeyondGrace } }, { allowExpired: true }).ok, false);
  assert.equal(assertTenantAvailable({ isActive: true, saasSubscription: { plan: 'growth', status: 'canceled', expiresAt: pastBeyondGrace } }, { allowExpired: true }).ok, false);
});

test('member quota engine enforces atomic concurrency limits, failure release, duplicates, and downgrades', async () => {
  await mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/matrimony_saas');
  const Tenant = require('../src/models/Tenant');
  const User = require('../src/models/User');
  const qUnitSub = `qunit${Date.now()}`;
  let tenantDoc = null;

  try {
    tenantDoc = await Tenant.create({
      name: 'Quota Unit Agency',
      subdomain: qUnitSub,
      contact: { email: `admin@${qUnitSub}.com` },
      saasSubscription: {
        plan: 'starter',
        status: 'active',
        maxMembers: 5,
        expiresAt: new Date(Date.now() + 30 * 86400000)
      }
    });

    // Non-countable users (tenant_admin, moderator, deleted member) must not consume quota
    await User.create([
      {
        tenantId: tenantDoc._id,
        email: `admin@${qUnitSub}.com`,
        phone: '9000000001',
        passwordHash: 'hash',
        role: 'tenant_admin',
        personal: { firstName: 'Admin', lastName: 'User', gender: 'other', dob: new Date('1990-01-01') }
      },
      {
        tenantId: tenantDoc._id,
        email: `mod@${qUnitSub}.com`,
        phone: '9000000002',
        passwordHash: 'hash',
        role: 'moderator',
        personal: { firstName: 'Mod', lastName: 'User', gender: 'other', dob: new Date('1990-01-01') }
      },
      {
        tenantId: tenantDoc._id,
        email: `del@${qUnitSub}.com`,
        phone: '9000000003',
        passwordHash: 'hash',
        role: 'member',
        isDeleted: true,
        deletedAt: new Date(),
        personal: { firstName: 'Del', lastName: 'User', gender: 'female', dob: new Date('1995-01-01') }
      }
    ]);

    const baselineUsage = await getTenantMemberUsage(tenantDoc._id);
    assert.equal(baselineUsage.currentMembers, 0);
    assert.equal(baselineUsage.maxMembers, 5);

    // 20 simultaneous lease requests against maxMembers=5 -> strictly 5 win, 15 fail with MEMBER_QUOTA_EXCEEDED
    const burstResults = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        reserveMemberSlot({
          tenantId: tenantDoc._id,
          email: `burst_${i}@${qUnitSub}.com`,
          phone: `91000000${String(i).padStart(2, '0')}`
        })
      )
    );
    const winners = burstResults.filter((r) => r.ok);
    const blocked = burstResults.filter((r) => !r.ok);
    assert.equal(winners.length, 5);
    assert.equal(blocked.length, 15);
    assert.equal(blocked.every((r) => r.code === 'MEMBER_QUOTA_EXCEEDED'), true);

    // Release all 5 simulated failed-registration leases -> full 5 slots restored cleanly
    await Promise.all(winners.map((w) => releaseMemberSlot(tenantDoc._id, w.leaseId)));

    // Duplicate concurrent requests with same identity consume at most 1 slot, leaving room for another member
    await Tenant.updateOne({ _id: tenantDoc._id }, { $set: { 'saasSubscription.maxMembers': 2 } });
    const [dup1, dup2, distinct1] = await Promise.all([
      reserveMemberSlot({ tenantId: tenantDoc._id, email: `same@${qUnitSub}.com`, phone: '9200000001' }),
      reserveMemberSlot({ tenantId: tenantDoc._id, email: `same@${qUnitSub}.com`, phone: '9200000001' }),
      reserveMemberSlot({ tenantId: tenantDoc._id, email: `other@${qUnitSub}.com`, phone: '9200000002' })
    ]);
    const dupWins = [dup1, dup2].filter((r) => r.ok);
    assert.equal(dupWins.length, 1);
    assert.equal(distinct1.ok, true);
    await releaseMemberSlot(tenantDoc._id, dupWins[0].leaseId);
    await releaseMemberSlot(tenantDoc._id, distinct1.leaseId);

    // Commit 3 real members, then downgrade quota to 2 -> existing members preserved, new registrations blocked until < 2
    await Tenant.updateOne({ _id: tenantDoc._id }, { $set: { 'saasSubscription.maxMembers': 5 } });
    for (let i = 0; i < 3; i++) {
      await User.create({
        tenantId: tenantDoc._id,
        email: `real_${i}@${qUnitSub}.com`,
        phone: `930000000${i}`,
        passwordHash: 'hash',
        role: 'member',
        personal: { firstName: 'Real', lastName: `M${i}`, gender: 'female', dob: new Date('1996-01-01') }
      });
    }
    await Tenant.updateOne({ _id: tenantDoc._id }, { $set: { 'saasSubscription.maxMembers': 2 } });
    const overUsage = await getTenantMemberUsage(tenantDoc._id);
    assert.equal(overUsage.currentMembers, 3);
    assert.equal(overUsage.isOverQuota, true);
    assert.equal(overUsage.remainingMembers, 0);

    const blockedOver = await reserveMemberSlot({
      tenantId: tenantDoc._id,
      email: `extra@${qUnitSub}.com`,
      phone: '9400000001'
    });
    assert.equal(blockedOver.ok, false);
    assert.equal(blockedOver.code, 'MEMBER_QUOTA_EXCEEDED');

    // Removing 2 members brings count below limit (1 < 2), allowing 1 new registration
    await User.deleteMany({ tenantId: tenantDoc._id, role: 'member', email: { $in: [`real_0@${qUnitSub}.com`, `real_1@${qUnitSub}.com`] } });
    const unlockedSlot = await reserveMemberSlot({
      tenantId: tenantDoc._id,
      email: `extra@${qUnitSub}.com`,
      phone: '9400000001'
    });
    assert.equal(unlockedSlot.ok, true);
    await releaseMemberSlot(tenantDoc._id, unlockedSlot.leaseId);
  } finally {
    if (tenantDoc?._id) {
      await User.deleteMany({ tenantId: tenantDoc._id });
      await Tenant.deleteOne({ _id: tenantDoc._id });
    }
    await mongoose.disconnect();
  }
});

test('input validation helpers escape regex injection, validate ObjectIds and bounds, and map Mongoose errors to 400', () => {
  const malicious = 'Pune (West) [Main] .*+?^${}|\\';
  const safeRx = new RegExp(escapeRegex(malicious), 'i');
  assert.equal(safeRx.test(malicious), true);
  assert.equal(safeRx.test('Pune West Main anything'), false);
  assert.equal(new RegExp(escapeRegex('(.*.*)+$'), 'i').test('Mumbai'), false);

  assert.equal(isValidObjectId('507f1f77bcf86cd799439011'), true);
  assert.equal(isValidObjectId('bad-id'), false);
  assert.equal(isValidObjectId({ $ne: 'x' }), false);

  assert.equal(parseStringParam({ $ne: '' }, { field: 'city' }).ok, false);
  assert.equal(parseStringParam('x'.repeat(100), { field: 'city', maxLength: 60 }).ok, false);
  assert.equal(parseBoundedInt(-1, { min: 1, max: 50, field: 'limit' }).ok, false);
  assert.equal(parseBoundedInt(5000, { min: 1, max: 50, field: 'limit' }).ok, false);
  assert.equal(parseBoundedInt('abc', { min: 1, max: 50, field: 'page' }).ok, false);
  assert.equal(parseBoundedInt('12', { min: 1, max: 50, field: 'limit' }).value, 12);

  const captureRes = () => {
    const out = { statusCode: 200, body: null };
    return {
      out,
      status(code) {
        out.statusCode = code;
        return this;
      },
      json(payload) {
        out.body = payload;
        return this;
      }
    };
  };

  const rCast = captureRes();
  handleControllerError(rCast, { name: 'CastError', path: '_id', message: 'Cast error' }, 'UnitTest');
  assert.equal(rCast.out.statusCode, 400);
  assert.equal(rCast.out.body.code, 'INVALID_IDENTIFIER');
  assert.equal(rCast.out.body.stack, undefined);

  const rVal = captureRes();
  handleControllerError(
    rVal,
    { name: 'ValidationError', errors: { reason: { message: 'Invalid reason enum' } } },
    'UnitTest'
  );
  assert.equal(rVal.out.statusCode, 400);
  assert.equal(rVal.out.body.code, 'VALIDATION_ERROR');

  const rJson = captureRes();
  const syntaxErr = new SyntaxError('Unexpected token');
  syntaxErr.status = 400;
  handleControllerError(rJson, syntaxErr, 'UnitTest');
  assert.equal(rJson.out.statusCode, 400);
  assert.equal(rJson.out.body.code, 'MALFORMED_JSON');
});

test('scheduled jobs enforce subscription maintenance, duplicate notification prevention, quota cleanup, distributed locks, and retry recovery', async () => {
  await mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/matrimony_saas');
  const Tenant = require('../src/models/Tenant');
  const User = require('../src/models/User');
  const Notification = require('../src/models/Notification');
  const JobExecution = require('../src/models/JobExecution');

  const stamp = Date.now();
  const createdTenantIds = [];
  const lockJobName = `test_job_lock_${stamp}`;
  const retryJobName = `test_job_retry_${stamp}`;

  try {
    const baseNow = new Date('2030-06-15T12:00:00Z');
    const mkTenant = async ({ tag, plan, status, expiresAt, isActive = true, quotaLeases = [] }) => {
      const sub = `job${tag}${stamp}`;
      const t = await Tenant.create({
        name: `Job Test ${tag}`,
        subdomain: sub,
        contact: { email: `contact@${sub}.com` },
        isActive,
        saasSubscription: {
          plan,
          status,
          maxMembers: plan === 'growth' ? 3000 : 500,
          startedAt: new Date(baseNow.getTime() - 20 * 86400000),
          expiresAt
        },
        quotaLeases
      });
      createdTenantIds.push(t._id);
      const admin = await User.create({
        tenantId: t._id,
        email: `admin@${sub}.com`,
        phone: `95${String(createdTenantIds.length).padStart(8, '0')}`,
        passwordHash: 'hash',
        role: 'tenant_admin',
        status: 'active',
        personal: { firstName: 'Admin', lastName: tag, gender: 'other', dob: new Date('1990-01-01') }
      });
      return { tenant: t, admin };
    };

    const soon = await mkTenant({
      tag: 'soon',
      plan: 'growth',
      status: 'active',
      expiresAt: new Date(baseNow.getTime() + 2 * 86400000),
      quotaLeases: [
        {
          leaseId: `expired_lease_${stamp}`,
          email: `exp_${stamp}@example.com`,
          phone: '9111111111',
          expiresAt: new Date(baseNow.getTime() - 60000)
        },
        {
          leaseId: `active_lease_${stamp}`,
          email: `act_${stamp}@example.com`,
          phone: '9222222222',
          expiresAt: new Date(baseNow.getTime() + 60000)
        }
      ]
    });

    const trialExp = await mkTenant({
      tag: 'trial',
      plan: 'trial',
      status: 'trialing',
      expiresAt: new Date(baseNow.getTime() - 2 * 3600 * 1000)
    });

    const gracePaid = await mkTenant({
      tag: 'grace',
      plan: 'starter',
      status: 'active',
      expiresAt: new Date(baseNow.getTime() - 86400000)
    });

    const suspendedOld = await mkTenant({
      tag: 'susp',
      plan: 'growth',
      status: 'active',
      isActive: false,
      expiresAt: new Date(baseNow.getTime() - 10 * 86400000)
    });

    const canceledOld = await mkTenant({
      tag: 'canc',
      plan: 'starter',
      status: 'canceled',
      isActive: true,
      expiresAt: new Date(baseNow.getTime() - 10 * 86400000)
    });

    // 1) First maintenance run at baseNow transitions states and notifies each eligible tenant cleanly
    await runSubscriptionMaintenanceJob({ now: baseNow, reminderDays: 3 });

    const trialAfter1 = await Tenant.findById(trialExp.tenant._id);
    const graceAfter1 = await Tenant.findById(gracePaid.tenant._id);
    const soonAfter1 = await Tenant.findById(soon.tenant._id);
    const suspAfter1 = await Tenant.findById(suspendedOld.tenant._id);
    const cancAfter1 = await Tenant.findById(canceledOld.tenant._id);

    assert.equal(trialAfter1.saasSubscription.status, 'expired');
    assert.equal(graceAfter1.saasSubscription.status, 'past_due');
    assert.equal(soonAfter1.saasSubscription.status, 'active');
    assert.equal(suspAfter1.isActive, false);
    assert.equal(suspAfter1.saasSubscription.status, 'active');
    assert.equal(cancAfter1.saasSubscription.status, 'canceled');

    const [soonNotifs1, trialNotifs1, graceNotifs1, suspNotifs1, cancNotifs1] = await Promise.all([
      Notification.find({ tenantId: soon.tenant._id }).lean(),
      Notification.find({ tenantId: trialExp.tenant._id }).lean(),
      Notification.find({ tenantId: gracePaid.tenant._id }).lean(),
      Notification.find({ tenantId: suspendedOld.tenant._id }).lean(),
      Notification.find({ tenantId: canceledOld.tenant._id }).lean()
    ]);

    assert.equal(soonNotifs1.length, 1);
    assert.equal(soonNotifs1[0].type, 'subscription_expiring');
    assert.equal(trialNotifs1.length, 1);
    assert.equal(trialNotifs1[0].type, 'subscription_expired');
    assert.equal(graceNotifs1.length, 1);
    assert.equal(graceNotifs1[0].type, 'subscription_grace_period');
    assert.equal(suspNotifs1.length, 0);
    assert.equal(cancNotifs1.length, 0);

    // Ensure strict tenant isolation in notifications
    assert.equal(soonNotifs1[0].message.includes('Job Test soon'), false); // doesn't include other tenants
    assert.equal(String(trialNotifs1[0].userId), String(trialExp.admin._id));

    // 2) Second repeated pass at same window does NOT duplicate any notification
    const repeatStats = await runSubscriptionMaintenanceJob({ now: baseNow, reminderDays: 3 });
    assert.equal(repeatStats.alertsExpiringSoon, 0);
    assert.equal(repeatStats.alertsGracePeriod, 0);
    assert.equal(repeatStats.alertsExpired, 0);
    assert.equal(await Notification.countDocuments({ tenantId: soon.tenant._id }), 1);
    assert.equal(await Notification.countDocuments({ tenantId: trialExp.tenant._id }), 1);
    assert.equal(await Notification.countDocuments({ tenantId: gracePaid.tenant._id }), 1);

    // 3) Advance past grace period -> gracePaid transitions from past_due to expired & notifies once
    const afterGraceTime = new Date(baseNow.getTime() + 4 * 86400000);
    await runSubscriptionMaintenanceJob({ now: afterGraceTime, reminderDays: 3 });
    const graceAfterExp = await Tenant.findById(gracePaid.tenant._id);
    assert.equal(graceAfterExp.saasSubscription.status, 'expired');
    const graceNotifs2 = await Notification.find({ tenantId: gracePaid.tenant._id }).sort({ createdAt: 1 }).lean();
    assert.equal(graceNotifs2.length, 2);
    assert.equal(graceNotifs2[1].type, 'subscription_expired');

    // Repeat after expiry must still send 0 duplicate expired alerts
    await runSubscriptionMaintenanceJob({ now: afterGraceTime, reminderDays: 3 });
    assert.equal(await Notification.countDocuments({ tenantId: gracePaid.tenant._id }), 2);

    // 4) Failure during notification rolls back alert claim and recovers on retry without server crash
    const renewedExpiry = new Date(afterGraceTime.getTime() + 2 * 86400000);
    await Tenant.updateOne(
      { _id: gracePaid.tenant._id },
      { $set: { 'saasSubscription.status': 'active', 'saasSubscription.expiresAt': renewedExpiry } }
    );
    let failOnce = true;
    const failedJobRun = await runLockedJob({
      jobName: retryJobName,
      ownerId: `inst_retry_1_${stamp}`,
      handler: () =>
        runSubscriptionMaintenanceJob({
          now: afterGraceTime,
          reminderDays: 3,
          onBeforeNotify: async ({ tenantId }) => {
            if (failOnce && String(tenantId) === String(gracePaid.tenant._id)) {
              failOnce = false;
              throw new Error('Simulated transient SMTP/DB outage');
            }
          }
        })
    });
    assert.equal(failedJobRun.ok, true);
    assert.ok(failedJobRun.details.failedTenants >= 1);
    // Still 2 notifications because failure rolled back alert marker for the new cycle
    assert.equal(await Notification.countDocuments({ tenantId: gracePaid.tenant._id }), 2);

    // Retry succeeds and delivers alert for the new billing cycle
    await runLockedJob({
      jobName: retryJobName,
      ownerId: `inst_retry_2_${stamp}`,
      handler: () => runSubscriptionMaintenanceJob({ now: afterGraceTime, reminderDays: 3 })
    });
    const graceNotifsAfterRetry = await Notification.find({ tenantId: gracePaid.tenant._id }).lean();
    assert.equal(graceNotifsAfterRetry.length, 3);
    assert.equal(graceNotifsAfterRetry.some((n) => n.type === 'subscription_expiring'), true);

    // 5) Expired quota lease cleanup removes ONLY expired leases while preserving active leases
    const cleanupRes1 = await runQuotaLeaseCleanupJob({ now: baseNow });
    assert.ok(cleanupRes1.expiredLeasesRemoved >= 1);
    const soonLeasesAfter = await Tenant.findById(soon.tenant._id).select('+quotaLeases');
    assert.equal(soonLeasesAfter.quotaLeases.length, 1);
    assert.equal(soonLeasesAfter.quotaLeases[0].leaseId, `active_lease_${stamp}`);
    const cleanupRes2 = await runQuotaLeaseCleanupJob({ now: baseNow });
    assert.equal(cleanupRes2.expiredLeasesRemoved, 0);

    // 6) Multi-instance distributed lock & in-process single-flight concurrency safety + crash recovery
    const [lockA, lockB] = await Promise.all([
      acquireJobLock({ jobName: lockJobName, ownerId: `nodeA_${stamp}`, lockTtlMs: 60000 }),
      acquireJobLock({ jobName: lockJobName, ownerId: `nodeB_${stamp}`, lockTtlMs: 60000 })
    ]);
    const wins = [lockA, lockB].filter((x) => x.acquired);
    assert.equal(wins.length, 1);

    let overlapCounter = 0;
    const [run1, run2] = await Promise.all([
      runLockedJob({
        jobName: retryJobName,
        ownerId: `overlapA_${stamp}`,
        handler: async () => {
          overlapCounter++;
          await new Promise((r) => setTimeout(r, 40));
          return { markedExpired: 0 };
        }
      }),
      runLockedJob({
        jobName: retryJobName,
        ownerId: `overlapB_${stamp}`,
        handler: async () => {
          overlapCounter++;
          return { markedExpired: 0 };
        }
      })
    ]);
    assert.equal(overlapCounter, 1);
    assert.equal([run1, run2].filter((r) => r.skipped).length, 1);

    // Failing handler inside runLockedJob records failure cleanly & releases lock instead of crashing process
    const badHandlerRes = await runLockedJob({
      jobName: lockJobName + '_err',
      ownerId: `errOwner_${stamp}`,
      handler: async () => {
        throw new Error('Job crash test');
      }
    });
    assert.equal(badHandlerRes.ok, false);
    const failedJobDoc = await JobExecution.findOne({ jobName: lockJobName + '_err' }).lean();
    assert.equal(failedJobDoc.status, 'failed');
    assert.equal(failedJobDoc.lockedUntil, null);
    assert.equal(failedJobDoc.failureCount, 1);

    // Config & lifecycle disablement verification
    const prevJobsEnabled = process.env.JOBS_ENABLED;
    try {
      process.env.JOBS_ENABLED = 'false';
      assert.equal(getJobConfig().enabled, false);
      assert.equal(startScheduler().started, false);
    } finally {
      if (prevJobsEnabled === undefined) delete process.env.JOBS_ENABLED;
      else process.env.JOBS_ENABLED = prevJobsEnabled;
      stopScheduler();
    }
  } finally {
    if (createdTenantIds.length > 0) {
      await Notification.deleteMany({ tenantId: { $in: createdTenantIds } });
      await User.deleteMany({ tenantId: { $in: createdTenantIds } });
      await Tenant.deleteMany({ _id: { $in: createdTenantIds } });
    }
    await JobExecution.deleteMany({ jobName: { $in: [lockJobName, retryJobName, `${lockJobName}_err`] } });
    await mongoose.disconnect();
  }
});

test('payment gateway HMAC order and webhook signature verification', () => {
  const sig = signOrderPayment('order_rzp_abc', 'pay_123', SANDBOX_SECRET);
  assert.equal(
    verifyOrderPaymentSignature({
      provider: 'razorpay',
      orderId: 'order_rzp_abc',
      paymentId: 'pay_123',
      signature: sig,
      mode: 'sandbox'
    }),
    true
  );
  assert.equal(
    verifyOrderPaymentSignature({
      provider: 'razorpay',
      orderId: 'order_rzp_abc',
      paymentId: 'pay_123',
      signature: 'bad_sig',
      mode: 'sandbox'
    }),
    false
  );

  const rawBody = Buffer.from(JSON.stringify({ event: 'payment.captured' }), 'utf8');
  const rzpHookSig = crypto.createHmac('sha256', SANDBOX_SECRET).update(rawBody).digest('hex');
  assert.equal(verifyRazorpayWebhookSignature(rawBody, rzpHookSig), true);
  assert.equal(verifyRazorpayWebhookSignature(rawBody, 'invalid'), false);

  const ts = Math.floor(Date.now() / 1000);
  const stripeSig = crypto.createHmac('sha256', SANDBOX_SECRET).update(`${ts}.${rawBody.toString('utf8')}`).digest('hex');
  assert.equal(verifyStripeWebhookSignature(rawBody, `t=${ts},v1=${stripeSig}`), true);
  assert.equal(verifyStripeWebhookSignature(rawBody, `t=${ts},v1=forged`), false);
});

test('verifyGatewayAuthorization validates HMAC signatures and sandbox confirmation tokens', async () => {
  const samplePayment = {
    tenantId: 't_1',
    userId: 'u_1',
    provider: 'razorpay',
    gatewayMode: 'sandbox',
    gatewayOrderId: 'order_rzp_unit1',
    amount: 1499,
    currency: 'INR'
  };

  const validSig = signOrderPayment('order_rzp_unit1', 'pay_u_1', SANDBOX_SECRET);
  const okSigRes = await verifyGatewayAuthorization({
    payment: samplePayment,
    userId: 'u_1',
    paymentId: 'pay_u_1',
    signature: validSig
  });
  assert.equal(okSigRes.valid, true);
  assert.equal(okSigRes.paymentId, 'pay_u_1');

  const missingPayId = await verifyGatewayAuthorization({
    payment: samplePayment,
    userId: 'u_1',
    signature: validSig
  });
  assert.equal(missingPayId.valid, false);

  const badSig = await verifyGatewayAuthorization({
    payment: samplePayment,
    userId: 'u_1',
    paymentId: 'pay_u_1',
    signature: 'tampered'
  });
  assert.equal(badSig.valid, false);

  const validToken = signSandboxConfirmToken('order_rzp_unit1', 'u_1');
  const okToken = await verifyGatewayAuthorization({
    payment: samplePayment,
    userId: 'u_1',
    sandboxConfirmToken: validToken
  });
  assert.equal(okToken.valid, true);

  const wrongUserToken = await verifyGatewayAuthorization({
    payment: samplePayment,
    userId: 'u_other',
    sandboxConfirmToken: validToken
  });
  assert.equal(wrongUserToken.valid, false);
});

test('mailer utility sends cleanly in JSON sandbox transport when SMTP is unset', async () => {
  const res = await sendEmail({
    to: 'test@example.com',
    subject: 'Unit Test Email',
    text: 'Hello from MatrimonyCloud SaaS'
  });
  assert.ok(res && res.mode);
});

test('Task 12: production file storage, Cloudinary signed private flow, rollback & local migration', async () => {
  const validPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
    'base64'
  );
  const validJpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
  const validWebp = Buffer.from([
    0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20
  ]);
  const validPdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n', 'utf8');

  // 1) Magic-byte signature checks stop renamed executables/HTML/SVG files
  assert.equal(detectMagicFileType(validPng), 'png');
  assert.equal(detectMagicFileType(validJpg), 'jpeg');
  assert.equal(detectMagicFileType(validWebp), 'webp');
  assert.equal(detectMagicFileType(validPdf), 'pdf');
  assert.equal(detectMagicFileType(Buffer.from('<svg onload=alert(1)></svg>')), null);
  assert.equal(detectMagicFileType(Buffer.from('<html>script</html>')), null);
  assert.equal(detectMagicFileType(Buffer.alloc(0)), null);

  // 2) Redaction & Cloudinary signature helpers never leak secrets in logs
  const sampleCfg = { apiKey: 'key_998877', apiSecret: 'super_secret_abc' };
  const redacted = storageProvider.redactSensitive(
    'GET https://api.cloudinary.com/download?api_key=key_998877&signature=xyz123 using super_secret_abc',
    sampleCfg
  );
  assert.equal(redacted.includes('super_secret_abc'), false);
  assert.equal(redacted.includes('key_998877'), false);
  assert.equal(redacted.includes('xyz123'), false);

  // 3) Mock Cloudinary REST API server + isolated Express mount for full end-to-end HTTP verification
  const MOCK_CLOUD = 'test_cloud';
  const MOCK_KEY = 'test_api_key_123';
  const MOCK_SECRET = 'test_api_secret_xyz';
  const assets = new Map();
  const destroyedKeys = [];
  let mockMode = 'ok'; // 'ok' | 'fail_upload' | 'delay_upload'

  const mockCloudApp = express();
  const memMulter = multer({ storage: multer.memoryStorage() });
  mockCloudApp.post('/v1_1/:cloud/:rtype/upload', memMulter.single('file'), async (req, res) => {
    if (mockMode === 'fail_upload') {
      return res.status(500).json({ error: { message: 'Mock provider failure' } });
    }
    if (mockMode === 'delay_upload') {
      await new Promise((r) => setTimeout(r, 900));
    }
    if (req.params.cloud !== MOCK_CLOUD || req.body.api_key !== MOCK_KEY) {
      return res.status(401).json({ error: { message: 'Invalid cloud credentials' } });
    }
    const expectedSig = storageProvider.generateCloudinarySignature(req.body, MOCK_SECRET);
    if (req.body.signature !== expectedSig) {
      return res.status(401).json({ error: { message: 'Invalid upload signature' } });
    }
    assert.equal(req.body.type, 'authenticated');
    const fullPublicId = `${req.body.folder}/${req.body.public_id}`;
    assets.set(fullPublicId, {
      buffer: req.file.buffer,
      folder: req.body.folder,
      resourceType: req.params.rtype,
      type: req.body.type
    });
    return res.json({
      public_id: fullPublicId,
      resource_type: req.params.rtype,
      format: path.extname(req.file.originalname || '').replace(/^\./, '') || (req.params.rtype === 'raw' ? 'pdf' : 'png'),
      type: 'authenticated',
      secure_url: `https://res.cloudinary.com/${MOCK_CLOUD}/${req.params.rtype}/authenticated/${fullPublicId}`
    });
  });

  mockCloudApp.get('/v1_1/:cloud/:rtype/download', (req, res) => {
    if (req.params.cloud !== MOCK_CLOUD || req.query.api_key !== MOCK_KEY) {
      return res.status(401).send('Unauthorized');
    }
    const expectedSig = storageProvider.generateCloudinarySignature(req.query, MOCK_SECRET);
    if (req.query.signature !== expectedSig) {
      return res.status(401).send('Invalid download signature');
    }
    if (Number(req.query.expires_at || 0) < Math.floor(Date.now() / 1000)) {
      return res.status(403).send('Signed URL expired');
    }
    const item = assets.get(String(req.query.public_id || ''));
    if (!item) return res.status(404).send('Not found');
    return res.status(200).send(item.buffer);
  });

  mockCloudApp.post('/v1_1/:cloud/:rtype/destroy', express.urlencoded({ extended: false }), (req, res) => {
    if (req.params.cloud !== MOCK_CLOUD || req.body.api_key !== MOCK_KEY) {
      return res.status(401).json({ error: { message: 'Unauthorized' } });
    }
    const expectedSig = storageProvider.generateCloudinarySignature(req.body, MOCK_SECRET);
    if (req.body.signature !== expectedSig) {
      return res.status(401).json({ error: { message: 'Invalid signature' } });
    }
    const key = String(req.body.public_id || '');
    const existed = assets.delete(key);
    destroyedKeys.push(key);
    return res.json({ result: existed ? 'ok' : 'not found' });
  });

  const Tenant = require('../src/models/Tenant');
  const User = require('../src/models/User');
  const Interest = require('../src/models/Interest');
  const userRoutes = require('../src/routes/userRoutes');
  const fileRoutes = require('../src/routes/fileRoutes');

  const testApp = express();
  testApp.use(express.json());
  testApp.use('/api/users', userRoutes);
  testApp.use('/uploads', fileRoutes);
  testApp.use('/api/files', fileRoutes);
  testApp.use((err, req, res, next) => handleControllerError(res, err, 'Task12TestApp'));

  let mockServer;
  let appServer;
  const savedEnv = {
    STORAGE_PROVIDER: process.env.STORAGE_PROVIDER,
    CLOUDINARY_CLOUD_NAME: process.env.CLOUDINARY_CLOUD_NAME,
    CLOUDINARY_API_KEY: process.env.CLOUDINARY_API_KEY,
    CLOUDINARY_API_SECRET: process.env.CLOUDINARY_API_SECRET,
    CLOUDINARY_FOLDER_PREFIX: process.env.CLOUDINARY_FOLDER_PREFIX,
    CLOUDINARY_UPLOAD_BASE_URL: process.env.CLOUDINARY_UPLOAD_BASE_URL,
    CLOUDINARY_TIMEOUT_MS: process.env.CLOUDINARY_TIMEOUT_MS
  };

  const stamp = Date.now();
  const createdTenantIds = [];

  try {
    mockServer = await new Promise((resolve) => {
      const s = mockCloudApp.listen(0, '127.0.0.1', () => resolve(s));
    });
    const mockPort = mockServer.address().port;

    appServer = await new Promise((resolve) => {
      const s = testApp.listen(0, '127.0.0.1', () => resolve(s));
    });
    const testBase = `http://127.0.0.1:${appServer.address().port}`;

    process.env.STORAGE_PROVIDER = 'cloudinary';
    process.env.CLOUDINARY_CLOUD_NAME = MOCK_CLOUD;
    process.env.CLOUDINARY_API_KEY = MOCK_KEY;
    process.env.CLOUDINARY_API_SECRET = MOCK_SECRET;
    process.env.CLOUDINARY_FOLDER_PREFIX = 'matrimony_test';
    process.env.CLOUDINARY_UPLOAD_BASE_URL = `http://127.0.0.1:${mockPort}`;
    process.env.CLOUDINARY_TIMEOUT_MS = '350';

    await mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/matrimony_saas');

    const [tenantA, tenantB] = await Promise.all([
      Tenant.create({
        name: `Storage Agency A ${stamp}`,
        subdomain: `stor-a-${stamp}`,
        contact: { email: `contact-a-${stamp}@example.com` },
        isActive: true,
        saasSubscription: { plan: 'enterprise', status: 'active', expiresAt: new Date(Date.now() + 30 * 86400000) }
      }),
      Tenant.create({
        name: `Storage Agency B ${stamp}`,
        subdomain: `stor-b-${stamp}`,
        contact: { email: `contact-b-${stamp}@example.com` },
        isActive: true,
        saasSubscription: { plan: 'enterprise', status: 'active', expiresAt: new Date(Date.now() + 30 * 86400000) }
      })
    ]);
    createdTenantIds.push(tenantA._id, tenantB._id);

    const basePersonal = (firstName, gender = 'female') => ({
      firstName,
      lastName: 'StorageTest',
      gender,
      dob: new Date('1995-05-15')
    });

    const [adminA, ownerA, peerA, adminB] = await Promise.all([
      User.create({
        tenantId: tenantA._id,
        role: 'tenant_admin',
        email: `admin-a-${stamp}@example.com`,
        phone: `+9199001${String(stamp).slice(-5)}`,
        personal: basePersonal('AdminA', 'male'),
        passwordHash: 'hash',
        status: 'active'
      }),
      User.create({
        tenantId: tenantA._id,
        role: 'member',
        email: `owner-a-${stamp}@example.com`,
        phone: `+9199002${String(stamp).slice(-5)}`,
        personal: basePersonal('OwnerA', 'female'),
        passwordHash: 'hash',
        status: 'active',
        privacy: { photoVisibility: 'request_only' }
      }),
      User.create({
        tenantId: tenantA._id,
        role: 'member',
        email: `peer-a-${stamp}@example.com`,
        phone: `+9199003${String(stamp).slice(-5)}`,
        personal: basePersonal('PeerA', 'male'),
        passwordHash: 'hash',
        status: 'active'
      }),
      User.create({
        tenantId: tenantB._id,
        role: 'tenant_admin',
        email: `admin-b-${stamp}@example.com`,
        phone: `+9199004${String(stamp).slice(-5)}`,
        personal: basePersonal('AdminB', 'male'),
        passwordHash: 'hash',
        status: 'active'
      })
    ]);

    const secret = process.env.JWT_SECRET || 'super_secret_jwt_key_for_matrimony_saas_2026';
    const tokAdminA = jwt.sign({ id: String(adminA._id), tenantId: String(tenantA._id), role: 'tenant_admin' }, secret);
    const tokOwnerA = jwt.sign({ id: String(ownerA._id), tenantId: String(tenantA._id), role: 'member' }, secret);
    const tokPeerA = jwt.sign({ id: String(peerA._id), tenantId: String(tenantA._id), role: 'member' }, secret);
    const tokAdminB = jwt.sign({ id: String(adminB._id), tenantId: String(tenantB._id), role: 'tenant_admin' }, secret);

    const hOwnerA = { Authorization: `Bearer ${tokOwnerA}`, 'x-tenant-subdomain': tenantA.subdomain };
    const hAdminA = { Authorization: `Bearer ${tokAdminA}`, 'x-tenant-subdomain': tenantA.subdomain };
    const hPeerA = { Authorization: `Bearer ${tokPeerA}`, 'x-tenant-subdomain': tenantA.subdomain };
    const hAdminB = { Authorization: `Bearer ${tokAdminB}`, 'x-tenant-subdomain': tenantB.subdomain };

    // A) Upload photo in Cloudinary mode -> verifies authenticated tenant folder, canonical URL, DB metadata & secret isolation
    const fd1 = new FormData();
    fd1.append('photo', new Blob([validPng], { type: 'image/png' }), 'avatar.png');
    const upPhotoRes = await fetch(`${testBase}/api/users/upload-photo`, {
      method: 'POST',
      headers: hOwnerA,
      body: fd1
    });
    const upPhotoBody = await upPhotoRes.json();
    assert.equal(upPhotoRes.status, 200, JSON.stringify(upPhotoBody));
    assert.equal(upPhotoBody.storageProvider, 'cloudinary');
    assert.ok(upPhotoBody.photoUrl.startsWith(`/uploads/tenants/${tenantA._id}/photos/`));
    assert.equal(JSON.stringify(upPhotoBody).includes(MOCK_SECRET), false);
    const savedPhoto1 = upPhotoBody.user.photos[0];
    assert.equal(savedPhoto1.storageProvider, 'cloudinary');
    assert.ok(savedPhoto1.storageKey.startsWith(`matrimony_test/tenants/${tenantA._id}/photos/`));
    assert.equal(assets.has(savedPhoto1.storageKey), true);

    // Private photo respects Task 3 restrictions across Cloudinary delivery
    assert.equal((await fetch(`${testBase}${savedPhoto1.url}`)).status, 401);
    assert.equal((await fetch(`${testBase}${savedPhoto1.url}`, { headers: hPeerA })).status, 403);
    assert.equal((await fetch(`${testBase}${savedPhoto1.url}`, { headers: hAdminB })).status, 403);
    const ownerPhotoGet = await fetch(`${testBase}${savedPhoto1.url}`, { headers: hOwnerA });
    assert.equal(ownerPhotoGet.status, 200);
    assert.deepEqual(Buffer.from(await ownerPhotoGet.arrayBuffer()), validPng);

    // B) Upload KYC PDF in Cloudinary mode -> verifies raw/authenticated KYC tenant folder & Task 3 admin/owner access
    const fdKyc = new FormData();
    fdKyc.append('idType', 'Passport');
    fdKyc.append('document', new Blob([validPdf], { type: 'application/pdf' }), 'passport.pdf');
    const upKycRes = await fetch(`${testBase}/api/users/upload-kyc`, {
      method: 'POST',
      headers: hOwnerA,
      body: fdKyc
    });
    const upKycBody = await upKycRes.json();
    assert.equal(upKycRes.status, 200, JSON.stringify(upKycBody));
    assert.equal(upKycBody.storageProvider, 'cloudinary');
    const kycKey1 = upKycBody.user.verification.idDocumentStorage.storageKey;
    assert.ok(kycKey1.startsWith(`matrimony_test/tenants/${tenantA._id}/kyc/`));
    assert.equal(assets.has(kycKey1), true);

    assert.equal((await fetch(`${testBase}${upKycBody.idDocumentUrl}`)).status, 401);
    assert.equal((await fetch(`${testBase}${upKycBody.idDocumentUrl}`, { headers: hPeerA })).status, 403);
    assert.equal((await fetch(`${testBase}${upKycBody.idDocumentUrl}`, { headers: hAdminB })).status, 403);
    const adminKycGet = await fetch(`${testBase}${upKycBody.idDocumentUrl}`, { headers: hAdminA });
    assert.equal(adminKycGet.status, 200);
    assert.equal(adminKycGet.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(Buffer.from(await adminKycGet.arrayBuffer()), validPdf);

    // C) Reject invalid file types, spoofed magic bytes, mismatched extension & oversized files (>5MB)
    const spoofFd = new FormData();
    spoofFd.append('photo', new Blob([Buffer.from('<html>not an image</html>')], { type: 'image/png' }), 'evil.png');
    assert.equal(
      (await fetch(`${testBase}/api/users/upload-photo`, { method: 'POST', headers: hOwnerA, body: spoofFd })).status,
      400
    );

    const mismatchExtFd = new FormData();
    mismatchExtFd.append('photo', new Blob([validPng], { type: 'image/png' }), 'fake.html');
    assert.equal(
      (await fetch(`${testBase}/api/users/upload-photo`, { method: 'POST', headers: hOwnerA, body: mismatchExtFd })).status,
      400
    );

    const pdfAsPhotoFd = new FormData();
    pdfAsPhotoFd.append('photo', new Blob([validPdf], { type: 'application/pdf' }), 'doc.pdf');
    assert.equal(
      (await fetch(`${testBase}/api/users/upload-photo`, { method: 'POST', headers: hOwnerA, body: pdfAsPhotoFd })).status,
      400
    );

    const oversizedBuf = Buffer.concat([validPng, Buffer.alloc(5 * 1024 * 1024 + 64, 0)]);
    const overFd = new FormData();
    overFd.append('photo', new Blob([oversizedBuf], { type: 'image/png' }), 'huge.png');
    assert.equal(
      (await fetch(`${testBase}/api/users/upload-photo`, { method: 'POST', headers: hOwnerA, body: overFd })).status,
      400
    );

    // D) Provider failure & timeout do not save broken/temporary DB URLs
    mockMode = 'fail_upload';
    const failFd = new FormData();
    failFd.append('photo', new Blob([validJpg], { type: 'image/jpeg' }), 'fail.jpg');
    const failRes = await fetch(`${testBase}/api/users/upload-photo`, { method: 'POST', headers: hOwnerA, body: failFd });
    assert.equal(failRes.status, 502);
    assert.equal((await User.findById(ownerA._id)).photos.length, 1);

    mockMode = 'delay_upload';
    const timeoutFd = new FormData();
    timeoutFd.append('photo', new Blob([validJpg], { type: 'image/jpeg' }), 'slow.jpg');
    const timeoutRes = await fetch(`${testBase}/api/users/upload-photo`, { method: 'POST', headers: hOwnerA, body: timeoutFd });
    assert.equal(timeoutRes.status, 504);
    mockMode = 'ok';
    assert.equal((await User.findById(ownerA._id)).photos.length, 1);

    // E) DB-update failure triggers automatic orphan cleanup in Cloudinary
    const origFindByIdAndUpdate = User.findByIdAndUpdate;
    const assetsBeforeDbFail = assets.size;
    User.findByIdAndUpdate = () => ({
      select: () => Promise.reject(new Error('Simulated DB write error'))
    });
    try {
      const dbErrFd = new FormData();
      dbErrFd.append('photo', new Blob([validWebp], { type: 'image/webp' }), 'orphan.webp');
      const dbErrRes = await fetch(`${testBase}/api/users/upload-photo`, {
        method: 'POST',
        headers: hOwnerA,
        body: dbErrFd
      });
      assert.equal(dbErrRes.status, 500);
      assert.equal(assets.size, assetsBeforeDbFail);
    } finally {
      User.findByIdAndUpdate = origFindByIdAndUpdate;
    }

    // F) Replacing KYC document & deleting photos safely removes unreferenced files while keeping referenced ones
    const fdKyc2 = new FormData();
    fdKyc2.append('idType', 'Driving License');
    fdKyc2.append('document', new Blob([validPng], { type: 'image/png' }), 'license.png');
    const upKyc2Res = await fetch(`${testBase}/api/users/upload-kyc`, {
      method: 'POST',
      headers: hOwnerA,
      body: fdKyc2
    });
    const upKyc2Body = await upKyc2Res.json();
    assert.equal(upKyc2Res.status, 200);
    assert.equal(assets.has(kycKey1), false); // Old replaced KYC deleted!
    assert.equal(assets.has(upKyc2Body.user.verification.idDocumentStorage.storageKey), true);

    // Shared reference guard: attach same photoKey to peerA temporarily -> deleteStoredFileIfUnreferenced must NOT delete it
    await User.updateOne(
      { _id: peerA._id },
      { $set: { photos: [{ url: savedPhoto1.url, isProfilePicture: true, storageProvider: 'cloudinary', storageKey: savedPhoto1.storageKey }] } }
    );
    const delSharedRes = await fetch(`${testBase}/api/users/photos`, {
      method: 'DELETE',
      headers: { ...hOwnerA, 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: savedPhoto1.url })
    });
    assert.equal(delSharedRes.status, 200);
    assert.equal(assets.has(savedPhoto1.storageKey), true); // Preserved because peerA references it!

    // Now delete from peerA too -> file is unreferenced and MUST be deleted from Cloudinary
    const delPeerRes = await fetch(`${testBase}/api/users/photos`, {
      method: 'DELETE',
      headers: { ...hPeerA, 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: savedPhoto1.url })
    });
    assert.equal(delPeerRes.status, 200);
    assert.equal(assets.has(savedPhoto1.storageKey), false);

    // G) Local fallback upload + non-destructive migration to Cloudinary (preserves local files!)
    process.env.STORAGE_PROVIDER = 'local';
    const localPhotoFd = new FormData();
    localPhotoFd.append('photo', new Blob([validJpg], { type: 'image/jpeg' }), 'local-pic.jpg');
    const localPhotoRes = await fetch(`${testBase}/api/users/upload-photo`, {
      method: 'POST',
      headers: hOwnerA,
      body: localPhotoFd
    });
    const localPhotoBody = await localPhotoRes.json();
    assert.equal(localPhotoRes.status, 200);
    assert.equal(localPhotoBody.storageProvider, 'local');

    const localDiskPath = path.join(
      storageProvider.UPLOAD_ROOT,
      'tenants',
      String(tenantA._id),
      'photos',
      path.basename(localPhotoBody.photoUrl)
    );
    assert.equal(fs.existsSync(localDiskPath), true);

    // Dry-run migration leaves DB unchanged
    const dryStats = await migrateLocalUploads({ dryRun: true, tenantId: tenantA._id });
    assert.equal(dryStats.photosMigrated, 1);
    assert.equal((await User.findById(ownerA._id)).photos[0].storageProvider, 'local');

    // Execute real migration -> uploads to Cloudinary, updates DB, preserves local file intact
    const migStats = await migrateLocalUploads({ dryRun: false, tenantId: tenantA._id });
    assert.equal(migStats.photosMigrated, 1);
    assert.equal(migStats.errors.length, 0);
    assert.equal(fs.existsSync(localDiskPath), true); // Source local file NOT deleted!

    const migratedUser = await User.findById(ownerA._id);
    assert.equal(migratedUser.photos[0].storageProvider, 'cloudinary');
    assert.equal(assets.has(migratedUser.photos[0].storageKey), true);

    // Re-running migration is idempotent
    const migRepeat = await migrateLocalUploads({ dryRun: false, tenantId: tenantA._id });
    assert.equal(migRepeat.photosMigrated, 0);
    assert.ok(migRepeat.skippedAlreadyCloud >= 2);

    // Authorized delivery continues seamlessly after migration from local -> Cloudinary
    const postMigGet = await fetch(`${testBase}${localPhotoBody.photoUrl}`, { headers: hOwnerA });
    assert.equal(postMigGet.status, 200);
    assert.deepEqual(Buffer.from(await postMigGet.arrayBuffer()), validJpg);

    // Silence unused Interest/destroyedKeys lint warnings if any
    assert.ok(Interest && destroyedKeys.length >= 2);
  } finally {
    if (appServer) await new Promise((r) => appServer.close(r));
    if (mockServer) await new Promise((r) => mockServer.close(r));

    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }

    if (createdTenantIds.length > 0) {
      await User.deleteMany({ tenantId: { $in: createdTenantIds } });
      await Tenant.deleteMany({ _id: { $in: createdTenantIds } });
      for (const tid of createdTenantIds) {
        fs.rmSync(path.join(storageProvider.UPLOAD_ROOT, 'tenants', String(tid)), {
          recursive: true,
          force: true
        });
      }
    }
    await mongoose.disconnect().catch(() => {});
  }
});

test('Task 13: email transport hardening, mock SMTP retries/timeouts, HTML escaping, OTP rollback & idempotent subscription alerts', async () => {
  const Tenant = require('../src/models/Tenant');
  const User = require('../src/models/User');
  const Notification = require('../src/models/Notification');
  const authRoutes = require('../src/routes/authRoutes');

  const savedEnv = {
    NODE_ENV: process.env.NODE_ENV,
    SMTP_HOST: process.env.SMTP_HOST,
    SMTP_PORT: process.env.SMTP_PORT,
    SMTP_USER: process.env.SMTP_USER,
    SMTP_PASS: process.env.SMTP_PASS,
    SMTP_MAX_RETRIES: process.env.SMTP_MAX_RETRIES,
    SMTP_RETRY_DELAY_MS: process.env.SMTP_RETRY_DELAY_MS,
    OTP_RESEND_COOLDOWN_MS: process.env.OTP_RESEND_COOLDOWN_MS
  };

  const sentMails = [];
  const createdTenantIds = [];
  let appServer;

  try {
    // 1) Partial SMTP config fails closed & NODE_ENV=production forbids dev preview fallback
    process.env.SMTP_HOST = 'smtp.partial.local';
    delete process.env.SMTP_USER;
    delete process.env.SMTP_PASS;
    mailer.setMailerTransportForTest(null);
    await assert.rejects(
      () => mailer.sendEmail({ to: 'user@example.com', subject: 'Test', text: 'Hi' }),
      (err) => err?.code === 'EMAIL_MISCONFIGURED' && err?.status === 503
    );

    delete process.env.SMTP_HOST;
    process.env.NODE_ENV = 'production';
    await assert.rejects(
      () => mailer.sendEmail({ to: 'user@example.com', subject: 'Prod Check', text: 'Hi' }),
      (err) => err?.code === 'EMAIL_NOT_CONFIGURED' && err?.status === 503
    );

    // 2) Redaction & header CRLF sanitization prevent secret/OTP exposure and header injection
    process.env.NODE_ENV = 'test';
    const redCfg = { user: 'smtp_user_1', pass: 'UltraSecretSmtpPass!99' };
    const cleanLog = mailer.redactEmailLogText(
      'Auth failed for smtp://smtp_user_1:UltraSecretSmtpPass!99@mail.local otp=654321 password=secret',
      redCfg,
      ['654321']
    );
    assert.equal(cleanLog.includes('UltraSecretSmtpPass!99'), false);
    assert.equal(cleanLog.includes('654321'), false);

    // 3) Mock transport verify(), transient retry recovery & permanent failure fail-fast
    let verifyShouldFail = false;
    let sendPlan = 'ok';
    let sendAttemptCount = 0;
    mailer.setMailerTransportForTest({
      verify: async () => {
        if (verifyShouldFail) {
          const e = new Error('Login rejected for smtp_user_1 using UltraSecretSmtpPass!99');
          e.code = 'EAUTH';
          e.responseCode = 535;
          throw e;
        }
        return true;
      },
      sendMail: async (mail) => {
        sendAttemptCount += 1;
        if (sendPlan === 'transient_once' && sendAttemptCount === 1) {
          const e = new Error('Transient socket timeout');
          e.code = 'ETIMEDOUT';
          throw e;
        }
        if (sendPlan === 'permanent_535') {
          const e = new Error('535 Authentication failed for smtp_user_1:UltraSecretSmtpPass!99');
          e.responseCode = 535;
          throw e;
        }
        if (sendPlan === 'always_timeout') {
          const e = new Error('Connection timed out');
          e.code = 'ETIMEDOUT';
          throw e;
        }
        sentMails.push(mail);
        return { messageId: `mock_${sentMails.length}` };
      }
    });

    process.env.SMTP_MAX_RETRIES = '2';
    process.env.SMTP_RETRY_DELAY_MS = '15';
    assert.equal((await mailer.verifyEmailConnection()).ok, true);
    verifyShouldFail = true;
    process.env.SMTP_USER = 'smtp_user_1';
    process.env.SMTP_PASS = 'UltraSecretSmtpPass!99';
    const failVerify = await mailer.verifyEmailConnection();
    assert.equal(failVerify.ok, false);
    assert.equal(failVerify.message.includes('UltraSecretSmtpPass!99'), false);
    delete process.env.SMTP_USER;
    delete process.env.SMTP_PASS;

    sendPlan = 'transient_once';
    sendAttemptCount = 0;
    const retriedRes = await mailer.sendEmail({
      to: 'recipient@example.com',
      brandName: 'Royal\r\nBcc:evil@attacker.com',
      subject: 'Retry\nCheck',
      text: 'Delivered after transient outage'
    });
    assert.equal(retriedRes.attempts, 2);
    assert.equal(sentMails[sentMails.length - 1].from.includes('\r'), false);
    assert.equal(sentMails[sentMails.length - 1].from.includes('\n'), false);
    assert.equal(sentMails[sentMails.length - 1].subject, 'Retry Check');

    sendPlan = 'permanent_535';
    sendAttemptCount = 0;
    await assert.rejects(
      () => mailer.sendEmail({ to: 'recipient@example.com', subject: 'FailFast', text: 'Hi' }),
      (err) => err?.code === 'EMAIL_DELIVERY_FAILED' && err?.status === 503
    );
    assert.equal(sendAttemptCount, 1); // Never retries permanent 535 auth failures

    sendPlan = 'always_timeout';
    sendAttemptCount = 0;
    await assert.rejects(
      () => mailer.sendEmail({ to: 'recipient@example.com', subject: 'TimeoutCheck', text: 'Hi' }),
      (err) => err?.code === 'EMAIL_DELIVERY_TRANSIENT_FAILURE' && err?.status === 503
    );
    assert.equal(sendAttemptCount, 3); // 1 initial + 2 retries

    // 4) HTML escaping & mobile-responsive branding check (and zero OTP in subject)
    const xssOtpMail = emailTemplates.buildOtpEmail({
      portalName: 'Royal <script>alert(1)</script> Agency',
      primaryColor: 'javascript:alert(1)',
      firstName: '<img src=x onerror=alert(1)>',
      otp: '987654',
      purpose: 'email_verification'
    });
    assert.equal(xssOtpMail.subject.includes('987654'), false);
    assert.equal(xssOtpMail.html.includes('<script>'), false);
    assert.equal(xssOtpMail.html.includes('<img src=x'), false);
    assert.ok(xssOtpMail.html.includes('name="viewport"'));
    assert.ok(xssOtpMail.html.includes('max-width:600px'));
    assert.ok(xssOtpMail.html.includes('#E11D48')); // Sanitized invalid color fallback

    // 5) OTP HTTP delivery failure rolls back DB OTP & returns 503 instead of false 200 success
    await mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/matrimony_saas');
    const stamp = Date.now();
    const [tenantX, tenantY] = await Promise.all([
      Tenant.create({
        name: `Email Tenant X ${stamp}`,
        subdomain: `mailx-${stamp}`,
        contact: { email: `contact-x-${stamp}@example.com` },
        branding: { colors: { primary: '#1D4ED8', secondary: '#4F46E5', accent: '#F59E0B' } },
        isActive: true,
        saasSubscription: {
          plan: 'starter',
          status: 'active',
          expiresAt: new Date(Date.now() + 2 * 86400000) // Within 3-day expiring reminder window
        }
      }),
      Tenant.create({
        name: `Email Tenant Y ${stamp}`,
        subdomain: `maily-${stamp}`,
        contact: { email: `contact-y-${stamp}@example.com` },
        isActive: true,
        saasSubscription: {
          plan: 'enterprise',
          status: 'active',
          expiresAt: new Date(Date.now() + 30 * 86400000)
        }
      })
    ]);
    createdTenantIds.push(tenantX._id, tenantY._id);

    const [adminX1, adminX2, memberX, adminY] = await Promise.all([
      User.create({
        tenantId: tenantX._id,
        role: 'tenant_admin',
        email: `adminx1-${stamp}@example.com`,
        phone: `+9188001${String(stamp).slice(-5)}`,
        personal: { firstName: 'AdminOne', lastName: 'X', gender: 'male', dob: new Date('1990-01-01') },
        passwordHash: 'hash',
        status: 'active'
      }),
      User.create({
        tenantId: tenantX._id,
        role: 'tenant_admin',
        email: `adminx2-${stamp}@example.com`,
        phone: `+9188002${String(stamp).slice(-5)}`,
        personal: { firstName: 'AdminTwo', lastName: 'X', gender: 'female', dob: new Date('1991-01-01') },
        passwordHash: 'hash',
        status: 'active'
      }),
      User.create({
        tenantId: tenantX._id,
        role: 'member',
        email: `memberx-${stamp}@example.com`,
        phone: `+9188003${String(stamp).slice(-5)}`,
        personal: { firstName: 'MemberX', lastName: 'User', gender: 'female', dob: new Date('1994-03-10') },
        verification: { isEmailVerified: false },
        passwordHash: 'hash',
        status: 'active'
      }),
      User.create({
        tenantId: tenantY._id,
        role: 'tenant_admin',
        email: `adminy-${stamp}@example.com`,
        phone: `+9188004${String(stamp).slice(-5)}`,
        personal: { firstName: 'AdminY', lastName: 'Y', gender: 'male', dob: new Date('1989-02-02') },
        passwordHash: 'hash',
        status: 'active'
      })
    ]);

    const secret = process.env.JWT_SECRET || 'super_secret_jwt_key_for_matrimony_saas_2026';
    const memberTok = jwt.sign({ id: String(memberX._id), tenantId: String(tenantX._id), role: 'member' }, secret);
    const memberHeaders = {
      Authorization: `Bearer ${memberTok}`,
      'Content-Type': 'application/json',
      'x-tenant-subdomain': tenantX.subdomain
    };

    const testApp = express();
    testApp.use(express.json());
    testApp.use('/api/auth', authRoutes);
    appServer = await new Promise((resolve) => {
      const s = testApp.listen(0, '127.0.0.1', () => resolve(s));
    });
    const mailTestBase = `http://127.0.0.1:${appServer.address().port}`;

    // Force email failure -> OTP endpoint returns 503 AND rolls back undelivered DB OTP + LastSentAt
    sendPlan = 'permanent_535';
    const failedOtpSend = await fetch(`${mailTestBase}/api/auth/send-email-otp`, {
      method: 'POST',
      headers: memberHeaders
    });
    const failedOtpBody = await failedOtpSend.json();
    assert.equal(failedOtpSend.status, 503);
    assert.equal(failedOtpBody.success, false);
    assert.equal(failedOtpBody.devPreviewOtp, undefined);

    const dbAfterFail = await User.findById(memberX._id).select('+security.emailOtpHash +security.emailOtpLastSentAt');
    assert.equal(dbAfterFail.security?.emailOtpHash, undefined);
    assert.equal(dbAfterFail.security?.emailOtpLastSentAt, null);

    // Recover email transport -> immediate retry succeeds & delivers exclusively to memberX.email
    sendPlan = 'ok';
    sentMails.length = 0;
    const okOtpSend = await fetch(`${mailTestBase}/api/auth/send-email-otp`, {
      method: 'POST',
      headers: memberHeaders
    });
    const okOtpBody = await okOtpSend.json();
    assert.equal(okOtpSend.status, 200);
    assert.equal(sentMails.length, 1);
    assert.equal(sentMails[0].to, memberX.email);
    assert.equal(sentMails[0].subject.includes(okOtpBody.devPreviewOtp || 'NEVER'), false);
    assert.ok(sentMails[0].html.includes(tenantX.name));
    assert.ok(sentMails[0].html.includes('#1D4ED8'));

    // Failed forgot-password delivery does not report false success & leaves no active OTP
    sendPlan = 'permanent_535';
    const failForgot = await fetch(`${mailTestBase}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-tenant-subdomain': tenantX.subdomain },
      body: JSON.stringify({ loginIdentifier: memberX.email })
    });
    assert.equal(failForgot.status, 503);
    const dbResetAfterFail = await User.findById(memberX._id).select('+security.resetPasswordOtpHash');
    assert.equal(dbResetAfterFail.security?.resetPasswordOtpHash, undefined);

    // 6) Subscription alert resilience: partial email failure preserves in-app notifications & avoids duplicate sends on retry
    sentMails.length = 0;
    mailer.setMailerTransportForTest({
      verify: async () => true,
      sendMail: async (mail) => {
        if (mail.to === adminX2.email) {
          const e = new Error('550 Temporary recipient mailbox reject');
          e.responseCode = 550;
          throw e;
        }
        sentMails.push(mail);
        return { messageId: `sub_${sentMails.length}` };
      }
    });

    const partialRun = await runSubscriptionMaintenanceJob({ now: new Date(), reminderDays: 3 });
    assert.equal(partialRun.failedTenants, 1);
    // In-app notifications WERE preserved for both Tenant X admins despite adminX2 email failure!
    const notifsAfterPartial = await Notification.find({ tenantId: tenantX._id }).lean();
    assert.equal(notifsAfterPartial.length, 2);
    // Tenant Y received zero Tenant X notifications or emails!
    assert.equal(await Notification.countDocuments({ tenantId: tenantY._id }), 0);
    assert.equal(sentMails.some((m) => m.to === adminY.email), false);

    const firstPassRecipients = sentMails.map((m) => m.to);
    assert.equal(firstPassRecipients.includes(adminX1.email), true);
    assert.equal(firstPassRecipients.includes(tenantX.contact.email), true);
    assert.equal(firstPassRecipients.includes(adminX2.email), false);

    // Recover adminX2 mailbox and retry maintenance job -> ONLY adminX2 gets emailed, ZERO duplicate in-app alerts!
    sentMails.length = 0;
    mailer.setMailerTransportForTest({
      verify: async () => true,
      sendMail: async (mail) => {
        sentMails.push(mail);
        return { messageId: `sub_retry_${sentMails.length}` };
      }
    });

    const retryRun = await runSubscriptionMaintenanceJob({ now: new Date(), reminderDays: 3 });
    assert.equal(retryRun.failedTenants, 0);
    assert.equal(retryRun.alertsExpiringSoon, 1);
    assert.deepEqual(sentMails.map((m) => m.to), [adminX2.email]); // Only previously-failed adminX2!
    assert.equal(await Notification.countDocuments({ tenantId: tenantX._id }), 2); // No duplicate in-app notifications!
  } finally {
    mailer.setMailerTransportForTest(null);
    if (appServer) await new Promise((r) => appServer.close(r));
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    if (createdTenantIds.length > 0) {
      await Notification.deleteMany({ tenantId: { $in: createdTenantIds } });
      await User.deleteMany({ tenantId: { $in: createdTenantIds } });
      await Tenant.deleteMany({ _id: { $in: createdTenantIds } });
    }
    await mongoose.disconnect().catch(() => {});
  }
});

test('Task 14: production JWT secret startup protection, CORS allowlists, and agency subdomain validation', async () => {
  const savedEnv = {
    NODE_ENV: process.env.NODE_ENV,
    JWT_SECRET: process.env.JWT_SECRET,
    CLIENT_URL: process.env.CLIENT_URL,
    CORS_ALLOWED_ORIGINS: process.env.CORS_ALLOWED_ORIGINS,
    CORS_ORIGINS: process.env.CORS_ORIGINS,
    CORS_ALLOW_TENANT_SUBDOMAINS: process.env.CORS_ALLOW_TENANT_SUBDOMAINS,
    ROOT_DOMAIN: process.env.ROOT_DOMAIN
  };

  let corsServer;
  try {
    // 1) JWT_SECRET validation unit & real backend startup enforcement (missing, placeholder, weak, valid)
    assert.equal(validateJwtSecret(undefined, { isProduction: true }).code, 'JWT_SECRET_MISSING');
    assert.equal(validateJwtSecret('   ', { isProduction: true }).code, 'JWT_SECRET_MISSING');
    assert.equal(
      validateJwtSecret('super_secret_jwt_key_for_matrimony_saas_2026', { isProduction: true }).code,
      'JWT_SECRET_INSECURE'
    );
    assert.equal(
      validateJwtSecret('replace_with_a_strong_random_secret', { isProduction: true }).code,
      'JWT_SECRET_INSECURE'
    );
    assert.equal(validateJwtSecret('short_key_123', { isProduction: true }).code, 'JWT_SECRET_WEAK');
    assert.equal(validateJwtSecret('a'.repeat(40), { isProduction: true }).code, 'JWT_SECRET_WEAK');

    const validProdSecret = 'test_only_prod_jwt_secret_' + crypto.randomBytes(20).toString('hex');
    const validRes = validateJwtSecret(validProdSecret, { isProduction: true });
    assert.equal(validRes.ok, true);
    assert.equal(validRes.usingDevFallback, false);

    // Non-production keeps local development fallback cleanly
    delete process.env.JWT_SECRET;
    process.env.NODE_ENV = 'development';
    assert.equal(typeof getJwtSecret(), 'string');

    // Real backend startup (`src/server.js`) MUST fail immediately in NODE_ENV=production on missing or insecure JWT_SECRET
    const runStartupProbe = (extraEnv) => {
      const env = { ...process.env, ...extraEnv };
      return spawnSync(process.execPath, ['src/server.js'], {
        cwd: path.join(__dirname, '..'),
        env,
        encoding: 'utf8',
        timeout: 8000
      });
    };

    const bootMissingJwt = runStartupProbe({
      NODE_ENV: 'production',
      JWT_SECRET: '',
      CLIENT_URL: 'https://portal.example.com'
    });
    assert.notEqual(bootMissingJwt.status, 0);
    assert.ok((bootMissingJwt.stderr || '').includes('JWT_SECRET'));

    const insecureProbeSecret = 'changeme';
    const bootInsecureJwt = runStartupProbe({
      NODE_ENV: 'production',
      JWT_SECRET: insecureProbeSecret,
      CLIENT_URL: 'https://portal.example.com'
    });
    assert.notEqual(bootInsecureJwt.status, 0);
    // Secret value itself must never appear in startup failure output
    assert.equal((bootInsecureJwt.stderr + bootInsecureJwt.stdout).includes(validProdSecret), false);

    const weakSecretForLeakCheck = 'short_leak_probe_999';
    const bootWeakJwt = runStartupProbe({
      NODE_ENV: 'production',
      JWT_SECRET: weakSecretForLeakCheck,
      CLIENT_URL: 'https://portal.example.com'
    });
    assert.notEqual(bootWeakJwt.status, 0);
    assert.equal((bootWeakJwt.stderr + bootWeakJwt.stdout).includes(weakSecretForLeakCheck), false);

    // 2) CORS strict allowlists, multiple origins, wildcard rejection & credentialed Express + Socket handling
    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = validProdSecret;
    process.env.CLIENT_URL = 'https://app.matrimonysaas.example';
    process.env.CORS_ALLOWED_ORIGINS = '*';
    delete process.env.CORS_ORIGINS;
    assert.throws(() => assertProductionSecurityConfig(), /Wildcard "\*" CORS origin/);

    delete process.env.CLIENT_URL;
    delete process.env.CORS_ALLOWED_ORIGINS;
    assert.throws(() => assertProductionSecurityConfig(), /at least one explicit trusted origin/);

    process.env.CLIENT_URL = 'https://portal.example.com';
    process.env.CORS_ALLOWED_ORIGINS = 'https://admin.example.com, https://partner.example.com';
    const cfgOk = assertProductionSecurityConfig();
    assert.equal(cfgOk.mode, 'production');
    assert.equal(cfgOk.explicitOriginsCount, 3);
    assert.deepEqual(parseAllowedOrigins().origins.sort(), [
      'https://admin.example.com',
      'https://partner.example.com',
      'https://portal.example.com'
    ]);

    const corsApp = express();
    corsApp.use(cors(createCorsOptions()));
    corsApp.get('/ping', (req, res) => res.json({ ok: true }));
    corsApp.use((err, req, res, next) => handleControllerError(res, err, 'CorsTest'));
    corsServer = await new Promise((resolve) => {
      const s = corsApp.listen(0, '127.0.0.1', () => resolve(s));
    });
    const corsBase = `http://127.0.0.1:${corsServer.address().port}`;

    // Configured trusted origins succeed with reflected ACAO + ACAC: true (never wildcard '*')
    for (const trustedOrigin of ['https://portal.example.com', 'https://admin.example.com', 'https://partner.example.com']) {
      const okRes = await fetch(`${corsBase}/ping`, { headers: { Origin: trustedOrigin } });
      assert.equal(okRes.status, 200);
      assert.equal(okRes.headers.get('access-control-allow-origin'), trustedOrigin);
      assert.notEqual(okRes.headers.get('access-control-allow-origin'), '*');
      assert.equal(okRes.headers.get('access-control-allow-credentials'), 'true');
    }

    // Unknown origin is strictly rejected (403) without ACAO header
    const badCorsRes = await fetch(`${corsBase}/ping`, { headers: { Origin: 'https://evil-attacker.com' } });
    assert.equal(badCorsRes.status, 403);
    assert.equal(badCorsRes.headers.get('access-control-allow-origin'), null);

    // Non-credentialed requests without Origin header still succeed cleanly
    assert.equal((await fetch(`${corsBase}/ping`)).status, 200);

    // Socket.io CORS callback rejects unknown origins and accepts configured origins
    const socketCors = createSocketCorsOptions();
    await new Promise((resolve, reject) => {
      socketCors.origin('https://admin.example.com', (err, ok) => {
        if (err || !ok) return reject(new Error('Expected admin.example.com allowed on Socket CORS'));
        resolve();
      });
    });
    await new Promise((resolve, reject) => {
      socketCors.origin('https://evil-attacker.com', (err, ok) => {
        if (!err || ok) return reject(new Error('Expected unknown origin denied on Socket CORS'));
        resolve();
      });
    });

    // Local development origins allowed ONLY outside production
    assert.equal(isOriginAllowed('http://localhost:3000', { isProduction: true }).allowed, false);
    assert.equal(isOriginAllowed('http://localhost:3000', { isProduction: false }).allowed, true);
    assert.equal(isOriginAllowed('http://royal.localhost:3000', { isProduction: false }).allowed, true);
    assert.equal(isOriginAllowed('https://evil-attacker.com', { isProduction: false }).allowed, false);

    // 3) Centralized reserved-subdomain blocklist & strict validation rules
    const requiredReserved = ['www', 'api', 'admin', 'super-admin', 'app', 'mail', 'support', 'static', 'assets', 'cdn', 'dashboard'];
    for (const word of requiredReserved) {
      assert.equal(RESERVED_SUBDOMAINS.has(word), true);
      const r1 = validateAgencySubdomain(word);
      assert.equal(r1.ok, false);
      assert.equal(r1.code, 'RESERVED_SUBDOMAIN');
      const rUpper = validateAgencySubdomain(`  ${word.toUpperCase()}  `);
      assert.equal(rUpper.ok, false);
      assert.equal(rUpper.code, 'RESERVED_SUBDOMAIN');
    }

    // Malformed / leading/trailing hyphens / invalid characters / non-string
    for (const invalidSub of ['', 'ab', 'a'.repeat(41), '-royal', 'royal-', 'royal--wed', 'roy$al', 'my_site', 'my site', 123, { $ne: 'royal' }]) {
      assert.equal(validateAgencySubdomain(invalidSub).ok, false, `Expected rejection for ${JSON.stringify(invalidSub)}`);
    }

    // Case-insensitive normalization on valid agency subdomain
    const validSubCheck = validateAgencySubdomain('  Royal-Matrimony01  ');
    assert.equal(validSubCheck.ok, true);
    assert.equal(validSubCheck.subdomain, 'royal-matrimony01');
  } finally {
    if (corsServer) await new Promise((r) => corsServer.close(r));
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('Task 15: Super Admin B2B revenue analytics, MRR, payment ledger, archive, audit logs & admin password reset', async () => {
  const Tenant = require('../src/models/Tenant');
  const User = require('../src/models/User');
  const Payment = require('../src/models/Payment');
  const SuperAdminAuditLog = require('../src/models/SuperAdminAuditLog');
  const superAdminRoutes = require('../src/routes/superAdminRoutes');
  const tenantRoutes = require('../src/routes/tenantRoutes');
  const authRoutes = require('../src/routes/authRoutes');
  const bcrypt = require('bcryptjs');

  const stamp = Date.now();
  const createdTenantIds = [];
  let appServer;
  const capturedEmails = [];
  const prevNodeEnv = process.env.NODE_ENV;
  const prevJwtSecret = process.env.JWT_SECRET;
  const prevSuperEmail = process.env.SUPER_ADMIN_EMAIL;
  const prevSuperPass = process.env.SUPER_ADMIN_PASSWORD;

  try {
    await mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/matrimony_saas');

    const app = express();
    app.use(express.json());
    app.use('/api/super-admin', superAdminRoutes);
    app.use('/api/tenants', tenantRoutes);
    app.use('/api/auth', authRoutes);
    app.use((err, req, res, next) => handleControllerError(res, err, 'Task15App'));

    appServer = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const base = `http://127.0.0.1:${appServer.address().port}`;

    mailer.setMailerTransportForTest({
      verify: async () => true,
      sendMail: async (mail) => {
        capturedEmails.push(mail);
        return { messageId: `t15_${capturedEmails.length}` };
      }
    });

    const superTok = jwt.sign(
      { role: 'super_admin', email: 'owner@matrimonysaas.com' },
      getJwtSecret(),
      { expiresIn: '1h' }
    );
    const superHeaders = { Authorization: `Bearer ${superTok}`, 'Content-Type': 'application/json' };

    const baselineOverview = await fetch(`${base}/api/super-admin/overview`, { headers: superHeaders }).then((r) =>
      r.json()
    );
    assert.equal(baselineOverview.success, true);
    const baseMrr = Number(baselineOverview.stats.activeMrrUsd || 0);
    const baseRevenue = Number(baselineOverview.stats.verifiedSaasRevenueUsd || 0);

    // Create 3 test agencies: Monthly Starter, Annual Enterprise, and Trial (no paid invoice)
    const futureExpiry = new Date(Date.now() + 90 * 86400000);
    const [tenantM, tenantY, tenantT] = await Promise.all([
      Tenant.create({
        name: `T15 Monthly ${stamp}`,
        subdomain: `t15mo-${stamp}`,
        contact: { email: `contact-m-${stamp}@example.com` },
        isActive: true,
        saasSubscription: { plan: 'starter', status: 'active', billingCycle: 'monthly', expiresAt: futureExpiry }
      }),
      Tenant.create({
        name: `T15 Yearly ${stamp}`,
        subdomain: `t15yr-${stamp}`,
        contact: { email: `contact-y-${stamp}@example.com` },
        isActive: true,
        saasSubscription: { plan: 'enterprise', status: 'active', billingCycle: 'yearly', expiresAt: futureExpiry }
      }),
      Tenant.create({
        name: `T15 Trial ${stamp}`,
        subdomain: `t15tr-${stamp}`,
        contact: { email: `contact-t-${stamp}@example.com` },
        isActive: true,
        saasSubscription: { plan: 'trial', status: 'trialing', billingCycle: 'monthly', expiresAt: futureExpiry }
      })
    ]);
    createdTenantIds.push(tenantM._id, tenantY._id, tenantT._id);

    const oldPassHash = await bcrypt.hash('OldAdminPass!123', 10);
    const [adminM, memberM, adminY] = await Promise.all([
      User.create({
        tenantId: tenantM._id,
        role: 'tenant_admin',
        email: `admin-m-${stamp}@example.com`,
        phone: `+9197001${String(stamp).slice(-5)}`,
        personal: { firstName: 'AdminM', lastName: 'Agency', gender: 'male', dob: new Date('1990-01-01') },
        passwordHash: oldPassHash,
        status: 'active'
      }),
      User.create({
        tenantId: tenantM._id,
        role: 'member',
        email: `member-m-${stamp}@example.com`,
        phone: `+9197002${String(stamp).slice(-5)}`,
        personal: { firstName: 'MemberM', lastName: 'User', gender: 'female', dob: new Date('1995-02-02') },
        passwordHash: oldPassHash,
        status: 'active'
      }),
      User.create({
        tenantId: tenantY._id,
        role: 'tenant_admin',
        email: `admin-y-${stamp}@example.com`,
        phone: `+9197003${String(stamp).slice(-5)}`,
        personal: { firstName: 'AdminY', lastName: 'Agency', gender: 'female', dob: new Date('1991-03-03') },
        passwordHash: oldPassHash,
        status: 'active'
      })
    ]);

    const adminMTok = jwt.sign({ id: String(adminM._id), tenantId: String(tenantM._id), role: 'tenant_admin' }, getJwtSecret());
    const memberMTok = jwt.sign({ id: String(memberM._id), tenantId: String(tenantM._id), role: 'member' }, getJwtSecret());

    // Seed mixed B2B SaaS payments (paid monthly, paid yearly, failed, pending/created, refunded, duplicate webhook ref) + B2C INR payment
    const janDate = new Date('2029-01-15T12:00:00.000Z');
    const febDate = new Date('2029-02-15T12:00:00.000Z');
    await Payment.collection.insertMany([
      {
        tenantId: tenantM._id,
        userId: adminM._id,
        billingScope: 'b2b_saas',
        saasPlan: 'starter',
        billingCycle: 'monthly',
        planName: 'Starter Monthly',
        amount: 49,
        currency: 'USD',
        durationDays: 30,
        provider: 'stripe',
        gatewayMode: 'sandbox',
        gatewayPaymentId: `gw_dup_${stamp}`,
        receiptNumber: `SAAS-M-${stamp}`,
        transactionRef: `txn_m1_${stamp}`,
        paidAt: febDate,
        status: 'paid',
        createdAt: febDate,
        updatedAt: febDate
      },
      {
        tenantId: tenantY._id,
        userId: adminY._id,
        billingScope: 'b2b_saas',
        saasPlan: 'enterprise',
        billingCycle: 'yearly',
        planName: 'Enterprise Yearly',
        amount: 3830,
        currency: 'USD',
        durationDays: 365,
        provider: 'razorpay',
        gatewayMode: 'sandbox',
        gatewayPaymentId: `gw_yr_${stamp}`,
        receiptNumber: `SAAS-Y-${stamp}`,
        transactionRef: `txn_y1_${stamp}`,
        paidAt: janDate,
        status: 'paid',
        createdAt: janDate,
        updatedAt: janDate
      },
      {
        tenantId: tenantM._id,
        userId: adminM._id,
        billingScope: 'b2b_saas',
        saasPlan: 'growth',
        billingCycle: 'monthly',
        planName: 'Failed SaaS Upgrade',
        amount: 149,
        currency: 'USD',
        durationDays: 30,
        provider: 'stripe',
        gatewayMode: 'sandbox',
        transactionRef: `txn_fail_${stamp}`,
        status: 'failed',
        createdAt: febDate,
        updatedAt: febDate
      },
      {
        tenantId: tenantY._id,
        userId: adminY._id,
        billingScope: 'b2b_saas',
        saasPlan: 'enterprise',
        billingCycle: 'monthly',
        planName: 'Pending SaaS Checkout',
        amount: 399,
        currency: 'USD',
        durationDays: 30,
        provider: 'stripe',
        gatewayMode: 'sandbox',
        transactionRef: `txn_pend_${stamp}`,
        status: 'created',
        createdAt: febDate,
        updatedAt: febDate
      },
      {
        tenantId: tenantM._id,
        userId: adminM._id,
        billingScope: 'b2b_saas',
        saasPlan: 'starter',
        billingCycle: 'monthly',
        planName: 'Refunded SaaS Invoice',
        amount: 49,
        currency: 'USD',
        durationDays: 30,
        provider: 'razorpay',
        gatewayMode: 'sandbox',
        transactionRef: `txn_ref_${stamp}`,
        status: 'refunded',
        paidAt: febDate,
        createdAt: febDate,
        updatedAt: febDate
      },
      {
        tenantId: tenantM._id,
        userId: memberM._id,
        billingScope: 'b2c_member',
        planType: 'platinum',
        planName: 'Platinum B2C',
        amount: 5999,
        currency: 'INR',
        contactCreditsAdded: 100,
        durationDays: 180,
        provider: 'razorpay',
        gatewayMode: 'sandbox',
        transactionRef: `txn_b2c_${stamp}`,
        paidAt: febDate,
        status: 'paid',
        createdAt: febDate,
        updatedAt: febDate
      }
    ]);

    // Verify duplicate payment gateway reference is rejected at DB level AND webhook replay does not double-count
    await assert.rejects(
      () =>
        Payment.create({
          tenantId: tenantM._id,
          userId: adminM._id,
          billingScope: 'b2b_saas',
          saasPlan: 'starter',
          billingCycle: 'monthly',
          planName: 'Duplicate Webhook Attempt',
          amount: 49,
          currency: 'USD',
          durationDays: 30,
          provider: 'stripe',
          gatewayMode: 'sandbox',
          gatewayPaymentId: `gw_dup_${stamp}`,
          transactionRef: `txn_m1_dup_${stamp}`,
          status: 'paid'
        }),
      (err) => err?.code === 11000
    );
    const paidM1Doc = await Payment.findOne({ transactionRef: `txn_m1_${stamp}` }).lean();
    const { fulfillSaasSubscriptionPayment } = require('../src/controllers/tenantController');
    const dupFulfill = await fulfillSaasSubscriptionPayment(paidM1Doc._id, {
      gatewayPaymentId: `gw_dup_${stamp}`
    });
    assert.equal(dupFulfill.alreadyProcessed, true);

    // 1) Overview B2B revenue separation, monthly/annual MRR accuracy & date-range filtering
    const afterOverview = await fetch(`${base}/api/super-admin/overview`, { headers: superHeaders }).then((r) =>
      r.json()
    );
    assert.equal(afterOverview.success, true);
    const revDelta = Math.round((afterOverview.stats.verifiedSaasRevenueUsd - baseRevenue) * 100) / 100;
    assert.equal(revDelta, 49 + 3830); // Failed (149), pending (399), refunded (49), B2C (5999), and duplicate webhook ALL excluded!

    const expectedAddedMrr = Math.round((49 + 3830 / 12) * 100) / 100; // 49 + 319.17 = 368.17
    const actualAddedMrr = Math.round((afterOverview.stats.activeMrrUsd - baseMrr) * 100) / 100;
    assert.equal(actualAddedMrr, expectedAddedMrr);

    // Date-range filtering isolates 2029-02 ($49 monthly, 1 failed, 1 pending, 1 refunded) from 2029-01 ($3830 yearly)
    const febOnlyOverview = await fetch(
      `${base}/api/super-admin/overview?startDate=2029-02-01&endDate=2029-02-28`,
      { headers: superHeaders }
    ).then((r) => r.json());
    assert.equal(febOnlyOverview.stats.verifiedSaasRevenueUsd, 49);
    assert.equal(febOnlyOverview.stats.monthlyBillingRevenueUsd, 49);
    assert.equal(febOnlyOverview.stats.yearlyBillingRevenueUsd, 0);
    assert.equal(febOnlyOverview.stats.failedSaasPaymentsCount, 1);
    assert.equal(febOnlyOverview.stats.failedSaasAmountUsd, 149);
    assert.equal(febOnlyOverview.stats.pendingSaasPaymentsCount, 1);
    assert.equal(febOnlyOverview.stats.refundedSaasPaymentsCount, 1);

    const janOnlyOverview = await fetch(
      `${base}/api/super-admin/overview?startDate=2029-01-01&endDate=2029-01-31`,
      { headers: superHeaders }
    ).then((r) => r.json());
    assert.equal(janOnlyOverview.stats.verifiedSaasRevenueUsd, 3830);
    assert.equal(janOnlyOverview.stats.yearlyBillingRevenueUsd, 3830);
    assert.equal(janOnlyOverview.stats.monthlyBillingRevenueUsd, 0);

    // Reject invalid date filter
    assert.equal(
      (await fetch(`${base}/api/super-admin/overview?startDate=2029-05-01&endDate=2029-01-01`, { headers: superHeaders }))
        .status,
      400
    );

    // 2) B2B Payment Ledger auth, filters, pagination & B2C exclusion
    assert.equal((await fetch(`${base}/api/super-admin/payments`)).status, 401);
    assert.equal(
      (await fetch(`${base}/api/super-admin/payments`, { headers: { Authorization: `Bearer ${adminMTok}` } })).status,
      403
    );
    assert.equal(
      (await fetch(`${base}/api/super-admin/payments`, { headers: { Authorization: `Bearer ${memberMTok}` } })).status,
      403
    );

    const ledgerTenantM = await fetch(
      `${base}/api/super-admin/payments?tenantId=${tenantM._id}&page=1&limit=2`,
      { headers: superHeaders }
    ).then((r) => r.json());
    assert.equal(ledgerTenantM.success, true);
    assert.equal(ledgerTenantM.pagination.limit, 2);
    assert.equal(ledgerTenantM.payments.length, 2);
    assert.equal(ledgerTenantM.pagination.total, 3); // Paid M ($49), Failed ($149), Refunded ($49) — B2C INR 5999 excluded!
    assert.equal(ledgerTenantM.summary.totalCollectedUsd, 49);
    assert.equal(ledgerTenantM.summary.failedCount, 1);
    assert.equal(ledgerTenantM.summary.refundedCount, 1);
    assert.equal(ledgerTenantM.payments.every((p) => p.billingScope === 'b2b_saas'), true);

    const ledgerSearchRes = await fetch(
      `${base}/api/super-admin/payments?search=${encodeURIComponent(`SAAS-Y-${stamp}`)}`,
      { headers: superHeaders }
    ).then((r) => r.json());
    assert.equal(ledgerSearchRes.payments.length, 1);
    assert.equal(ledgerSearchRes.payments[0].tenant.subdomain, tenantY.subdomain);

    // 3) Tenant Admin Password Reset initiation, non-leakage, cross-tenant block, expiry, single-use & audit trail
    assert.equal(
      (
        await fetch(`${base}/api/super-admin/tenants/${tenantM._id}/reset-admin-password`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${adminMTok}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({})
        })
      ).status,
      403
    );

    // Initiate in production env to verify zero token leakage in API JSON
    const prodJwt = `prod_t15_${crypto.randomBytes(20).toString('hex')}`;
    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = prodJwt;
    const superProdTok = jwt.sign({ role: 'super_admin', email: 'owner@matrimonysaas.com' }, prodJwt);
    capturedEmails.length = 0;

    const resetInitRes = await fetch(`${base}/api/super-admin/tenants/${tenantM._id}/reset-admin-password`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${superProdTok}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ adminUserId: String(adminM._id) })
    });
    const resetInitBody = await resetInitRes.json();
    assert.equal(resetInitRes.status, 200, JSON.stringify(resetInitBody));
    assert.equal(capturedEmails.length, 1);
    assert.equal(capturedEmails[0].to, adminM.email);

    const matchResetUrl = capturedEmails[0].text.match(/resetToken=([a-f0-9]{64})/i);
    assert.ok(matchResetUrl && matchResetUrl[1], 'Expected raw resetToken inside dispatched email');
    const rawResetToken = matchResetUrl[1];
    assert.equal(JSON.stringify(resetInitBody).includes(rawResetToken), false); // NEVER leaked in API response!

    const adminDbAfterInit = await User.findById(adminM._id).select(
      '+security.adminResetTokenHash +security.adminResetInitiatedBy +security.adminResetInitiatedAt'
    );
    assert.notEqual(adminDbAfterInit.security.adminResetTokenHash, rawResetToken);
    assert.equal(adminDbAfterInit.security.adminResetInitiatedBy, 'owner@matrimonysaas.com');

    // Cross-tenant attempt using tenantM's token on tenantY subdomain fails cleanly
    const crossTenantReset = await fetch(`${base}/api/tenants/admin/complete-password-reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-tenant-subdomain': tenantY.subdomain },
      body: JSON.stringify({ token: rawResetToken, newPassword: 'NewSecureAdminPass!99' })
    });
    assert.equal(crossTenantReset.status, 400);

    // Valid completion succeeds once, updates password, and immediately invalidates token (reuse fails 400)
    const okComplete = await fetch(`${base}/api/tenants/admin/complete-password-reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-tenant-subdomain': tenantM.subdomain },
      body: JSON.stringify({ token: rawResetToken, newPassword: 'NewSecureAdminPass!99' })
    });
    assert.equal(okComplete.status, 200);

    const reuseReset = await fetch(`${base}/api/tenants/admin/complete-password-reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-tenant-subdomain': tenantM.subdomain },
      body: JSON.stringify({ token: rawResetToken, newPassword: 'AnotherPass!111' })
    });
    assert.equal(reuseReset.status, 400);

    const loginWithNewPass = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-tenant-subdomain': tenantM.subdomain },
      body: JSON.stringify({ loginIdentifier: adminM.email, password: 'NewSecureAdminPass!99' })
    });
    assert.equal(loginWithNewPass.status, 200);

    // Expired reset token rejected cleanly
    const resetInit2 = await fetch(`${base}/api/super-admin/tenants/${tenantM._id}/reset-admin-password`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${superProdTok}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    assert.equal(resetInit2.status, 200);
    const rawToken2 = capturedEmails[capturedEmails.length - 1].text.match(/resetToken=([a-f0-9]{64})/i)[1];
    await User.updateOne({ _id: adminM._id }, { $set: { 'security.adminResetExpires': new Date(Date.now() - 60000) } });
    const expiredComplete = await fetch(`${base}/api/tenants/admin/complete-password-reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-tenant-subdomain': tenantM.subdomain },
      body: JSON.stringify({ token: rawToken2, newPassword: 'ExpiredShouldFail!1' })
    });
    assert.equal(expiredComplete.status, 400);

    // 4) Safe Soft-Archive, Data Preservation, Restore & Audit Log Verification
    process.env.NODE_ENV = prevNodeEnv;
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;

    const noConfirmArch = await fetch(`${base}/api/super-admin/tenants/${tenantM._id}`, {
      method: 'DELETE',
      headers: superHeaders,
      body: JSON.stringify({})
    });
    assert.equal(noConfirmArch.status, 400);

    const doArchive = await fetch(`${base}/api/super-admin/tenants/${tenantM._id}`, {
      method: 'DELETE',
      headers: superHeaders,
      body: JSON.stringify({ confirmSubdomain: tenantM.subdomain, reason: 'Contract ended cleanly' })
    });
    assert.equal(doArchive.status, 200);

    // Portal config is rejected when archived, yet Payment & User rows are 100% preserved!
    assert.equal((await fetch(`${base}/api/tenants/config/${tenantM.subdomain}`)).status, 403);
    assert.equal(await Payment.countDocuments({ tenantId: tenantM._id }), 4);
    assert.equal(await User.countDocuments({ tenantId: tenantM._id }), 2);

    // Plain reactivation fails until explicitly restored; restore succeeds cleanly
    const plainReactivate = await fetch(`${base}/api/super-admin/tenants/${tenantM._id}`, {
      method: 'PUT',
      headers: superHeaders,
      body: JSON.stringify({ isActive: true })
    });
    assert.equal(plainReactivate.status, 400);

    const restoreRes = await fetch(`${base}/api/super-admin/tenants/${tenantM._id}`, {
      method: 'PUT',
      headers: superHeaders,
      body: JSON.stringify({ restoreArchived: true, status: 'active' })
    });
    assert.equal(restoreRes.status, 200);

    // Audit logs recorded reset initiation, reset completion, archive, and restore cleanly
    assert.equal((await fetch(`${base}/api/super-admin/audit-logs`)).status, 401);
    assert.equal(
      (await fetch(`${base}/api/super-admin/audit-logs`, { headers: { Authorization: `Bearer ${adminMTok}` } })).status,
      403
    );
    const auditRes = await fetch(`${base}/api/super-admin/audit-logs?tenantId=${tenantM._id}`, { headers: superHeaders }).then(
      (r) => r.json()
    );
    assert.equal(auditRes.success, true);
    const actionSet = new Set(auditRes.logs.map((l) => l.action));
    assert.equal(actionSet.has('tenant_admin_password_reset_initiated'), true);
    assert.equal(actionSet.has('tenant_admin_password_reset_completed'), true);
    assert.equal(actionSet.has('tenant_archived'), true);
    assert.equal(actionSet.has('tenant_restored'), true);

    // Super Admin login rejects missing or insecure placeholder environment credentials
    delete process.env.SUPER_ADMIN_EMAIL;
    delete process.env.SUPER_ADMIN_PASSWORD;
    const unconfiguredSuperLogin = await fetch(`${base}/api/super-admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'superadmin@matrimonysaas.com', password: 'superadmin123' })
    });
    assert.equal(unconfiguredSuperLogin.status, 503);

    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = `test_prod_jwt_${crypto.randomBytes(24).toString('hex')}`;
    process.env.SUPER_ADMIN_EMAIL = `owner-${stamp}@example.com`;
    process.env.SUPER_ADMIN_PASSWORD = 'superadmin123';
    const weakProdSuperLogin = await fetch(`${base}/api/super-admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `owner-${stamp}@example.com`, password: 'superadmin123' })
    });
    assert.equal(weakProdSuperLogin.status, 503);

    const strongTestSuperPass = `StrongSuper_${crypto.randomBytes(10).toString('hex')}!`;
    process.env.SUPER_ADMIN_PASSWORD = strongTestSuperPass;
    const badSuperCreds = await fetch(`${base}/api/super-admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `owner-${stamp}@example.com`, password: 'wrong-password' })
    });
    assert.equal(badSuperCreds.status, 401);

    const okProdSuperLogin = await fetch(`${base}/api/super-admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `owner-${stamp}@example.com`, password: strongTestSuperPass })
    });
    assert.equal(okProdSuperLogin.status, 200);
  } finally {
    mailer.setMailerTransportForTest(null);
    process.env.NODE_ENV = prevNodeEnv;
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
    if (prevSuperEmail === undefined) delete process.env.SUPER_ADMIN_EMAIL;
    else process.env.SUPER_ADMIN_EMAIL = prevSuperEmail;
    if (prevSuperPass === undefined) delete process.env.SUPER_ADMIN_PASSWORD;
    else process.env.SUPER_ADMIN_PASSWORD = prevSuperPass;
    if (appServer) await new Promise((r) => appServer.close(r));
    if (createdTenantIds.length > 0) {
      await SuperAdminAuditLog.deleteMany({ tenantId: { $in: createdTenantIds } });
      await Payment.deleteMany({ tenantId: { $in: createdTenantIds } });
      await User.deleteMany({ tenantId: { $in: createdTenantIds } });
      await Tenant.deleteMany({ _id: { $in: createdTenantIds } });
    }
    await mongoose.disconnect().catch(() => {});
  }
});

test('Task 16: health/readiness endpoints and cross-process distributed job lock coordination', async () => {
  const stamp = Date.now();
  const crossJobName = `cross_proc_lock_${stamp}`;
  const staleJobName = `cross_proc_stale_${stamp}`;
  const serverDir = path.join(__dirname, '..');
  const mongoUri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/matrimony_saas';

  // 1) Health Liveness vs Readiness HTTP verification (disconnected, throwing, and live connected)
  let mockDbState = { ready: false, status: 'disconnected' };
  let shouldThrow = false;
  const probeApp = express();
  probeApp.use(
    createHealthRouter({
      checkDb: async () => {
        if (shouldThrow) {
          throw new Error('Sensitive mongodb://admin:supersecret@cluster0.internal:27017 error');
        }
        return mockDbState;
      }
    })
  );
  const probeServer = http.createServer(probeApp);
  await new Promise((resolve) => probeServer.listen(0, '127.0.0.1', resolve));
  const probePort = probeServer.address().port;
  const probeBase = `http://127.0.0.1:${probePort}`;

  try {
    // Disconnected DB -> /health/live stays 200; /health/ready & /health return 503 safely
    const liveWhileDown = await fetch(`${probeBase}/health/live`);
    const liveBody = await liveWhileDown.json();
    assert.equal(liveWhileDown.status, 200);
    assert.equal(liveBody.status, 'live');
    assert.equal(liveBody.check, 'liveness');

    const readyWhileDown = await fetch(`${probeBase}/health/ready`);
    const readyDownBody = await readyWhileDown.json();
    assert.equal(readyWhileDown.status, 503);
    assert.equal(readyDownBody.status, 'not_ready');
    assert.equal(readyDownBody.checks.database, 'disconnected');

    const legacyHealthDown = await fetch(`${probeBase}/health`);
    assert.equal(legacyHealthDown.status, 503);

    // Thrown DB check error must return 503 without leaking connection string/credentials
    shouldThrow = true;
    const readyErrRes = await fetch(`${probeBase}/health/ready`);
    const readyErrText = await readyErrRes.text();
    assert.equal(readyErrRes.status, 503);
    assert.equal(readyErrText.includes('mongodb://'), false);
    assert.equal(readyErrText.includes('supersecret'), false);
    assert.equal(readyErrText.includes('cluster0'), false);
    shouldThrow = false;

    // Real Mongoose readiness check: connected -> 200, disconnected -> 503
    await mongoose.connect(mongoUri);
    const liveDbCheck = await checkDatabaseReadiness();
    assert.equal(liveDbCheck.ready, true);
    assert.equal(liveDbCheck.status, 'connected');

    mockDbState = liveDbCheck;
    const readyUp = await fetch(`${probeBase}/health/ready`);
    const readyUpBody = await readyUp.json();
    assert.equal(readyUp.status, 200);
    assert.equal(readyUpBody.status, 'ready');
    assert.equal(readyUpBody.checks.database, 'connected');

    const legacyUp = await fetch(`${probeBase}/health`);
    const legacyUpBody = await legacyUp.json();
    assert.equal(legacyUp.status, 200);
    assert.equal(legacyUpBody.status, 'online');

    await mongoose.disconnect();
    const downDbCheck = await checkDatabaseReadiness();
    assert.equal(downDbCheck.ready, false);
    mockDbState = downDbCheck;
    const readyAfterDisconnect = await fetch(`${probeBase}/health/ready`);
    assert.equal(readyAfterDisconnect.status, 503);
  } finally {
    await new Promise((r) => probeServer.close(r));
  }

  // 2) Genuine cross-process distributed job lock test across separate Node OS child processes
  const spawnLockWorker = ({ jobName, ownerId, startAtMs, holdMs }) =>
    new Promise((resolve, reject) => {
      const workerCode = `
        const mongoose = require('mongoose');
        const { runLockedJob } = require('./src/jobs/scheduler');
        (async () => {
          await mongoose.connect(process.env.MONGO_URI);
          const waitMs = Number(process.env.START_AT_MS) - Date.now();
          if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
          const res = await runLockedJob({
            jobName: process.env.JOB_NAME,
            ownerId: process.env.OWNER_ID,
            lockTtlMs: 30000,
            handler: async () => {
              await new Promise((r) => setTimeout(r, Number(process.env.HOLD_MS) || 450));
              return { markedExpired: 1 };
            }
          });
          process.stdout.write(JSON.stringify({ pid: process.pid, ownerId: process.env.OWNER_ID, res }));
          await mongoose.disconnect();
        })().catch(async (err) => {
          await mongoose.disconnect().catch(() => {});
          console.error(err);
          process.exit(1);
        });
      `;

      const child = spawn(process.execPath, ['-e', workerCode], {
        cwd: serverDir,
        env: {
          ...process.env,
          MONGO_URI: mongoUri,
          JOB_NAME: jobName,
          OWNER_ID: ownerId,
          START_AT_MS: String(startAtMs),
          HOLD_MS: String(holdMs)
        },
        stdio: ['ignore', 'pipe', 'pipe']
      });

      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => {
        stdout += d.toString();
      });
      child.stderr.on('data', (d) => {
        stderr += d.toString();
      });
      child.on('error', reject);
      child.on('close', (code) => {
        if (code !== 0) {
          return reject(new Error(`Worker ${ownerId} exited ${code}: ${stderr || stdout}`));
        }
        try {
          const lines = stdout.trim().split(/\r?\n/);
          const jsonLine = lines[lines.length - 1];
          return resolve(JSON.parse(jsonLine));
        } catch (err) {
          return reject(new Error(`Failed to parse worker output (${stdout}): ${err.message}`));
        }
      });
    });

  await mongoose.connect(mongoUri);
  try {
    await JobExecution.deleteMany({ jobName: { $in: [crossJobName, staleJobName] } });

    // Launch 4 separate Node OS processes racing at a synchronized barrier
    const raceStartAt = Date.now() + 900;
    const raceResults = await Promise.all([
      spawnLockWorker({ jobName: crossJobName, ownerId: `os_proc_0_${stamp}`, startAtMs: raceStartAt, holdMs: 550 }),
      spawnLockWorker({ jobName: crossJobName, ownerId: `os_proc_1_${stamp}`, startAtMs: raceStartAt, holdMs: 550 }),
      spawnLockWorker({ jobName: crossJobName, ownerId: `os_proc_2_${stamp}`, startAtMs: raceStartAt, holdMs: 550 }),
      spawnLockWorker({ jobName: crossJobName, ownerId: `os_proc_3_${stamp}`, startAtMs: raceStartAt, holdMs: 550 })
    ]);

    assert.equal(new Set(raceResults.map((r) => r.pid)).size, 4);
    const crossWinners = raceResults.filter((r) => r.res?.ok === true);
    const crossSkipped = raceResults.filter(
      (r) => r.res?.skipped === true && r.res?.reason === 'locked_by_another_instance'
    );
    assert.equal(crossWinners.length, 1);
    assert.equal(crossSkipped.length, 3);

    const completedCrossDoc = await JobExecution.findOne({ jobName: crossJobName }).lean();
    assert.equal(completedCrossDoc.status, 'idle');
    assert.equal(completedCrossDoc.lockedUntil, null);
    assert.equal(completedCrossDoc.runCount, 1);

    // Expired lock from a crashed process is reclaimed by strictly 1 OS process
    await JobExecution.create({
      jobName: staleJobName,
      status: 'running',
      ownerId: `crashed_dead_pid_${stamp}`,
      lockedUntil: new Date(Date.now() - 10000),
      lastStartedAt: new Date(Date.now() - 40000),
      runCount: 1
    });

    const staleStartAt = Date.now() + 900;
    const staleResults = await Promise.all([
      spawnLockWorker({ jobName: staleJobName, ownerId: `recovery_0_${stamp}`, startAtMs: staleStartAt, holdMs: 500 }),
      spawnLockWorker({ jobName: staleJobName, ownerId: `recovery_1_${stamp}`, startAtMs: staleStartAt, holdMs: 500 }),
      spawnLockWorker({ jobName: staleJobName, ownerId: `recovery_2_${stamp}`, startAtMs: staleStartAt, holdMs: 500 })
    ]);

    assert.equal(new Set(staleResults.map((r) => r.pid)).size, 3);
    assert.equal(staleResults.filter((r) => r.res?.ok === true).length, 1);
    assert.equal(
      staleResults.filter((r) => r.res?.skipped === true && r.res?.reason === 'locked_by_another_instance').length,
      2
    );

    const staleAfterDoc = await JobExecution.findOne({ jobName: staleJobName }).lean();
    assert.equal(staleAfterDoc.status, 'idle');
    assert.equal(staleAfterDoc.lockedUntil, null);
    assert.equal(staleAfterDoc.runCount, 2);
    assert.equal(staleAfterDoc.lastAffectedCount, 1);
  } finally {
    await JobExecution.deleteMany({ jobName: { $in: [crossJobName, staleJobName] } }).catch(() => {});
    await mongoose.disconnect().catch(() => {});
  }
});

test('live API integration: forgot/reset password, email OTP, privacy enforcement, and B2B SaaS upgrades', async (t) => {
  let serverOnline = false;
  try {
    const health = await fetch(`${API_BASE}/health`);
    serverOnline = health.ok;
  } catch {
    serverOnline = false;
  }

  if (!serverOnline) {
    if (process.env.REQUIRE_LIVE_API === 'true') {
      assert.fail(`Live API at ${API_BASE} is offline while REQUIRE_LIVE_API=true`);
    }
    t.skip(`Backend API at ${API_BASE} not reachable; skipping live integration test.`);
    return;
  }

  const tempSub = `suite${Date.now()}`;
  const otherSub = `suiteother${Date.now()}`;
  const tenantHeaders = { 'Content-Type': 'application/json', 'x-tenant-subdomain': tempSub };

  try {
    const onboard = await fetch(`${API_BASE}/api/tenants/onboard`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        companyName: 'Test Suite Agency',
        subdomain: tempSub,
        adminEmail: `admin@${tempSub}.com`,
        adminPassword: 'password123'
      })
    }).then((r) => r.json());
    assert.ok(onboard.adminToken, `Onboard failed: ${JSON.stringify(onboard)}`);
    const adminAuth = { ...tenantHeaders, Authorization: `Bearer ${onboard.adminToken}` };

    // Register 2 members (m1 female with strict privacy, m2 male)
    const m1 = await fetch(`${API_BASE}/api/auth/register`, {
      method: 'POST',
      headers: tenantHeaders,
      body: JSON.stringify({
        email: `m1@${tempSub}.com`,
        phone: '9911000001',
        password: 'password123',
        firstName: 'Neha',
        lastName: 'Kulkarni',
        gender: 'female',
        dob: '1997-03-11',
        religion: 'Hindu'
      })
    }).then((r) => r.json());
    assert.ok(m1.token);

    const m2 = await fetch(`${API_BASE}/api/auth/register`, {
      method: 'POST',
      headers: tenantHeaders,
      body: JSON.stringify({
        email: `m2@${tempSub}.com`,
        phone: '9911000002',
        password: 'password123',
        firstName: 'Vikram',
        lastName: 'Desai',
        gender: 'male',
        dob: '1995-07-22',
        religion: 'Hindu'
      })
    }).then((r) => r.json());
    assert.ok(m2.token);

    const m1Auth = { ...tenantHeaders, Authorization: `Bearer ${m1.token}` };
    const m2Auth = { ...tenantHeaders, Authorization: `Bearer ${m2.token}` };

    // 1. Email OTP Verification
    const otpReq = await fetch(`${API_BASE}/api/auth/send-email-otp`, {
      method: 'POST',
      headers: m1Auth
    }).then((r) => r.json());
    assert.equal(otpReq.success, true);
    assert.ok(otpReq.devPreviewOtp, 'Expected devPreviewOtp in local sandbox mode');

    const badEmailVerify = await fetch(`${API_BASE}/api/auth/verify-email-otp`, {
      method: 'POST',
      headers: m1Auth,
      body: JSON.stringify({ otp: '000000' })
    });
    assert.equal(badEmailVerify.status, 400);

    const goodEmailVerify = await fetch(`${API_BASE}/api/auth/verify-email-otp`, {
      method: 'POST',
      headers: m1Auth,
      body: JSON.stringify({ otp: otpReq.devPreviewOtp })
    }).then((r) => r.json());
    assert.equal(goodEmailVerify.user?.verification?.isEmailVerified, true);

    // 2. Forgot Password -> Reset Password
    const forgotRes = await fetch(`${API_BASE}/api/auth/forgot-password`, {
      method: 'POST',
      headers: tenantHeaders,
      body: JSON.stringify({ loginIdentifier: `m1@${tempSub}.com` })
    }).then((r) => r.json());
    assert.ok(forgotRes.devPreviewOtp, 'Expected reset OTP preview in non-prod sandbox');

    const resetRes = await fetch(`${API_BASE}/api/auth/reset-password`, {
      method: 'POST',
      headers: tenantHeaders,
      body: JSON.stringify({
        loginIdentifier: `m1@${tempSub}.com`,
        otp: forgotRes.devPreviewOtp,
        newPassword: 'resetpass123'
      })
    }).then((r) => r.json());
    assert.equal(resetRes.success, true);

    const relogin = await fetch(`${API_BASE}/api/auth/login`, {
      method: 'POST',
      headers: tenantHeaders,
      body: JSON.stringify({ loginIdentifier: `m1@${tempSub}.com`, password: 'resetpass123' })
    });
    assert.equal(relogin.status, 200);

    // 3. Privacy Enforcement (request_only photos + accepted_interests_only phone)
    await fetch(`${API_BASE}/api/users/profile`, {
      method: 'PUT',
      headers: m1Auth,
      body: JSON.stringify({
        photoUrl: '/uploads/private-test.jpg',
        privacy: { photoVisibility: 'request_only', phoneVisibility: 'accepted_interests_only' }
      })
    });

    const m2Search = await fetch(`${API_BASE}/api/users/search`, { headers: m2Auth }).then((r) => r.json());
    const m1Card = (m2Search.profiles || []).find((p) => p._id === m1.user._id);
    assert.equal(m1Card?.isPhotoLocked, true);
    assert.deepEqual(m1Card?.photos, []);

    const m2Detail = await fetch(`${API_BASE}/api/users/${m1.user._id}`, { headers: m2Auth }).then((r) => r.json());
    assert.equal(m2Detail.profile?.isContactLocked, true);
    assert.equal(m2Detail.profile?.isAcceptedOnlyContact, true);
    assert.equal(m2Detail.profile?.isPhotoLocked, true);

    const creditUnlockAttempt = await fetch(`${API_BASE}/api/users/${m1.user._id}/unlock-contact`, {
      method: 'POST',
      headers: m2Auth
    });
    assert.equal(creditUnlockAttempt.status, 403);

    // Send & accept interest -> unlocks photos and phone
    const sentInt = await fetch(`${API_BASE}/api/interests`, {
      method: 'POST',
      headers: m2Auth,
      body: JSON.stringify({ receiverId: m1.user._id })
    }).then((r) => r.json());
    await fetch(`${API_BASE}/api/interests/${sentInt.interest._id}/respond`, {
      method: 'PUT',
      headers: m1Auth,
      body: JSON.stringify({ status: 'accepted' })
    });

    const m2DetailAccepted = await fetch(`${API_BASE}/api/users/${m1.user._id}`, { headers: m2Auth }).then((r) => r.json());
    assert.equal(m2DetailAccepted.profile?.isContactLocked, false);
    assert.equal(m2DetailAccepted.profile?.isPhotoLocked, false);
    assert.equal(m2DetailAccepted.profile?.phone, '9911000001');

    // 4. B2B Agency SaaS Subscription Upgrade + Replay Idempotency + Webhook
    const saasOverview = await fetch(`${API_BASE}/api/tenants/admin/subscription`, { headers: adminAuth }).then((r) => r.json());
    assert.equal(saasOverview.subscription?.plan, 'trial');

    const saasOrder = await fetch(`${API_BASE}/api/tenants/admin/subscription/create-order`, {
      method: 'POST',
      headers: adminAuth,
      body: JSON.stringify({ plan: 'growth', billingCycle: 'monthly', provider: 'stripe' })
    }).then((r) => r.json());
    assert.ok(saasOrder.order?.orderId);

    const saasVerify = await fetch(`${API_BASE}/api/tenants/admin/subscription/verify-payment`, {
      method: 'POST',
      headers: adminAuth,
      body: JSON.stringify({
        orderId: saasOrder.order.orderId,
        sandboxConfirmToken: saasOrder.order.sandboxConfirmToken
      })
    }).then((r) => r.json());
    assert.equal(saasVerify.subscription?.plan, 'growth');
    assert.equal(saasVerify.subscription?.maxMembers, 3000);
    assert.equal(saasVerify.subscription?.status, 'active');

    // Upgrade via Razorpay webhook to enterprise
    const entOrder = await fetch(`${API_BASE}/api/tenants/admin/subscription/create-order`, {
      method: 'POST',
      headers: adminAuth,
      body: JSON.stringify({ plan: 'enterprise', billingCycle: 'yearly', provider: 'razorpay' })
    }).then((r) => r.json());

    const hookPayload = JSON.stringify({
      event: 'payment.captured',
      payload: { payment: { entity: { id: 'pay_ent_hook_1', order_id: entOrder.order.orderId } } }
    });
    const hookSig = crypto.createHmac('sha256', SANDBOX_SECRET).update(hookPayload).digest('hex');
    const hookRes = await fetch(`${API_BASE}/api/webhooks/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': hookSig },
      body: hookPayload
    }).then((r) => r.json());
    assert.equal(hookRes.alreadyProcessed, false);

    const saasAfterHook = await fetch(`${API_BASE}/api/tenants/admin/subscription`, { headers: adminAuth }).then((r) => r.json());
    assert.equal(saasAfterHook.subscription?.plan, 'enterprise');
    assert.equal(saasAfterHook.subscription?.billingCycle, 'yearly');
    assert.equal(saasAfterHook.invoices.length, 2);

    // Ensure B2B SaaS revenue did NOT pollute agency's B2C revenue counter
    const stats = await fetch(`${API_BASE}/api/tenants/admin/stats`, { headers: adminAuth }).then((r) => r.json());
    assert.equal(stats.stats?.b2cRevenue, 0);

    // 5. B2C Checkout Security: Old endpoint disabled, Auth/Tenant/User checks, Tamper prevention, Replay idempotency
    // Unauthenticated calls must return 401
    const unauthCheckout = await fetch(`${API_BASE}/api/users/membership/checkout`, {
      method: 'POST',
      headers: tenantHeaders,
      body: JSON.stringify({ planType: 'platinum' })
    });
    assert.equal(unauthCheckout.status, 401);

    const unauthOrder = await fetch(`${API_BASE}/api/users/membership/create-order`, {
      method: 'POST',
      headers: tenantHeaders,
      body: JSON.stringify({ planType: 'silver' })
    });
    assert.equal(unauthOrder.status, 401);

    // Vulnerable old endpoint must return 410 Gone for authenticated users & grant zero credits
    const legacyCheckout = await fetch(`${API_BASE}/api/users/membership/checkout`, {
      method: 'POST',
      headers: m2Auth,
      body: JSON.stringify({ planType: 'platinum' })
    });
    assert.equal(legacyCheckout.status, 410);

    // Creating an order with tampered amount/credits ignores client prices & uses server plan values
    const m2SilverRes = await fetch(`${API_BASE}/api/users/membership/create-order`, {
      method: 'POST',
      headers: m2Auth,
      body: JSON.stringify({
        planType: 'silver',
        provider: 'razorpay',
        amount: 1,
        contactCreditsAdded: 999
      })
    });
    const m2SilverOrder = await m2SilverRes.json();
    assert.equal(m2SilverRes.status, 201);
    assert.equal(m2SilverOrder.order?.amount, 1499);
    assert.equal(m2SilverOrder.order?.plan?.contactLimit, 15);

    // Cross-user within same tenant cannot verify another user's order
    const m1StealAttempt = await fetch(`${API_BASE}/api/users/membership/verify-payment`, {
      method: 'POST',
      headers: m1Auth,
      body: JSON.stringify({
        orderId: m2SilverOrder.order.orderId,
        sandboxConfirmToken: m2SilverOrder.order.sandboxConfirmToken
      })
    });
    assert.equal(m1StealAttempt.status, 404);

    // Cross-tenant token rejected with 403
    const otherOnboard = await fetch(`${API_BASE}/api/tenants/onboard`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        companyName: 'Other Tenant',
        subdomain: otherSub,
        adminEmail: `admin@${otherSub}.com`,
        adminPassword: 'password123'
      })
    }).then((r) => r.json());
    const otherCrossTenantVerify = await fetch(`${API_BASE}/api/users/membership/verify-payment`, {
      method: 'POST',
      headers: { ...tenantHeaders, Authorization: `Bearer ${otherOnboard.adminToken}` },
      body: JSON.stringify({ orderId: m2SilverOrder.order.orderId, signature: 'abc' })
    });
    assert.equal(otherCrossTenantVerify.status, 403);

    // B2B SaaS order ID cannot be verified via B2C endpoint
    const scopeMismatch = await fetch(`${API_BASE}/api/users/membership/verify-payment`, {
      method: 'POST',
      headers: adminAuth,
      body: JSON.stringify({ orderId: saasOrder.order.orderId, signature: 'abc' })
    });
    assert.equal(scopeMismatch.status, 404);

    // Tampered planType / amount / credits / forged signature rejected with 400
    const badPlanTamper = await fetch(`${API_BASE}/api/users/membership/verify-payment`, {
      method: 'POST',
      headers: m2Auth,
      body: JSON.stringify({
        orderId: m2SilverOrder.order.orderId,
        planType: 'platinum',
        sandboxConfirmToken: m2SilverOrder.order.sandboxConfirmToken
      })
    });
    assert.equal(badPlanTamper.status, 400);

    const badAmountTamper = await fetch(`${API_BASE}/api/users/membership/verify-payment`, {
      method: 'POST',
      headers: m2Auth,
      body: JSON.stringify({
        orderId: m2SilverOrder.order.orderId,
        amount: 1,
        sandboxConfirmToken: m2SilverOrder.order.sandboxConfirmToken
      })
    });
    assert.equal(badAmountTamper.status, 400);

    const badCreditsTamper = await fetch(`${API_BASE}/api/users/membership/verify-payment`, {
      method: 'POST',
      headers: m2Auth,
      body: JSON.stringify({
        orderId: m2SilverOrder.order.orderId,
        contactCreditsAdded: 500,
        sandboxConfirmToken: m2SilverOrder.order.sandboxConfirmToken
      })
    });
    assert.equal(badCreditsTamper.status, 400);

    const badSigVerify = await fetch(`${API_BASE}/api/users/membership/verify-payment`, {
      method: 'POST',
      headers: m2Auth,
      body: JSON.stringify({
        orderId: m2SilverOrder.order.orderId,
        paymentId: 'pay_forged_xyz',
        signature: 'forged_sig'
      })
    });
    assert.equal(badSigVerify.status, 400);

    // Successful verification with valid HMAC signature
    const silverSig = signOrderPayment(m2SilverOrder.order.orderId, 'pay_b2c_silver_1', SANDBOX_SECRET);
    const silverVerify = await fetch(`${API_BASE}/api/users/membership/verify-payment`, {
      method: 'POST',
      headers: m2Auth,
      body: JSON.stringify({
        orderId: m2SilverOrder.order.orderId,
        paymentId: 'pay_b2c_silver_1',
        signature: silverSig
      })
    }).then((r) => r.json());
    assert.equal(silverVerify.user?.membership?.planType, 'silver');
    assert.equal(silverVerify.user?.membership?.contactsRemaining, 15);
    assert.ok(silverVerify.payment?.receiptNumber?.startsWith('RCPT-'));

    // Duplicate sequential verification must be idempotent & add 0 credits
    const dupVerify = await fetch(`${API_BASE}/api/users/membership/verify-payment`, {
      method: 'POST',
      headers: m2Auth,
      body: JSON.stringify({
        orderId: m2SilverOrder.order.orderId,
        paymentId: 'pay_b2c_silver_1',
        signature: silverSig
      })
    }).then((r) => r.json());
    assert.equal(dupVerify.alreadyProcessed, true);
    assert.equal(dupVerify.user?.membership?.contactsRemaining, 15);

    // Concurrent parallel verifications on a fresh Gold order must credit +45 strictly once (15 + 45 = 60)
    const m2GoldOrder = await fetch(`${API_BASE}/api/users/membership/create-order`, {
      method: 'POST',
      headers: m2Auth,
      body: JSON.stringify({ planType: 'gold', provider: 'razorpay' })
    }).then((r) => r.json());

    await Promise.all([
      fetch(`${API_BASE}/api/users/membership/verify-payment`, {
        method: 'POST',
        headers: m2Auth,
        body: JSON.stringify({
          orderId: m2GoldOrder.order.orderId,
          paymentId: 'pay_b2c_gold_1',
          sandboxConfirmToken: m2GoldOrder.order.sandboxConfirmToken
        })
      }),
      fetch(`${API_BASE}/api/users/membership/verify-payment`, {
        method: 'POST',
        headers: m2Auth,
        body: JSON.stringify({
          orderId: m2GoldOrder.order.orderId,
          paymentId: 'pay_b2c_gold_1',
          sandboxConfirmToken: m2GoldOrder.order.sandboxConfirmToken
        })
      }),
      fetch(`${API_BASE}/api/users/membership/verify-payment`, {
        method: 'POST',
        headers: m2Auth,
        body: JSON.stringify({
          orderId: m2GoldOrder.order.orderId,
          paymentId: 'pay_b2c_gold_1',
          sandboxConfirmToken: m2GoldOrder.order.sandboxConfirmToken
        })
      })
    ]);

    const m2AfterConcurrent = await fetch(`${API_BASE}/api/auth/me`, { headers: m2Auth }).then((r) => r.json());
    assert.equal(m2AfterConcurrent.user?.membership?.contactsRemaining, 60);
    assert.equal(m2AfterConcurrent.user?.membership?.planType, 'gold');

    // Reusing consumed gatewayPaymentId ('pay_b2c_silver_1') on a new order must return 409 Conflict
    const m2PlatOrder = await fetch(`${API_BASE}/api/users/membership/create-order`, {
      method: 'POST',
      headers: m2Auth,
      body: JSON.stringify({ planType: 'platinum', provider: 'razorpay' })
    }).then((r) => r.json());
    const reuseSig = signOrderPayment(m2PlatOrder.order.orderId, 'pay_b2c_silver_1', SANDBOX_SECRET);
    const reuseRes = await fetch(`${API_BASE}/api/users/membership/verify-payment`, {
      method: 'POST',
      headers: m2Auth,
      body: JSON.stringify({
        orderId: m2PlatOrder.order.orderId,
        paymentId: 'pay_b2c_silver_1',
        signature: reuseSig
      })
    });
    assert.equal(reuseRes.status, 409);

    const m2Final = await fetch(`${API_BASE}/api/auth/me`, { headers: m2Auth }).then((r) => r.json());
    assert.equal(m2Final.user?.membership?.contactsRemaining, 60);

    // =========================================================================
    // Section 6: Task 2 — GET /api/interests Privacy, Credit & Access Guards
    // =========================================================================
    {
      const t2Nonce = String(Date.now()).slice(-6);
      const viewerGender = m2Final.user?.personal?.gender === 'male' ? 'male' : 'female';
      const targetGender = viewerGender === 'male' ? 'female' : 'male';
      const tinyPng = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
        'base64'
      );

      const t2Register = async (sub, label, gender, digit) => {
        const email = `t2_${label}_${t2Nonce}@example.com`;
        const phone = `97${digit}${t2Nonce}`.slice(0, 10);
        const res = await fetch(`${API_BASE}/api/auth/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-tenant-subdomain': sub },
          body: JSON.stringify({
            email,
            phone,
            password: 'Password123!',
            firstName: label,
            lastName: 'Tester',
            gender,
            dob: '1997-06-15',
            religion: 'Hindu'
          })
        });
        const body = await res.json();
        assert.equal(res.status, 201, `Failed registering ${label}: ${JSON.stringify(body)}`);
        return {
          id: String(body.user._id),
          email,
          phone,
          auth: { Authorization: `Bearer ${body.token}`, 'x-tenant-subdomain': sub },
          jsonAuth: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${body.token}`,
            'x-tenant-subdomain': sub
          }
        };
      };

      const t2SetPrivacy = async (member, photoVisibility, phoneVisibility) => {
        const res = await fetch(`${API_BASE}/api/users/profile`, {
          method: 'PUT',
          headers: member.jsonAuth,
          body: JSON.stringify({ privacy: { photoVisibility, phoneVisibility } })
        });
        const body = await res.json();
        assert.equal(res.status, 200, `Failed privacy update: ${JSON.stringify(body)}`);
      };

      const t2UploadPhoto = async (member) => {
        const form = new FormData();
        form.append('photo', new Blob([tinyPng], { type: 'image/png' }), 'photo.png');
        const res = await fetch(`${API_BASE}/api/users/upload-photo`, {
          method: 'POST',
          headers: member.auth,
          body: form
        });
        const body = await res.json();
        assert.equal(res.status, 200, `Failed photo upload: ${JSON.stringify(body)}`);
        return body.photoUrl;
      };

      const pFree = await t2Register(tempSub, 'freeview', viewerGender, '11');
      const pPriv = await t2Register(tempSub, 'privreq', targetGender, '22');
      const pBlur = await t2Register(tempSub, 'bluracc', targetGender, '33');
      const pPub = await t2Register(tempSub, 'puball', targetGender, '44');
      const pOther = await t2Register(otherSub, 'otherten', viewerGender, '55');

      await t2SetPrivacy(pPriv, 'request_only', 'premium_only');
      await t2SetPrivacy(pBlur, 'blurred', 'accepted_interests_only');
      await t2SetPrivacy(pPub, 'public', 'all_members');

      const pPrivPhotoUrl = await t2UploadPhoto(pPriv);
      const pBlurPhotoUrl = await t2UploadPhoto(pBlur);
      const pPubPhotoUrl = await t2UploadPhoto(pPub);

      const t2SendInterest = async (sender, receiverId) => {
        const res = await fetch(`${API_BASE}/api/interests`, {
          method: 'POST',
          headers: sender.jsonAuth,
          body: JSON.stringify({ receiverId, message: 'Hello from Task 2 test' })
        });
        const body = await res.json();
        assert.equal(res.status, 201, `Failed sending interest: ${JSON.stringify(body)}`);
        return body.interest;
      };

      const m2JsonAuth = { ...m2Auth, 'Content-Type': 'application/json' };
      const intM2Priv = await t2SendInterest({ jsonAuth: m2JsonAuth }, pPriv.id);
      const intM2Blur = await t2SendInterest({ jsonAuth: m2JsonAuth }, pBlur.id);
      const intM2Pub = await t2SendInterest({ jsonAuth: m2JsonAuth }, pPub.id);
      const intPrivToFree = await t2SendInterest(pPriv, pFree.id);
      const intPubToFree = await t2SendInterest(pPub, pFree.id);

      // 1) Premium viewer (m2 with 60 credits) must NOT bypass privacy on pending sent interests
      const m2SentRes = await fetch(`${API_BASE}/api/interests?type=sent`, { headers: m2Auth });
      const m2Sent = await m2SentRes.json();
      assert.equal(m2SentRes.status, 200);

      const m2ToPriv = m2Sent.interests.find((it) => String(it.profile?._id) === pPriv.id);
      assert.ok(m2ToPriv, 'Expected pending interest to pPriv');
      assert.equal(m2ToPriv.status, 'pending');
      assert.equal(m2ToPriv.profile.isContactLocked, true);
      assert.equal(m2ToPriv.profile.phone, undefined);
      assert.equal(m2ToPriv.profile.email, undefined);
      assert.equal(m2ToPriv.profile.isPhotoLocked, true);
      assert.equal(m2ToPriv.profile.photos.length, 0);
      assert.equal(m2ToPriv.profile.hiddenPhotoCount, 1);
      assert.equal(m2ToPriv.profile.blockedProfiles, undefined);
      assert.equal(m2ToPriv.profile.membership, undefined);
      assert.equal(typeof m2ToPriv.receiverId, 'string');

      const m2ToBlur = m2Sent.interests.find((it) => String(it.profile?._id) === pBlur.id);
      assert.ok(m2ToBlur, 'Expected pending interest to pBlur');
      assert.equal(m2ToBlur.profile.isContactLocked, true);
      assert.equal(m2ToBlur.profile.phone, undefined);
      assert.equal(m2ToBlur.profile.email, undefined);
      assert.equal(m2ToBlur.profile.isPhotoLocked, true);
      assert.equal(m2ToBlur.profile.photoPrivacyMode, 'blurred');
      assert.equal(m2ToBlur.profile.photos.length, 0);

      const m2ToPub = m2Sent.interests.find((it) => String(it.profile?._id) === pPub.id);
      assert.ok(m2ToPub, 'Expected pending interest to pPub');
      assert.equal(m2ToPub.profile.isContactLocked, false);
      assert.equal(m2ToPub.profile.phone, pPub.phone);
      assert.equal(m2ToPub.profile.email, pPub.email);
      assert.equal(m2ToPub.profile.isPhotoLocked, false);
      assert.equal(m2ToPub.profile.photos.length, 1);

      // Viewing /api/interests must NOT deduct contact credits
      const m2AfterView = await fetch(`${API_BASE}/api/auth/me`, { headers: m2Auth }).then((r) => r.json());
      assert.equal(m2AfterView.user?.membership?.contactsRemaining, 60);

      // 2) Free viewer (0 credits) on received interests: private hidden, public visible
      const freeRecRes = await fetch(`${API_BASE}/api/interests?type=received`, { headers: pFree.auth });
      const freeRec = await freeRecRes.json();
      assert.equal(freeRecRes.status, 200);

      const fromPriv = freeRec.interests.find((it) => String(it.profile?._id) === pPriv.id);
      assert.ok(fromPriv);
      assert.equal(fromPriv.profile.isContactLocked, true);
      assert.equal(fromPriv.profile.phone, undefined);
      assert.equal(fromPriv.profile.email, undefined);
      assert.equal(fromPriv.profile.isPhotoLocked, true);
      assert.equal(fromPriv.profile.photos.length, 0);

      const fromPub = freeRec.interests.find((it) => String(it.profile?._id) === pPub.id);
      assert.ok(fromPub);
      assert.equal(fromPub.profile.isContactLocked, false);
      assert.equal(fromPub.profile.phone, pPub.phone);
      assert.equal(fromPub.profile.email, pPub.email);
      assert.equal(fromPub.profile.isPhotoLocked, false);
      assert.equal(fromPub.profile.photos.length, 1);

      // 3) Credits only unlock via explicit unlock-contact endpoint (not accepted_interests_only)
      const unlockPrivRes = await fetch(`${API_BASE}/api/users/${pPriv.id}/unlock-contact`, {
        method: 'POST',
        headers: m2JsonAuth
      });
      assert.equal(unlockPrivRes.status, 200);
      const unlockPrivBody = await unlockPrivRes.json();
      assert.equal(unlockPrivBody.contactsRemaining, 59);

      const unlockBlurRes = await fetch(`${API_BASE}/api/users/${pBlur.id}/unlock-contact`, {
        method: 'POST',
        headers: m2JsonAuth
      });
      assert.equal(unlockBlurRes.status, 403);

      const m2AfterUnlock = await fetch(`${API_BASE}/api/interests?type=sent`, { headers: m2Auth }).then((r) => r.json());
      const unlockedPrivCard = m2AfterUnlock.interests.find((it) => String(it.profile?._id) === pPriv.id);
      assert.equal(unlockedPrivCard.profile.isContactLocked, false);
      assert.equal(unlockedPrivCard.profile.phone, pPriv.phone);
      assert.equal(unlockedPrivCard.profile.email, pPriv.email);
      assert.equal(unlockedPrivCard.profile.isPhotoLocked, false);
      assert.equal(unlockedPrivCard.profile.photos.length, 1);

      const m2AfterUnlockMe = await fetch(`${API_BASE}/api/auth/me`, { headers: m2Auth }).then((r) => r.json());
      assert.equal(m2AfterUnlockMe.user?.membership?.contactsRemaining, 59);

      // 4) Declined interests must NOT expose restricted contacts or photos (even for premium or prior unlock!)
      const decPrivRes = await fetch(`${API_BASE}/api/interests/${intM2Priv._id}/respond`, {
        method: 'PUT',
        headers: pPriv.jsonAuth,
        body: JSON.stringify({ status: 'declined' })
      });
      assert.equal(decPrivRes.status, 200);

      const decBlurRes = await fetch(`${API_BASE}/api/interests/${intM2Blur._id}/respond`, {
        method: 'PUT',
        headers: pBlur.jsonAuth,
        body: JSON.stringify({ status: 'declined' })
      });
      assert.equal(decBlurRes.status, 200);

      // Already declined interest cannot be flipped to accepted
      const reRespondRes = await fetch(`${API_BASE}/api/interests/${intM2Priv._id}/respond`, {
        method: 'PUT',
        headers: pPriv.jsonAuth,
        body: JSON.stringify({ status: 'accepted' })
      });
      assert.equal(reRespondRes.status, 400);

      const m2DeclinedSent = await fetch(`${API_BASE}/api/interests?type=sent`, { headers: m2Auth }).then((r) => r.json());
      const decPrivCard = m2DeclinedSent.interests.find((it) => String(it.profile?._id) === pPriv.id);
      assert.equal(decPrivCard.status, 'declined');
      assert.equal(decPrivCard.profile.isContactLocked, true);
      assert.equal(decPrivCard.profile.phone, undefined);
      assert.equal(decPrivCard.profile.email, undefined);
      assert.equal(decPrivCard.profile.isPhotoLocked, true);
      assert.equal(decPrivCard.profile.photos.length, 0);

      const decBlurCard = m2DeclinedSent.interests.find((it) => String(it.profile?._id) === pBlur.id);
      assert.equal(decBlurCard.status, 'declined');
      assert.equal(decBlurCard.profile.isContactLocked, true);
      assert.equal(decBlurCard.profile.phone, undefined);
      assert.equal(decBlurCard.profile.email, undefined);
      assert.equal(decBlurCard.profile.isPhotoLocked, true);
      assert.equal(decBlurCard.profile.photos.length, 0);

      // 5) Accepted interest unlocks accepted_interests_only contact & blurred photo cleanly
      const intFreeToBlur = await t2SendInterest(pFree, pBlur.id);
      const accBlurRes = await fetch(`${API_BASE}/api/interests/${intFreeToBlur._id}/respond`, {
        method: 'PUT',
        headers: pBlur.jsonAuth,
        body: JSON.stringify({ status: 'accepted' })
      });
      assert.equal(accBlurRes.status, 200);

      const freeAccepted = await fetch(`${API_BASE}/api/interests?type=accepted`, { headers: pFree.auth }).then((r) => r.json());
      const accCard = freeAccepted.interests.find((it) => String(it.profile?._id) === pBlur.id);
      assert.ok(accCard, 'Expected accepted card for pBlur');
      assert.equal(accCard.profile.isContactLocked, false);
      assert.equal(accCard.profile.phone, pBlur.phone);
      assert.equal(accCard.profile.email, pBlur.email);
      assert.equal(accCard.profile.isPhotoLocked, false);
      assert.equal(accCard.profile.photos.length, 1);
      assert.equal(typeof accCard.senderId, 'string');
      assert.equal(typeof accCard.receiverId, 'string');

      // Accepted state also unlocks authorized contact/photos on sent and received views
      const freeSentAcc = await fetch(`${API_BASE}/api/interests?type=sent`, { headers: pFree.auth }).then((r) => r.json());
      const freeSentBlurCard = freeSentAcc.interests.find((it) => String(it.profile?._id) === pBlur.id);
      assert.equal(freeSentBlurCard?.status, 'accepted');
      assert.equal(freeSentBlurCard?.profile?.phone, pBlur.phone);
      assert.equal(freeSentBlurCard?.profile?.email, pBlur.email);
      assert.equal(freeSentBlurCard?.profile?.photos?.length, 1);

      const blurRecAcc = await fetch(`${API_BASE}/api/interests?type=received`, { headers: pBlur.auth }).then((r) => r.json());
      const blurRecFreeCard = blurRecAcc.interests.find((it) => String(it.profile?._id) === pFree.id);
      assert.equal(blurRecFreeCard?.status, 'accepted');
      assert.equal(blurRecFreeCard?.profile?.phone, pFree.phone);
      assert.equal(blurRecFreeCard?.profile?.email, pFree.email);

      // Also verify pFree declines intPrivToFree -> restricted info remains hidden on sent view too
      const decPrivToFree = await fetch(`${API_BASE}/api/interests/${intPrivToFree._id}/respond`, {
        method: 'PUT',
        headers: pFree.jsonAuth,
        body: JSON.stringify({ status: 'declined' })
      });
      assert.equal(decPrivToFree.status, 200);

      // 6) Blocked user restrictions & cross-tenant isolation
      const blockBlurRes = await fetch(`${API_BASE}/api/users/${pBlur.id}/block`, {
        method: 'POST',
        headers: pFree.jsonAuth
      });
      assert.equal(blockBlurRes.status, 200);

      const blockPubRes = await fetch(`${API_BASE}/api/users/${pPub.id}/block`, {
        method: 'POST',
        headers: pFree.jsonAuth
      });
      assert.equal(blockPubRes.status, 200);

      const freeAccAfterBlock = await fetch(`${API_BASE}/api/interests?type=accepted`, { headers: pFree.auth }).then((r) => r.json());
      assert.equal(freeAccAfterBlock.interests.some((it) => String(it.profile?._id) === pBlur.id), false);

      const blurAccAfterBlock = await fetch(`${API_BASE}/api/interests?type=accepted`, { headers: pBlur.auth }).then((r) => r.json());
      assert.equal(blurAccAfterBlock.interests.some((it) => String(it.profile?._id) === pFree.id), false);

      const freeRecAfterBlock = await fetch(`${API_BASE}/api/interests?type=received`, { headers: pFree.auth }).then((r) => r.json());
      assert.equal(freeRecAfterBlock.interests.some((it) => String(it.profile?._id) === pPub.id), false);

      const respondBlockedRes = await fetch(`${API_BASE}/api/interests/${intPubToFree._id}/respond`, {
        method: 'PUT',
        headers: pFree.jsonAuth,
        body: JSON.stringify({ status: 'accepted' })
      });
      assert.equal(respondBlockedRes.status, 403);

      // Cross-tenant GET and POST /api/interests isolation
      const crossGetRes = await fetch(`${API_BASE}/api/interests?type=received`, {
        headers: { Authorization: pOther.auth.Authorization, 'x-tenant-subdomain': tempSub }
      });
      assert.equal(crossGetRes.status, 403);

      const crossSendRes = await fetch(`${API_BASE}/api/interests`, {
        method: 'POST',
        headers: pOther.jsonAuth,
        body: JSON.stringify({ receiverId: pPriv.id })
      });
      assert.equal(crossSendRes.status, 404);

      // Preserve legitimate withdraw/cancel workflow on pending interest
      const cancelPubRes = await fetch(`${API_BASE}/api/interests/${intM2Pub._id}/cancel`, {
        method: 'PUT',
        headers: m2JsonAuth
      });
      assert.equal(cancelPubRes.status, 200);

      // =========================================================================
      // Section 7: Task 3 — Secure Uploaded Member Photos & KYC Documents
      // =========================================================================
      const tinyPdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n', 'utf8');
      const kycForm = new FormData();
      kycForm.append('idType', 'Passport');
      kycForm.append('document', new Blob([tinyPdf], { type: 'application/pdf' }), 'passport.pdf');
      const kycUploadRes = await fetch(`${API_BASE}/api/users/upload-kyc`, {
        method: 'POST',
        headers: pFree.auth,
        body: kycForm
      });
      const kycUploadBody = await kycUploadRes.json();
      assert.equal(kycUploadRes.status, 200, `KYC upload failed: ${JSON.stringify(kycUploadBody)}`);
      const pFreeKycUrl = kycUploadBody.idDocumentUrl;
      assert.ok(pFreeKycUrl.startsWith('/uploads/tenants/') && pFreeKycUrl.includes('/kyc/'));
      const pFreeKycApiAlias = pFreeKycUrl.replace('/uploads/', '/api/files/');

      // 1) KYC document access controls
      const unauthKycRes = await fetch(`${API_BASE}${pFreeKycUrl}`);
      assert.equal(unauthKycRes.status, 401);

      const unauthKycAliasRes = await fetch(`${API_BASE}${pFreeKycApiAlias}`);
      assert.equal(unauthKycAliasRes.status, 401);

      const invalidTokenKycRes = await fetch(`${API_BASE}${pFreeKycUrl}`, {
        headers: { Authorization: 'Bearer invalid.jwt.token' }
      });
      assert.equal(invalidTokenKycRes.status, 401);

      // Unauthorized same-tenant member must be rejected (403)
      const sameTenantMemberKycRes = await fetch(`${API_BASE}${pFreeKycUrl}`, { headers: pPriv.auth });
      assert.equal(sameTenantMemberKycRes.status, 403);

      // Cross-tenant member & cross-tenant agency admin must be rejected (403)
      const crossTenantMemberKycRes = await fetch(`${API_BASE}${pFreeKycUrl}`, { headers: pOther.auth });
      assert.equal(crossTenantMemberKycRes.status, 403);

      const crossTenantAdminKycRes = await fetch(`${API_BASE}${pFreeKycUrl}`, {
        headers: { Authorization: `Bearer ${otherOnboard.adminToken}`, 'x-tenant-subdomain': otherSub }
      });
      assert.equal(crossTenantAdminKycRes.status, 403);

      const crossHeaderSpoofAdminRes = await fetch(`${API_BASE}${pFreeKycUrl}`, {
        headers: { Authorization: `Bearer ${otherOnboard.adminToken}`, 'x-tenant-subdomain': tempSub }
      });
      assert.equal(crossHeaderSpoofAdminRes.status, 403);

      // Authorized same-tenant agency admin can access KYC (/uploads & /api/files)
      const adminKycRes = await fetch(`${API_BASE}${pFreeKycUrl}`, {
        headers: { Authorization: adminAuth.Authorization, 'x-tenant-subdomain': tempSub }
      });
      assert.equal(adminKycRes.status, 200);
      assert.equal(adminKycRes.headers.get('content-type'), 'application/pdf');
      assert.equal(adminKycRes.headers.get('x-content-type-options'), 'nosniff');
      assert.match(adminKycRes.headers.get('cache-control') || '', /no-store/);
      await adminKycRes.arrayBuffer();

      const adminKycAliasRes = await fetch(`${API_BASE}${pFreeKycApiAlias}`, {
        headers: { Authorization: adminAuth.Authorization }
      });
      assert.equal(adminKycAliasRes.status, 200);
      await adminKycAliasRes.arrayBuffer();

      // Document owner can view their own submitted KYC document
      const ownerKycRes = await fetch(`${API_BASE}${pFreeKycUrl}`, { headers: pFree.auth });
      assert.equal(ownerKycRes.status, 200);
      await ownerKycRes.arrayBuffer();

      // Platform Super Admin can access KYC document cleanly
      assert.ok(process.env.SUPER_ADMIN_EMAIL && process.env.SUPER_ADMIN_PASSWORD, 'SUPER_ADMIN_EMAIL/PASSWORD required in server/.env');
      const superLoginRes = await fetch(`${API_BASE}/api/super-admin/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: process.env.SUPER_ADMIN_EMAIL,
          password: process.env.SUPER_ADMIN_PASSWORD
        })
      });
      const superLoginBody = await superLoginRes.json();
      assert.equal(superLoginRes.status, 200);
      const superKycRes = await fetch(`${API_BASE}${pFreeKycUrl}`, {
        headers: { Authorization: `Bearer ${superLoginBody.token}` }
      });
      assert.equal(superKycRes.status, 200);
      await superKycRes.arrayBuffer();

      // 2) Public & private photo privacy enforcement
      // Public photo works unauthenticated (for public browsing) & authenticated within same non-blocked tenant
      const publicAnonRes = await fetch(`${API_BASE}${pPubPhotoUrl}`);
      assert.equal(publicAnonRes.status, 200);
      assert.equal(publicAnonRes.headers.get('content-type'), 'image/png');
      await publicAnonRes.arrayBuffer();

      // Private photos (request_only & blurred) reject unauthenticated access (401)
      const privAnonRes = await fetch(`${API_BASE}${pPrivPhotoUrl}`);
      assert.equal(privAnonRes.status, 401);

      const blurAnonRes = await fetch(`${API_BASE}${pBlurPhotoUrl}`);
      assert.equal(blurAnonRes.status, 401);

      // Unconnected same-tenant member cannot access request_only photo directly (403)
      const privMemberDenyRes = await fetch(`${API_BASE}${pPrivPhotoUrl}`, { headers: pFree.auth });
      assert.equal(privMemberDenyRes.status, 403);

      // Blocked same-tenant member cannot access even public photo directly (403)
      const blockedPubDenyRes = await fetch(`${API_BASE}${pPubPhotoUrl}`, { headers: pFree.auth });
      assert.equal(blockedPubDenyRes.status, 403);

      // Cross-tenant member & admin cannot access public or private photos (403)
      const crossPhotoDenyRes = await fetch(`${API_BASE}${pPubPhotoUrl}`, { headers: pOther.auth });
      assert.equal(crossPhotoDenyRes.status, 403);

      // Photo owner & agency admin can access private photo (200)
      const privSelfRes = await fetch(`${API_BASE}${pPrivPhotoUrl}`, { headers: pPriv.auth });
      assert.equal(privSelfRes.status, 200);
      assert.match(privSelfRes.headers.get('cache-control') || '', /no-store/);
      await privSelfRes.arrayBuffer();

      const privAdminRes = await fetch(`${API_BASE}${pPrivPhotoUrl}`, {
        headers: { Authorization: adminAuth.Authorization }
      });
      assert.equal(privAdminRes.status, 200);
      await privAdminRes.arrayBuffer();

      // Accepted connection unlocks blurred photo ONLY when unblocked:
      // While pBlur is still blocked by pFree -> 403; after unblocking -> 200
      const blurBlockedRes = await fetch(`${API_BASE}${pBlurPhotoUrl}`, { headers: pFree.auth });
      assert.equal(blurBlockedRes.status, 403);

      const unblockBlurRes = await fetch(`${API_BASE}/api/users/${pBlur.id}/block`, {
        method: 'POST',
        headers: pFree.jsonAuth
      });
      assert.equal(unblockBlurRes.status, 200);

      const blurAcceptedRes = await fetch(`${API_BASE}${pBlurPhotoUrl}`, { headers: pFree.auth });
      assert.equal(blurAcceptedRes.status, 200);
      await blurAcceptedRes.arrayBuffer();

      // 3) Prevent profile URL injection & raw path traversal / invalid paths
      const injectOwnProfileRes = await fetch(`${API_BASE}/api/users/profile`, {
        method: 'PUT',
        headers: pFree.jsonAuth,
        body: JSON.stringify({ photos: [{ url: pPrivPhotoUrl }] })
      });
      assert.equal(injectOwnProfileRes.status, 403);

      const injectCrossTenantRes = await fetch(`${API_BASE}/api/users/profile`, {
        method: 'PUT',
        headers: pOther.jsonAuth,
        body: JSON.stringify({ photos: [{ url: pPubPhotoUrl }] })
      });
      assert.equal(injectCrossTenantRes.status, 403);

      const rawHttpGetStatus = (rawPath, headers = {}) =>
        new Promise((resolve, reject) => {
          const urlObj = new URL(API_BASE);
          const req = http.request(
            {
              hostname: urlObj.hostname,
              port: urlObj.port || 80,
              path: rawPath,
              method: 'GET',
              headers
            },
            (res) => {
              res.resume();
              res.on('end', () => resolve(res.statusCode));
            }
          );
          req.on('error', reject);
          req.end();
        });

      const tenantIdFromUrl = pFreeKycUrl.split('/')[3];
      assert.equal(await rawHttpGetStatus('/uploads/tenants/../../package.json'), 400);
      assert.equal(await rawHttpGetStatus(`/uploads/tenants/${tenantIdFromUrl}/kyc/..%2fphotos%2fbad.png`), 400);
      assert.equal(
        await rawHttpGetStatus(`/uploads/tenants/${tenantIdFromUrl}/kyc/.hidden.pdf`, {
          Authorization: adminAuth.Authorization
        }),
        400
      );
      assert.equal(await rawHttpGetStatus('/uploads/tenants/not-a-valid-id/kyc/test.pdf'), 400);
      assert.equal(await rawHttpGetStatus(`/uploads/tenants/${tenantIdFromUrl}/secrets/test.png`), 404);

      // =========================================================================
      // Section 8: Task 4 — Suspended Tenant Access & Tenant Resolution Security
      // =========================================================================
      const tempTenantId = tenantIdFromUrl;
      const otherTenantId = String(otherOnboard.tenant.id);
      const superAuthHeaders = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${superLoginBody.token}`
      };

      const checkSocketHandshake = async (authPayload, extraHeaders = {}) => {
        const openRes = await fetch(`${API_BASE}/socket.io/?EIO=4&transport=polling`);
        assert.equal(openRes.status, 200);
        const openText = await openRes.text();
        const sidMatch = openText.match(/"sid":"([^"]+)"/);
        assert.ok(sidMatch, `Missing Engine.IO sid in: ${openText}`);
        const sid = sidMatch[1];

        const postRes = await fetch(`${API_BASE}/socket.io/?EIO=4&transport=polling&sid=${sid}`, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=UTF-8', ...extraHeaders },
          body: `40${JSON.stringify(authPayload)}`
        });
        assert.equal(postRes.status, 200);

        const pollRes = await fetch(`${API_BASE}/socket.io/?EIO=4&transport=polling&sid=${sid}`, {
          headers: extraHeaders
        });
        const pollText = await pollRes.text();
        return pollText;
      };

      // 1) Active tenant resolution works cleanly across public & authenticated endpoints + Socket.io
      const activeConfigRes = await fetch(`${API_BASE}/api/tenants/config/${tempSub}`);
      assert.equal(activeConfigRes.status, 200);

      const activeByIdSearch = await fetch(`${API_BASE}/api/users/search`, {
        headers: { 'x-tenant-id': tempTenantId }
      });
      assert.equal(activeByIdSearch.status, 200);

      const activeByIdMe = await fetch(`${API_BASE}/api/auth/me`, {
        headers: { 'x-tenant-id': tempTenantId, Authorization: pFree.auth.Authorization }
      });
      assert.equal(activeByIdMe.status, 200);

      const activeSocketResult = await checkSocketHandshake({ token: pFree.auth.Authorization.split(' ')[1] });
      assert.ok(activeSocketResult.includes('40{'), `Expected active socket connect, got: ${activeSocketResult}`);

      // 2) Reject malformed IDs, conflicting headers, mismatched tokens, super_admin impersonation, & bad socket hints
      const badIdRes = await fetch(`${API_BASE}/api/users/search`, {
        headers: { 'x-tenant-id': 'not-a-valid-objectid' }
      });
      assert.equal(badIdRes.status, 400);

      const conflictingHeadersRes = await fetch(`${API_BASE}/api/users/search`, {
        headers: { 'x-tenant-id': otherTenantId, 'x-tenant-subdomain': tempSub }
      });
      assert.equal(conflictingHeadersRes.status, 403);

      const crossIdWithTempUser = await fetch(`${API_BASE}/api/auth/me`, {
        headers: { 'x-tenant-id': otherTenantId, Authorization: pFree.auth.Authorization }
      });
      assert.equal(crossIdWithTempUser.status, 403);

      const crossIdSearchWithTempUser = await fetch(`${API_BASE}/api/users/search`, {
        headers: { 'x-tenant-id': otherTenantId, Authorization: pFree.auth.Authorization }
      });
      assert.equal(crossIdSearchWithTempUser.status, 403);

      const malformedAuthHeaderSearch = await fetch(`${API_BASE}/api/users/search`, {
        headers: { 'x-tenant-id': tempTenantId, Authorization: 'Basic tampered' }
      });
      assert.equal(malformedAuthHeaderSearch.status, 401);

      const superImpersonateTenantAdmin = await fetch(`${API_BASE}/api/tenants/admin/members`, {
        headers: { 'x-tenant-id': tempTenantId, Authorization: `Bearer ${superLoginBody.token}` }
      });
      assert.equal(superImpersonateTenantAdmin.status, 403);

      const mismatchSocketResult = await checkSocketHandshake(
        { token: pFree.auth.Authorization.split(' ')[1], subdomain: otherSub }
      );
      assert.ok(
        mismatchSocketResult.includes('44') && mismatchSocketResult.includes('Cross-tenant'),
        `Expected cross-tenant socket rejection, got: ${mismatchSocketResult}`
      );

      const superSocketResult = await checkSocketHandshake({ token: superLoginBody.token });
      assert.ok(superSocketResult.includes('44'), `Expected super_admin socket rejection, got: ${superSocketResult}`);

      // 3) Suspend tenant via Super Admin -> ALL routes (including x-tenant-id) & Socket.io must reject cleanly
      const suspendRes = await fetch(`${API_BASE}/api/super-admin/tenants/${tempTenantId}`, {
        method: 'PUT',
        headers: superAuthHeaders,
        body: JSON.stringify({ isActive: false })
      });
      const suspendBody = await suspendRes.json();
      assert.equal(suspendRes.status, 200);
      assert.equal(suspendBody.tenant?.isActive, false);

      const suspConfigRes = await fetch(`${API_BASE}/api/tenants/config/${tempSub}`);
      const suspConfigBody = await suspConfigRes.json();
      assert.equal(suspConfigRes.status, 403);
      assert.equal(suspConfigBody.tenant, undefined);

      const suspSearchBySub = await fetch(`${API_BASE}/api/users/search`, {
        headers: { 'x-tenant-subdomain': tempSub }
      });
      assert.equal(suspSearchBySub.status, 403);

      const suspSearchByQuery = await fetch(`${API_BASE}/api/users/search?tenant=${tempSub}`);
      assert.equal(suspSearchByQuery.status, 403);

      const suspSearchById = await fetch(`${API_BASE}/api/users/search`, {
        headers: { 'x-tenant-id': tempTenantId }
      });
      assert.equal(suspSearchById.status, 403);

      const suspMeById = await fetch(`${API_BASE}/api/auth/me`, {
        headers: { 'x-tenant-id': tempTenantId, Authorization: pFree.auth.Authorization }
      });
      assert.equal(suspMeById.status, 403);

      const suspAdminById = await fetch(`${API_BASE}/api/tenants/admin/members`, {
        headers: { 'x-tenant-id': tempTenantId, Authorization: adminAuth.Authorization }
      });
      assert.equal(suspAdminById.status, 403);

      const suspInterestsById = await fetch(`${API_BASE}/api/interests?type=received`, {
        headers: { 'x-tenant-id': tempTenantId, Authorization: pFree.auth.Authorization }
      });
      assert.equal(suspInterestsById.status, 403);

      const suspMessagesById = await fetch(`${API_BASE}/api/messages/conversations`, {
        headers: { 'x-tenant-id': tempTenantId, Authorization: pFree.auth.Authorization }
      });
      assert.equal(suspMessagesById.status, 403);

      const suspLoginById = await fetch(`${API_BASE}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-tenant-id': tempTenantId },
        body: JSON.stringify({ loginIdentifier: pFree.email, password: 'Password123!' })
      });
      assert.equal(suspLoginById.status, 403);

      const suspSocketResult = await checkSocketHandshake({ token: pFree.auth.Authorization.split(' ')[1] });
      assert.ok(
        suspSocketResult.includes('44') && suspSocketResult.includes('suspended'),
        `Expected suspended socket rejection, got: ${suspSocketResult}`
      );

      // Active sibling tenant remains unaffected
      const otherActiveRes = await fetch(`${API_BASE}/api/tenants/config/${otherSub}`);
      assert.equal(otherActiveRes.status, 200);
      const otherByIdSearch = await fetch(`${API_BASE}/api/users/search`, {
        headers: { 'x-tenant-id': otherTenantId }
      });
      assert.equal(otherByIdSearch.status, 200);

      // 4) Re-activate tenant works cleanly; canceled subscription is rejected across config & x-tenant-id
      const reactivateRes = await fetch(`${API_BASE}/api/super-admin/tenants/${tempTenantId}`, {
        method: 'PUT',
        headers: superAuthHeaders,
        body: JSON.stringify({ isActive: true })
      });
      assert.equal(reactivateRes.status, 200);

      const reactivatedMeRes = await fetch(`${API_BASE}/api/auth/me`, {
        headers: { 'x-tenant-id': tempTenantId, Authorization: pFree.auth.Authorization }
      });
      assert.equal(reactivatedMeRes.status, 200);

      const cancelSubRes = await fetch(`${API_BASE}/api/super-admin/tenants/${tempTenantId}`, {
        method: 'PUT',
        headers: superAuthHeaders,
        body: JSON.stringify({ status: 'canceled' })
      });
      assert.equal(cancelSubRes.status, 200);

      const canceledConfigRes = await fetch(`${API_BASE}/api/tenants/config/${tempSub}`);
      assert.equal(canceledConfigRes.status, 403);

      const canceledByIdRes = await fetch(`${API_BASE}/api/users/search`, {
        headers: { 'x-tenant-id': tempTenantId }
      });
      assert.equal(canceledByIdRes.status, 403);

      const canceledMeRes = await fetch(`${API_BASE}/api/auth/me`, {
        headers: { 'x-tenant-id': tempTenantId, Authorization: pFree.auth.Authorization }
      });
      assert.equal(canceledMeRes.status, 403);

      // Non-existent / deleted tenant returns 404 cleanly
      const missingTenantId = new mongoose.Types.ObjectId().toString();
      const missingByIdRes = await fetch(`${API_BASE}/api/users/search`, {
        headers: { 'x-tenant-id': missingTenantId }
      });
      assert.equal(missingByIdRes.status, 404);

      // =========================================================================
      // Section 9: Task 5 — Active User Status Across APIs & Socket.io Sessions
      // =========================================================================
      // Restore tempSub back to active so user-status checks execute on an active portal
      const restoreTempTenant = await fetch(`${API_BASE}/api/super-admin/tenants/${tempTenantId}`, {
        method: 'PUT',
        headers: superAuthHeaders,
        body: JSON.stringify({ isActive: true, status: 'active' })
      });
      assert.equal(restoreTempTenant.status, 200);

      // 1) Active user baseline + obtain fresh password reset OTP before suspension
      const activeMe5 = await fetch(`${API_BASE}/api/auth/me`, { headers: pFree.auth });
      assert.equal(activeMe5.status, 200);

      const activeLogin5 = await fetch(`${API_BASE}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-tenant-subdomain': tempSub },
        body: JSON.stringify({ loginIdentifier: pFree.email, password: 'Password123!' })
      });
      assert.equal(activeLogin5.status, 200);

      const forgotActive5 = await fetch(`${API_BASE}/api/auth/forgot-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-tenant-subdomain': tempSub },
        body: JSON.stringify({ loginIdentifier: pFree.email })
      }).then((r) => r.json());
      assert.ok(forgotActive5.devPreviewOtp, 'Expected reset OTP preview for active member');

      // Open a live Socket.io polling session while active and verify chat works
      const openLivePollingSocket = async (token) => {
        const openRes = await fetch(`${API_BASE}/socket.io/?EIO=4&transport=polling`);
        assert.equal(openRes.status, 200);
        const openText = await openRes.text();
        const sid = openText.match(/"sid":"([^"]+)"/)?.[1];
        assert.ok(sid, 'Expected Engine.IO session id');

        const authPost = await fetch(`${API_BASE}/socket.io/?EIO=4&transport=polling&sid=${sid}`, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
          body: `40${JSON.stringify({ token })}`
        });
        assert.equal(authPost.status, 200);

        const connectPoll = await fetch(`${API_BASE}/socket.io/?EIO=4&transport=polling&sid=${sid}`);
        const connectText = await connectPoll.text();
        assert.ok(connectText.includes('40{'), `Expected live socket connect, got: ${connectText}`);
        return sid;
      };

      const pFreeToken = pFree.auth.Authorization.split(' ')[1];
      const liveSid = await openLivePollingSocket(pFreeToken);

      const emitSocketSendRes = await fetch(`${API_BASE}/socket.io/?EIO=4&transport=polling&sid=${liveSid}`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        body: `420${JSON.stringify(['send_message', { receiverId: pBlur.id, content: 'Before suspension msg' }])}`
      });
      assert.equal(emitSocketSendRes.status, 200);
      const sendAckPoll = await fetch(`${API_BASE}/socket.io/?EIO=4&transport=polling&sid=${liveSid}`).then((r) =>
        r.text()
      );
      assert.ok(
        sendAckPoll.includes('message_sent') || sendAckPoll.includes('"success":true'),
        `Expected socket message delivery before suspension, got: ${sendAckPoll}`
      );

      // 2) Agency Admin suspends pFree -> existing Socket.io session is immediately terminated!
      const suspendMemberRes = await fetch(`${API_BASE}/api/tenants/admin/members/${pFree.id}/status`, {
        method: 'PUT',
        headers: { ...adminAuth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'suspended' })
      });
      assert.equal(suspendMemberRes.status, 200);

      // Existing polling session must either emit session_revoked/disconnect or have been torn down (400)
      const postSuspPoll = await fetch(`${API_BASE}/socket.io/?EIO=4&transport=polling&sid=${liveSid}`);
      const postSuspText = await postSuspPoll.text();
      assert.ok(
        postSuspPoll.status === 400 || postSuspText.includes('session_revoked') || postSuspText.includes('41'),
        `Expected terminated socket after suspension, got ${postSuspPoll.status}: ${postSuspText}`
      );
      const postSuspSendAttempt = await fetch(`${API_BASE}/socket.io/?EIO=4&transport=polling&sid=${liveSid}`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        body: `420${JSON.stringify(['send_message', { receiverId: pBlur.id, content: 'Should fail' }])}`
      });
      if (postSuspSendAttempt.status === 200) {
        const afterAttemptPoll = await fetch(`${API_BASE}/socket.io/?EIO=4&transport=polling&sid=${liveSid}`);
        const afterAttemptText = await afterAttemptPoll.text();
        assert.equal(afterAttemptText.includes('message_sent'), false);
        assert.equal(afterAttemptText.includes('"success":true'), false);
      } else {
        assert.equal(postSuspSendAttempt.status, 400);
      }

      // New Socket.io connection for suspended user fails immediately
      const suspReconnect5 = await checkSocketHandshake({ token: pFreeToken });
      assert.ok(suspReconnect5.includes('44'), `Expected suspended socket handshake block, got: ${suspReconnect5}`);

      // 3) Suspended user cannot login, reset password, or reuse existing JWT across ANY protected route
      const suspLogin5 = await fetch(`${API_BASE}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-tenant-subdomain': tempSub },
        body: JSON.stringify({ loginIdentifier: pFree.email, password: 'Password123!' })
      });
      assert.equal(suspLogin5.status, 403);

      const suspReset5 = await fetch(`${API_BASE}/api/auth/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-tenant-subdomain': tempSub },
        body: JSON.stringify({
          loginIdentifier: pFree.email,
          otp: forgotActive5.devPreviewOtp,
          newPassword: 'HackedPassword123!'
        })
      });
      assert.equal(suspReset5.status, 403);

      for (const [method, endpoint] of [
        ['GET', '/api/auth/me'],
        ['GET', '/api/interests?type=received'],
        ['GET', '/api/notifications'],
        ['GET', '/api/messages/conversations'],
        ['GET', '/api/users/search'],
        ['GET', pFreeKycUrl],
        ['GET', pPubPhotoUrl]
      ]) {
        const deniedRes = await fetch(`${API_BASE}${endpoint}`, { method, headers: pFree.auth });
        assert.equal(deniedRes.status, 403, `Expected 403 for suspended user on ${method} ${endpoint}, got ${deniedRes.status}`);
      }

      const deniedOrderRes = await fetch(`${API_BASE}/api/users/membership/create-order`, {
        method: 'POST',
        headers: pFree.jsonAuth,
        body: JSON.stringify({ planType: 'silver', provider: 'razorpay' })
      });
      assert.equal(deniedOrderRes.status, 403);

      // Active partner pBlur cannot send protected REST chat messages to suspended pFree (403)
      const msgToSuspendedRes = await fetch(`${API_BASE}/api/messages/${pFree.id}`, {
        method: 'POST',
        headers: pBlur.jsonAuth,
        body: JSON.stringify({ content: 'Ping suspended user' })
      });
      assert.equal(msgToSuspendedRes.status, 403);

      // 4) Deactivated, pending_approval, and deleted accounts are also blocked cleanly
      await fetch(`${API_BASE}/api/tenants/admin/members/${pFree.id}/status`, {
        method: 'PUT',
        headers: { ...adminAuth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'deactivated' })
      }).then((r) => assert.equal(r.status, 200));

      const deactLogin5 = await fetch(`${API_BASE}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-tenant-subdomain': tempSub },
        body: JSON.stringify({ loginIdentifier: pFree.email, password: 'Password123!' })
      });
      assert.equal(deactLogin5.status, 403);
      assert.equal((await fetch(`${API_BASE}/api/auth/me`, { headers: pFree.auth })).status, 403);

      await fetch(`${API_BASE}/api/tenants/admin/members/${pFree.id}/status`, {
        method: 'PUT',
        headers: { ...adminAuth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'pending_approval' })
      }).then((r) => assert.equal(r.status, 200));

      const pendingLogin5 = await fetch(`${API_BASE}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-tenant-subdomain': tempSub },
        body: JSON.stringify({ loginIdentifier: pFree.email, password: 'Password123!' })
      });
      assert.equal(pendingLogin5.status, 403);
      assert.equal((await fetch(`${API_BASE}/api/auth/me`, { headers: pFree.auth })).status, 403);

      // Test pending_approval forgot-password using pPub so cooldown from active pFree check is isolated
      await fetch(`${API_BASE}/api/tenants/admin/members/${pPub.id}/status`, {
        method: 'PUT',
        headers: { ...adminAuth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'pending_approval' })
      }).then((r) => assert.equal(r.status, 200));

      const pendingForgot5 = await fetch(`${API_BASE}/api/auth/forgot-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-tenant-subdomain': tempSub },
        body: JSON.stringify({ loginIdentifier: pPub.email })
      }).then((r) => r.json());
      assert.equal(pendingForgot5.devPreviewOtp, undefined);

      await fetch(`${API_BASE}/api/tenants/admin/members/${pPub.id}/status`, {
        method: 'PUT',
        headers: { ...adminAuth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'active' })
      }).then((r) => assert.equal(r.status, 200));

      // Non-existent / deleted user JWT returns 401 cleanly
      const deletedUserJwt = jwt.sign(
        { id: new mongoose.Types.ObjectId().toString(), tenantId: tempTenantId, role: 'member' },
        process.env.JWT_SECRET || 'super_secret_jwt_key_for_matrimony_saas_2026',
        { expiresIn: '1h' }
      );
      const deletedMeRes = await fetch(`${API_BASE}/api/auth/me`, {
        headers: { Authorization: `Bearer ${deletedUserJwt}`, 'x-tenant-subdomain': tempSub }
      });
      assert.equal(deletedMeRes.status, 401);

      // 5) Reactivation restores full login, REST API, and Socket.io access immediately
      await fetch(`${API_BASE}/api/tenants/admin/members/${pFree.id}/status`, {
        method: 'PUT',
        headers: { ...adminAuth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'active' })
      }).then((r) => assert.equal(r.status, 200));

      assert.equal((await fetch(`${API_BASE}/api/auth/me`, { headers: pFree.auth })).status, 200);
      assert.equal(
        (
          await fetch(`${API_BASE}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-tenant-subdomain': tempSub },
            body: JSON.stringify({ loginIdentifier: pFree.email, password: 'Password123!' })
          })
        ).status,
        200
      );

      // Mid-session DB status suspension while Socket.io is open also blocks send_message & revokes socket
      const liveSid2 = await openLivePollingSocket(pFreeToken);
      await mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/matrimony_saas');
      await mongoose.connection.db
        .collection('users')
        .updateOne({ _id: new mongoose.Types.ObjectId(pFree.id) }, { $set: { status: 'suspended' } });
      await mongoose.disconnect();

      const midSuspEmit = await fetch(`${API_BASE}/socket.io/?EIO=4&transport=polling&sid=${liveSid2}`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        body: `420${JSON.stringify(['send_message', { receiverId: pBlur.id, content: 'Blocked mid-session' }])}`
      });
      assert.equal(midSuspEmit.status, 200);
      const midSuspPollRes = await fetch(`${API_BASE}/socket.io/?EIO=4&transport=polling&sid=${liveSid2}`);
      const midSuspPoll = await midSuspPollRes.text();
      assert.ok(!midSuspPoll.includes('message_sent'), `Suspended user must not send messages: ${midSuspPoll}`);
      assert.ok(
        midSuspPollRes.status === 400 ||
          midSuspPoll.includes('session_revoked') ||
          midSuspPoll.includes('"success":false') ||
          midSuspPoll.includes('41'),
        `Expected mid-session socket revocation, got ${midSuspPollRes.status}: ${midSuspPoll}`
      );

      // Verify neither blocked/post-suspension message was persisted
      const blurMsgsAfter = await fetch(`${API_BASE}/api/messages/${pFree.id}`, { headers: pBlur.auth }).then((r) =>
        r.json()
      );
      assert.equal(
        (blurMsgsAfter.messages || []).some(
          (m) => m.content === 'Should fail' || m.content === 'Blocked mid-session'
        ),
        false
      );
      assert.equal(
        (blurMsgsAfter.messages || []).some((m) => m.content === 'Before suspension msg'),
        true
      );

      // Verify notifications are NOT created/emitted for suspended recipients
      const suspKycReviewRes = await fetch(`${API_BASE}/api/tenants/admin/members/${pFree.id}/status`, {
        method: 'PUT',
        headers: { ...adminAuth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ kycStatus: 'rejected', kycNotes: 'Suspended test' })
      });
      assert.equal(suspKycReviewRes.status, 200);
      await mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/matrimony_saas');
      const suspNotifCount = await mongoose.connection.db.collection('notifications').countDocuments({
        userId: new mongoose.Types.ObjectId(pFree.id),
        type: 'kyc_reviewed'
      });
      await mongoose.disconnect();
      assert.equal(suspNotifCount, 0);

      // 6) Cross-tenant & Super Admin flows remain completely intact
      const crossActive5 = await fetch(`${API_BASE}/api/auth/me`, {
        headers: { Authorization: pOther.auth.Authorization, 'x-tenant-subdomain': tempSub }
      });
      assert.equal(crossActive5.status, 403);

      const superOverview5 = await fetch(`${API_BASE}/api/super-admin/overview`, { headers: superAuthHeaders });
      assert.equal(superOverview5.status, 200);

      // =========================================================================
      // Section 10: Task 6 — Secure OTP Generation, Verification & Rate Limiting
      // =========================================================================
      const otpA = await t2Register(tempSub, 'otpa', 'female', '71');
      const otpB = await t2Register(tempSub, 'otpb', 'male', '72');
      const otpC = await t2Register(tempSub, 'otpc', 'female', '73');
      const otpD = await t2Register(tempSub, 'otpd', 'male', '74');
      const otpE = await t2Register(tempSub, 'otpe', 'female', '75');

      // 1) Email OTP: hashed DB storage, valid verify, single-use reuse prevention
      const sendA1 = await fetch(`${API_BASE}/api/auth/send-email-otp`, {
        method: 'POST',
        headers: otpA.auth
      });
      const sendA1Body = await sendA1.json();
      assert.equal(sendA1.status, 200);
      assert.match(sendA1Body.devPreviewOtp || '', /^\d{6}$/);

      await mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/matrimony_saas');
      const otpADb = await mongoose.connection.db
        .collection('users')
        .findOne({ _id: new mongoose.Types.ObjectId(otpA.id) });
      await mongoose.disconnect();
      assert.match(otpADb.security?.emailOtpHash || '', /^[a-f0-9]{64}$/);
      assert.notEqual(otpADb.security?.emailOtpHash, sendA1Body.devPreviewOtp);

      const verifyAOk = await fetch(`${API_BASE}/api/auth/verify-email-otp`, {
        method: 'POST',
        headers: otpA.jsonAuth,
        body: JSON.stringify({ otp: sendA1Body.devPreviewOtp })
      });
      assert.equal(verifyAOk.status, 200);
      const verifyAOkBody = await verifyAOk.json();
      assert.equal(verifyAOkBody.user?.verification?.isEmailVerified, true);

      // Reusing an already-verified email OTP fails
      const reuseA = await fetch(`${API_BASE}/api/auth/verify-email-otp`, {
        method: 'POST',
        headers: otpA.jsonAuth,
        body: JSON.stringify({ otp: sendA1Body.devPreviewOtp })
      });
      assert.equal(reuseA.status, 400);

      // Single-use reuse on an unverified user (e.g. if hash cleared cleanly on success on otpB)
      const sendB1 = await fetch(`${API_BASE}/api/auth/send-email-otp`, {
        method: 'POST',
        headers: otpB.auth
      }).then((r) => r.json());
      const verifyB1 = await fetch(`${API_BASE}/api/auth/verify-email-otp`, {
        method: 'POST',
        headers: otpB.jsonAuth,
        body: JSON.stringify({ otp: sendB1.devPreviewOtp })
      });
      assert.equal(verifyB1.status, 200);
      await mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/matrimony_saas');
      const otpBDbAfter = await mongoose.connection.db
        .collection('users')
        .findOne({ _id: new mongoose.Types.ObjectId(otpB.id) });
      await mongoose.disconnect();
      assert.equal(otpBDbAfter.security?.emailOtpHash, undefined);

      // 2) Expired Email OTP fails cleanly
      const sendC1 = await fetch(`${API_BASE}/api/auth/send-email-otp`, {
        method: 'POST',
        headers: otpC.auth
      }).then((r) => r.json());
      await mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/matrimony_saas');
      await mongoose.connection.db.collection('users').updateOne(
        { _id: new mongoose.Types.ObjectId(otpC.id) },
        { $set: { 'security.emailOtpExpires': new Date(Date.now() - 60000) } }
      );
      await mongoose.disconnect();

      const expiredEmailVerify = await fetch(`${API_BASE}/api/auth/verify-email-otp`, {
        method: 'POST',
        headers: otpC.jsonAuth,
        body: JSON.stringify({ otp: sendC1.devPreviewOtp })
      });
      assert.equal(expiredEmailVerify.status, 400);

      // 3) Cooldown / rate limit on repeat send-email-otp + 5 max incorrect attempts lockout
      const sendD1 = await fetch(`${API_BASE}/api/auth/send-email-otp`, {
        method: 'POST',
        headers: otpD.auth
      }).then((r) => r.json());
      assert.ok(sendD1.devPreviewOtp);

      const repeatSendD2 = await fetch(`${API_BASE}/api/auth/send-email-otp`, {
        method: 'POST',
        headers: otpD.auth
      });
      assert.equal(repeatSendD2.status, 429);

      // Parameter injection rejected cleanly
      const badTypeOtp = await fetch(`${API_BASE}/api/auth/verify-email-otp`, {
        method: 'POST',
        headers: otpD.jsonAuth,
        body: JSON.stringify({ otp: { $ne: '' } })
      });
      assert.equal(badTypeOtp.status, 400);

      // 4 incorrect attempts return 400, 5th locks out (429), real OTP blocked while locked (429)
      for (let i = 0; i < 4; i++) {
        const wrongTry = await fetch(`${API_BASE}/api/auth/verify-email-otp`, {
          method: 'POST',
          headers: otpD.jsonAuth,
          body: JSON.stringify({ otp: `00000${i}` })
        });
        assert.equal(wrongTry.status, 400);
      }
      const lockTry5 = await fetch(`${API_BASE}/api/auth/verify-email-otp`, {
        method: 'POST',
        headers: otpD.jsonAuth,
        body: JSON.stringify({ otp: '999999' })
      });
      assert.equal(lockTry5.status, 429);

      const lockedRealTry = await fetch(`${API_BASE}/api/auth/verify-email-otp`, {
        method: 'POST',
        headers: otpD.jsonAuth,
        body: JSON.stringify({ otp: sendD1.devPreviewOtp })
      });
      assert.equal(lockedRealTry.status, 429);

      // 4) Forgot-password & Reset-password: non-enumerating, identifier normalization anti-bypass, expiry, reuse, lockout
      const unknownForgot = await fetch(`${API_BASE}/api/auth/forgot-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-tenant-subdomain': tempSub },
        body: JSON.stringify({ loginIdentifier: `nonexistent_${t2Nonce}@example.com` })
      });
      const unknownForgotBody = await unknownForgot.json();
      assert.equal(unknownForgot.status, 200);
      assert.equal(unknownForgotBody.devPreviewOtp, undefined);

      const forgotA1 = await fetch(`${API_BASE}/api/auth/forgot-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-tenant-subdomain': tempSub },
        body: JSON.stringify({ loginIdentifier: otpA.email })
      });
      assert.equal(forgotA1.status, 200);

      // Parameter casing/spacing tampering cannot bypass cooldown/rate limit
      const forgotATamperedRepeat = await fetch(`${API_BASE}/api/auth/forgot-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-tenant-subdomain': tempSub.toUpperCase() },
        body: JSON.stringify({ loginIdentifier: `  ${otpA.email.toUpperCase()}  ` })
      });
      assert.equal(forgotATamperedRepeat.status, 429);

      const forgotInjectAttempt = await fetch(`${API_BASE}/api/auth/forgot-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-tenant-subdomain': tempSub },
        body: JSON.stringify({ loginIdentifier: { $ne: '' } })
      });
      assert.equal(forgotInjectAttempt.status, 400);

      // Expired reset OTP rejected
      const forgotB1 = await fetch(`${API_BASE}/api/auth/forgot-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-tenant-subdomain': tempSub },
        body: JSON.stringify({ loginIdentifier: otpB.email })
      }).then((r) => r.json());
      await mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/matrimony_saas');
      await mongoose.connection.db.collection('users').updateOne(
        { _id: new mongoose.Types.ObjectId(otpB.id) },
        { $set: { 'security.resetPasswordExpires': new Date(Date.now() - 60000) } }
      );
      await mongoose.disconnect();
      const expiredResetB = await fetch(`${API_BASE}/api/auth/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-tenant-subdomain': tempSub },
        body: JSON.stringify({
          loginIdentifier: otpB.email,
          otp: forgotB1.devPreviewOtp,
          newPassword: 'ExpiredReset123!'
        })
      });
      assert.equal(expiredResetB.status, 400);

      // Valid reset succeeds and single-use prevents replay
      const forgotC1 = await fetch(`${API_BASE}/api/auth/forgot-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-tenant-subdomain': tempSub },
        body: JSON.stringify({ loginIdentifier: otpC.email })
      }).then((r) => r.json());
      const resetC1 = await fetch(`${API_BASE}/api/auth/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-tenant-subdomain': tempSub },
        body: JSON.stringify({
          loginIdentifier: otpC.email,
          otp: forgotC1.devPreviewOtp,
          newPassword: 'NewOtpPassword123!'
        })
      });
      assert.equal(resetC1.status, 200);

      const reuseResetC = await fetch(`${API_BASE}/api/auth/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-tenant-subdomain': tempSub },
        body: JSON.stringify({
          loginIdentifier: otpC.email,
          otp: forgotC1.devPreviewOtp,
          newPassword: 'ReplayPassword123!'
        })
      });
      assert.equal(reuseResetC.status, 400);

      // 5 wrong reset OTP attempts lock out and invalidate real OTP
      const forgotD1 = await fetch(`${API_BASE}/api/auth/forgot-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-tenant-subdomain': tempSub },
        body: JSON.stringify({ loginIdentifier: otpD.email })
      }).then((r) => r.json());
      for (let i = 0; i < 4; i++) {
        const wrongReset = await fetch(`${API_BASE}/api/auth/reset-password`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-tenant-subdomain': tempSub },
          body: JSON.stringify({
            loginIdentifier: otpD.email,
            otp: `11111${i}`,
            newPassword: 'GuessPassword123!'
          })
        });
        assert.equal(wrongReset.status, 400);
      }
      const resetLock5 = await fetch(`${API_BASE}/api/auth/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-tenant-subdomain': tempSub },
        body: JSON.stringify({
          loginIdentifier: otpD.email,
          otp: '999998',
          newPassword: 'GuessPassword123!'
        })
      });
      assert.equal(resetLock5.status, 429);

      const lockedRealReset = await fetch(`${API_BASE}/api/auth/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-tenant-subdomain': tempSub },
        body: JSON.stringify({
          loginIdentifier: otpD.email,
          otp: forgotD1.devPreviewOtp,
          newPassword: 'ValidResetBlocked123!'
        })
      });
      assert.equal(lockedRealReset.status, 429);

      // 5) Production NODE_ENV=production fails closed without SMTP & never exposes devPreviewOtp over HTTP
      await mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/matrimony_saas');
      const prodApp = express();
      prodApp.use(express.json());
      prodApp.use('/api/auth', require('../src/routes/authRoutes'));
      const prodServer = prodApp.listen(0);
      const prevNodeEnv = process.env.NODE_ENV;
      const prevJwtSecret = process.env.JWT_SECRET;
      const prodTestSecret = `task6_prod_jwt_${crypto.randomBytes(24).toString('hex')}`;
      process.env.NODE_ENV = 'production';
      process.env.JWT_SECRET = prodTestSecret;
      const prodOtpEHeaders = {
        Authorization: `Bearer ${jwt.sign({ id: otpE.id, tenantId: tempTenantId, role: 'member' }, prodTestSecret)}`,
        'x-tenant-subdomain': tempSub
      };
      try {
        const prodBase = `http://127.0.0.1:${prodServer.address().port}`;
        // Unconfigured SMTP in production must fail safely instead of falling back to dev preview
        mailer.setMailerTransportForTest(null);
        const prodUnconfiguredRes = await fetch(`${prodBase}/api/auth/send-email-otp`, {
          method: 'POST',
          headers: prodOtpEHeaders
        });
        assert.equal(prodUnconfiguredRes.status, 503);
        const prodUnconfiguredBody = await prodUnconfiguredRes.json();
        assert.equal(prodUnconfiguredBody.devPreviewOtp, undefined);

        // With SMTP/transport available in production, OTPs send cleanly with devPreviewOtp scrubbed
        mailer.setMailerTransportForTest({
          verify: async () => true,
          sendMail: async () => ({ messageId: 'prod-otp-ok' })
        });
        const prodEmailOtpRes = await fetch(`${prodBase}/api/auth/send-email-otp`, {
          method: 'POST',
          headers: prodOtpEHeaders
        });
        const prodEmailOtpBody = await prodEmailOtpRes.json();
        assert.equal(prodEmailOtpRes.status, 200);
        assert.equal(prodEmailOtpBody.devPreviewOtp, undefined);

        const prodForgotRes = await fetch(`${prodBase}/api/auth/forgot-password`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-tenant-subdomain': tempSub },
          body: JSON.stringify({ loginIdentifier: otpE.email })
        });
        const prodForgotBody = await prodForgotRes.json();
        assert.equal(prodForgotRes.status, 200);
        assert.equal(prodForgotBody.devPreviewOtp, undefined);
      } finally {
        mailer.setMailerTransportForTest(null);
        process.env.NODE_ENV = prevNodeEnv;
        if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = prevJwtSecret;
        prodServer.close();
        await mongoose.disconnect();
      }

      // 6) Agency onboarding rate limiting (per-email/subdomain even with casing variations)
      const dupSub = `dupob${t2Nonce}`;
      const dupEmail = `owner_${t2Nonce}@agencytest.com`;
      const ob1 = await fetch(`${API_BASE}/api/tenants/onboard`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyName: 'Dup Test Agency',
          subdomain: dupSub,
          adminEmail: dupEmail,
          adminPassword: 'Password123!'
        })
      });
      assert.equal(ob1.status, 201);
      for (let i = 0; i < 2; i++) {
        await fetch(`${API_BASE}/api/tenants/onboard`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            companyName: 'Dup Test Agency',
            subdomain: dupSub,
            adminEmail: `  ${dupEmail.toUpperCase()} `,
            adminPassword: 'Password123!'
          })
        });
      }
      const ob4Blocked = await fetch(`${API_BASE}/api/tenants/onboard`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyName: 'Dup Test Agency',
          subdomain: dupSub,
          adminEmail: dupEmail.toUpperCase(),
          adminPassword: 'Password123!'
        })
      });
      assert.equal(ob4Blocked.status, 429);

      // Clean up temporary dupSub tenant
      await mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/matrimony_saas');
      const dupTenantDoc = await mongoose.connection.db.collection('tenants').findOne({ subdomain: dupSub });
      if (dupTenantDoc) {
        await mongoose.connection.db.collection('usageledgers').deleteMany({ tenantId: dupTenantDoc._id });
        await mongoose.connection.db.collection('users').deleteMany({ tenantId: dupTenantDoc._id });
        await mongoose.connection.db.collection('tenants').deleteOne({ _id: dupTenantDoc._id });
      }
      await mongoose.disconnect();

      // =========================================================================
      // Section 11: Task 7 — Super Admin Management, Analytics, & Usage Ledger
      // =========================================================================
      // 1) Access control: unauthenticated -> 401; tenant_admin & member -> 403
      assert.equal((await fetch(`${API_BASE}/api/super-admin/overview`)).status, 401);
      assert.equal((await fetch(`${API_BASE}/api/super-admin/tenants/${tempTenantId}`)).status, 401);
      assert.equal((await fetch(`${API_BASE}/api/super-admin/usage-ledger`)).status, 401);

      assert.equal(
        (await fetch(`${API_BASE}/api/super-admin/overview`, { headers: { Authorization: adminAuth.Authorization } }))
          .status,
        403
      );
      assert.equal(
        (
          await fetch(`${API_BASE}/api/super-admin/tenants/${tempTenantId}`, {
            headers: { Authorization: adminAuth.Authorization }
          })
        ).status,
        403
      );
      assert.equal(
        (
          await fetch(`${API_BASE}/api/super-admin/tenants/${tempTenantId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', Authorization: adminAuth.Authorization },
            body: JSON.stringify({ isActive: false })
          })
        ).status,
        403
      );
      assert.equal(
        (await fetch(`${API_BASE}/api/super-admin/usage-ledger`, { headers: { Authorization: adminAuth.Authorization } }))
          .status,
        403
      );
      assert.equal(
        (await fetch(`${API_BASE}/api/super-admin/overview`, { headers: { Authorization: otpA.auth.Authorization } }))
          .status,
        403
      );

      // Input validations on Super Admin IDs & parameters
      assert.equal(
        (await fetch(`${API_BASE}/api/super-admin/tenants/invalid-id`, { headers: superAuthHeaders })).status,
        400
      );
      assert.equal(
        (
          await fetch(`${API_BASE}/api/super-admin/tenants/invalid-id`, {
            method: 'PUT',
            headers: superAuthHeaders,
            body: JSON.stringify({ isActive: false })
          })
        ).status,
        400
      );
      assert.equal(
        (
          await fetch(`${API_BASE}/api/super-admin/tenants/${tempTenantId}`, {
            method: 'PUT',
            headers: superAuthHeaders,
            body: JSON.stringify({ plan: 'invalid_tier' })
          })
        ).status,
        400
      );
      assert.equal(
        (
          await fetch(`${API_BASE}/api/super-admin/usage-ledger?tenantId=bad-id`, { headers: superAuthHeaders })
        ).status,
        400
      );
      assert.equal(
        (
          await fetch(`${API_BASE}/api/super-admin/usage-ledger?eventType=unknown_evt`, { headers: superAuthHeaders })
        ).status,
        400
      );

      // 2) Insert failed & unverified B2B SaaS payments for tempSub -> must NOT count toward revenue
      await mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/matrimony_saas');
      const db7 = mongoose.connection.db;
      const paidSaasDocs7 = await db7
        .collection('payments')
        .find({ tenantId: new mongoose.Types.ObjectId(tempTenantId), billingScope: 'b2b_saas', status: 'paid' })
        .toArray();
      const expectedTempSaasRevenue = paidSaasDocs7.reduce((sum, p) => sum + Number(p.amount || 0), 0);
      assert.ok(expectedTempSaasRevenue > 0, 'Expected verified paid B2B SaaS revenue on tempSub');

      await db7.collection('payments').insertMany([
        {
          tenantId: new mongoose.Types.ObjectId(tempTenantId),
          userId: new mongoose.Types.ObjectId(otpA.id),
          billingScope: 'b2b_saas',
          saasPlan: 'enterprise',
          billingCycle: 'yearly',
          planName: 'Failed SaaS Attempt',
          amount: 9999,
          currency: 'USD',
          contactCreditsAdded: 0,
          durationDays: 365,
          provider: 'stripe',
          gatewayMode: 'sandbox',
          transactionRef: `failed_saas_${t2Nonce}`,
          status: 'failed',
          createdAt: new Date(),
          updatedAt: new Date()
        },
        {
          tenantId: new mongoose.Types.ObjectId(tempTenantId),
          userId: new mongoose.Types.ObjectId(otpA.id),
          billingScope: 'b2b_saas',
          saasPlan: 'growth',
          billingCycle: 'monthly',
          planName: 'Unverified Created SaaS',
          amount: 8888,
          currency: 'USD',
          contactCreditsAdded: 0,
          durationDays: 30,
          provider: 'razorpay',
          gatewayMode: 'sandbox',
          transactionRef: `created_saas_${t2Nonce}`,
          status: 'created',
          createdAt: new Date(),
          updatedAt: new Date()
        }
      ]);

      const expectedTempMembers7 = await db7
        .collection('users')
        .countDocuments({ tenantId: new mongoose.Types.ObjectId(tempTenantId), role: 'member' });
      const expectedTotalMembers7 = await db7.collection('users').countDocuments({ role: 'member' });
      const expectedActiveMembers7 = await db7
        .collection('users')
        .countDocuments({ role: 'member', status: 'active' });
      const expectedAllPaidSaas7 = await db7
        .collection('payments')
        .aggregate([
          { $match: { billingScope: 'b2b_saas', status: 'paid' } },
          { $group: { _id: null, total: { $sum: '$amount' }, count: { $sum: 1 } } }
        ])
        .toArray();
      await mongoose.disconnect();

      // 3) Overview analytics, filters, & agency details match real DB records (failed/created excluded)
      const overviewRes7 = await fetch(`${API_BASE}/api/super-admin/overview?search=${tempSub}`, {
        headers: superAuthHeaders
      });
      const overviewBody7 = await overviewRes7.json();
      assert.equal(overviewRes7.status, 200);
      assert.equal(overviewBody7.stats.totalMembers, expectedTotalMembers7);
      assert.equal(overviewBody7.stats.activeMembers, expectedActiveMembers7);
      assert.equal(overviewBody7.stats.verifiedSaasRevenueUsd, expectedAllPaidSaas7[0]?.total || 0);
      assert.equal(overviewBody7.stats.verifiedSaasPaymentsCount, expectedAllPaidSaas7[0]?.count || 0);
      assert.ok(Array.isArray(overviewBody7.analytics?.monthlyRevenueTrends));
      assert.ok(overviewBody7.analytics.monthlyRevenueTrends.length >= 1);
      assert.equal(overviewBody7.analytics?.planDistribution?.length, 4);

      assert.equal(overviewBody7.tenants.length, 1);
      const tempOverviewCard = overviewBody7.tenants[0];
      assert.equal(tempOverviewCard.memberCount, expectedTempMembers7);
      assert.equal(tempOverviewCard.verifiedSaasRevenueUsd, expectedTempSaasRevenue);
      assert.ok(tempOverviewCard.subscriptionState?.startedAt);
      assert.ok(tempOverviewCard.subscriptionState?.expiresAt);

      const emptySearchRes7 = await fetch(`${API_BASE}/api/super-admin/overview?search=no_such_agency_${t2Nonce}`, {
        headers: superAuthHeaders
      }).then((r) => r.json());
      assert.equal(emptySearchRes7.tenants.length, 0);

      // Single agency detail endpoint verifies subscription state, revenue exclusion, & tenant-isolated ledger
      const detailRes7 = await fetch(`${API_BASE}/api/super-admin/tenants/${tempTenantId}`, {
        headers: superAuthHeaders
      });
      const detailBody7 = await detailRes7.json();
      assert.equal(detailRes7.status, 200);
      assert.equal(detailBody7.memberBreakdown.totalMembers, expectedTempMembers7);
      assert.equal(detailBody7.revenue.verifiedSaasRevenueUsd, expectedTempSaasRevenue);
      assert.ok(detailBody7.payments.some((p) => p.status === 'failed' && p.amount === 9999));
      assert.ok(detailBody7.recentUsage.every((u) => String(u.tenantId) === tempTenantId));
      assert.ok(detailBody7.usageSummary.some((u) => u.eventType === 'saas_subscription_paid'));
      assert.ok(detailBody7.usageSummary.some((u) => u.eventType === 'member_registered'));
      assert.ok(detailBody7.usageSummary.some((u) => u.eventType === 'agency_onboarded'));

      // 4) Suspending & reactivating agency blocks/restores access while preserving data
      const susp7 = await fetch(`${API_BASE}/api/super-admin/tenants/${tempTenantId}`, {
        method: 'PUT',
        headers: superAuthHeaders,
        body: JSON.stringify({ isActive: false })
      });
      assert.equal(susp7.status, 200);
      assert.equal((await fetch(`${API_BASE}/api/users/search`, { headers: { 'x-tenant-subdomain': tempSub } })).status, 403);

      const detailWhileSusp7 = await fetch(`${API_BASE}/api/super-admin/tenants/${tempTenantId}`, {
        headers: superAuthHeaders
      }).then((r) => r.json());
      assert.equal(detailWhileSusp7.memberBreakdown.totalMembers, expectedTempMembers7);
      assert.equal(detailWhileSusp7.revenue.verifiedSaasRevenueUsd, expectedTempSaasRevenue);

      const filterSusp7 = await fetch(`${API_BASE}/api/super-admin/overview?status=suspended&search=${tempSub}`, {
        headers: superAuthHeaders
      }).then((r) => r.json());
      assert.equal(filterSusp7.tenants.length, 1);

      const reactivate7 = await fetch(`${API_BASE}/api/super-admin/tenants/${tempTenantId}`, {
        method: 'PUT',
        headers: superAuthHeaders,
        body: JSON.stringify({ isActive: true })
      });
      assert.equal(reactivate7.status, 200);
      assert.equal((await fetch(`${API_BASE}/api/users/search`, { headers: { 'x-tenant-subdomain': tempSub } })).status, 200);

      // Expired state filter via past expiresAt
      await fetch(`${API_BASE}/api/super-admin/tenants/${otherTenantId}`, {
        method: 'PUT',
        headers: superAuthHeaders,
        body: JSON.stringify({ expiresAt: new Date(Date.now() - 86400000).toISOString() })
      }).then((r) => assert.equal(r.status, 200));
      const expiredFilter7 = await fetch(`${API_BASE}/api/super-admin/overview?status=expired&search=${otherSub}`, {
        headers: superAuthHeaders
      }).then((r) => r.json());
      assert.equal(expiredFilter7.tenants.length, 1);
      assert.equal(expiredFilter7.tenants[0].subscriptionState.effectiveStatus, 'expired');

      // 5) Usage Ledger idempotency (no duplicates) & strict tenant isolation
      await mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/matrimony_saas');
      const dupLedger1 = await recordUsageEvent({
        tenantId: new mongoose.Types.ObjectId(tempTenantId),
        eventType: 'contact_unlocked',
        quantity: 1,
        unit: 'credits',
        referenceId: `idemp_ledger_${t2Nonce}`
      });
      const dupLedger2 = await recordUsageEvent({
        tenantId: new mongoose.Types.ObjectId(tempTenantId),
        eventType: 'contact_unlocked',
        quantity: 1,
        unit: 'credits',
        referenceId: `idemp_ledger_${t2Nonce}`
      });
      assert.equal(dupLedger1.recorded, true);
      assert.equal(dupLedger2.recorded, false);
      assert.equal(dupLedger2.duplicate, true);
      const idempCount = await mongoose.connection.db.collection('usageledgers').countDocuments({
        tenantId: new mongoose.Types.ObjectId(tempTenantId),
        eventType: 'contact_unlocked',
        referenceId: `idemp_ledger_${t2Nonce}`
      });
      await mongoose.disconnect();
      assert.equal(idempCount, 1);

      const tempLedgerRes7 = await fetch(`${API_BASE}/api/super-admin/usage-ledger?tenantId=${tempTenantId}&limit=200`, {
        headers: superAuthHeaders
      });
      const tempLedgerBody7 = await tempLedgerRes7.json();
      assert.equal(tempLedgerRes7.status, 200);
      assert.ok(tempLedgerBody7.entries.length > 0);
      assert.equal(
        tempLedgerBody7.entries.every((e) => String(e.tenantId?._id || e.tenantId) === tempTenantId),
        true
      );

      const otherLedgerRes7 = await fetch(`${API_BASE}/api/super-admin/usage-ledger?tenantId=${otherTenantId}&limit=200`, {
        headers: superAuthHeaders
      });
      const otherLedgerBody7 = await otherLedgerRes7.json();
      assert.equal(otherLedgerRes7.status, 200);
      assert.ok(otherLedgerBody7.entries.length > 0);
      assert.equal(
        otherLedgerBody7.entries.every((e) => String(e.tenantId?._id || e.tenantId) === otherTenantId),
        true
      );

      // =========================================================================
      // Section 12: Task 8 — SaaS Subscription Expiry, Grace Period & Renewal
      // =========================================================================
      // 1) Expired trial agency (otherSub) has NO grace period and is immediately hard-blocked
      const expTrialCfg8 = await fetch(`${API_BASE}/api/tenants/config/${otherSub}`);
      const expTrialCfgBody8 = await expTrialCfg8.json();
      assert.equal(expTrialCfg8.status, 403);
      assert.equal(expTrialCfgBody8.code, 'SUBSCRIPTION_EXPIRED');
      assert.equal(expTrialCfgBody8.tenant, undefined);
      assert.equal(expTrialCfgBody8.subscriptionState?.isExpired, true);
      assert.equal(expTrialCfgBody8.subscriptionState?.inGracePeriod, false);

      const expTrialStats8 = await fetch(`${API_BASE}/api/tenants/admin/stats`, {
        headers: { 'x-tenant-subdomain': otherSub, Authorization: `Bearer ${otherOnboard.adminToken}` }
      });
      assert.equal(expTrialStats8.status, 403);

      const expTrialLogin8 = await fetch(`${API_BASE}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-tenant-subdomain': otherSub },
        body: JSON.stringify({ loginIdentifier: `admin@${otherSub}.com`, password: 'password123' })
      });
      assert.equal(expTrialLogin8.status, 403);

      // Existing data preserved and still manageable by Super Admin
      const superViewExpTrial8 = await fetch(`${API_BASE}/api/super-admin/tenants/${otherTenantId}`, {
        headers: superAuthHeaders
      });
      const superViewExpTrialBody8 = await superViewExpTrial8.json();
      assert.equal(superViewExpTrial8.status, 200);
      assert.equal(superViewExpTrialBody8.tenant.subscriptionState.isExpired, true);
      assert.ok(superViewExpTrialBody8.memberBreakdown.totalMembers >= 1);

      // 2) Active paid agency -> configurable grace period behavior (tempSub is on paid enterprise plan)
      const activeCfg8 = await fetch(`${API_BASE}/api/tenants/config/${tempSub}`).then((r) => r.json());
      assert.equal(activeCfg8.success, true);
      assert.equal(activeCfg8.tenant.subscriptionState.inGracePeriod, false);

      // Set expiresAt to 1 day ago (inside default 3-day SAAS_GRACE_PERIOD_DAYS)
      await fetch(`${API_BASE}/api/super-admin/tenants/${tempTenantId}`, {
        method: 'PUT',
        headers: superAuthHeaders,
        body: JSON.stringify({ status: 'active', expiresAt: new Date(Date.now() - 86400000).toISOString() })
      }).then((r) => assert.equal(r.status, 200));

      const graceCfgRes8 = await fetch(`${API_BASE}/api/tenants/config/${tempSub}`);
      const graceCfgBody8 = await graceCfgRes8.json();
      assert.equal(graceCfgRes8.status, 200);
      assert.equal(graceCfgBody8.tenant.subscriptionState.effectiveStatus, 'grace_period');
      assert.equal(graceCfgBody8.tenant.subscriptionState.inGracePeriod, true);
      assert.ok(graceCfgBody8.tenant.subscriptionState.graceEndsAt);

      // Existing members/admins can read, log in, and open Socket.io during grace period
      assert.equal((await fetch(`${API_BASE}/api/auth/me`, { headers: m1Auth })).status, 200);
      assert.equal((await fetch(`${API_BASE}/api/users/search`, { headers: tenantHeaders })).status, 200);
      assert.equal((await fetch(`${API_BASE}/api/tenants/admin/stats`, { headers: adminAuth })).status, 200);
      const graceLogin8 = await fetch(`${API_BASE}/api/auth/login`, {
        method: 'POST',
        headers: tenantHeaders,
        body: JSON.stringify({ loginIdentifier: `m1@${tempSub}.com`, password: 'resetpass123' })
      });
      assert.equal(graceLogin8.status, 200);

      // New member registrations & new B2C membership orders are restricted during grace period
      const graceRegBlocked8 = await fetch(`${API_BASE}/api/auth/register`, {
        method: 'POST',
        headers: tenantHeaders,
        body: JSON.stringify({
          email: `grace_new_${t2Nonce}@${tempSub}.com`,
          phone: '9911887766',
          password: 'password123',
          firstName: 'Grace',
          lastName: 'Blocked',
          gender: 'female',
          dob: '1997-01-01',
          religion: 'Hindu'
        })
      });
      assert.equal(graceRegBlocked8.status, 403);
      assert.equal((await graceRegBlocked8.json()).code, 'GRACE_PERIOD_RESTRICTED');

      const graceB2cOrderBlocked8 = await fetch(`${API_BASE}/api/users/membership/create-order`, {
        method: 'POST',
        headers: m1Auth,
        body: JSON.stringify({ planType: 'silver', provider: 'razorpay' })
      });
      assert.equal(graceB2cOrderBlocked8.status, 403);
      assert.equal((await graceB2cOrderBlocked8.json()).code, 'GRACE_PERIOD_RESTRICTED');

      const graceFilter8 = await fetch(`${API_BASE}/api/super-admin/overview?status=grace_period&search=${tempSub}`, {
        headers: superAuthHeaders
      }).then((r) => r.json());
      assert.equal(graceFilter8.tenants.length, 1);
      assert.equal(graceFilter8.tenants[0].subscriptionState.effectiveStatus, 'grace_period');

      // Open live Socket.io session before exceeding grace window
      const liveSocketBeforeExp8 = await openLivePollingSocket(m1.token);

      // 3) Move paid expiresAt beyond grace window (5 days ago) -> full lockout + socket revocation
      await fetch(`${API_BASE}/api/super-admin/tenants/${tempTenantId}`, {
        method: 'PUT',
        headers: superAuthHeaders,
        body: JSON.stringify({ expiresAt: new Date(Date.now() - 5 * 86400000).toISOString() })
      }).then((r) => assert.equal(r.status, 200));

      const hardExpCfg8 = await fetch(`${API_BASE}/api/tenants/config/${tempSub}`);
      const hardExpCfgBody8 = await hardExpCfg8.json();
      assert.equal(hardExpCfg8.status, 403);
      assert.equal(hardExpCfgBody8.code, 'SUBSCRIPTION_EXPIRED');
      assert.equal(hardExpCfgBody8.tenant, undefined);

      // Old JWTs, x-tenant-id header, subdomain query, and public auth endpoints all blocked
      assert.equal((await fetch(`${API_BASE}/api/auth/me`, { headers: m1Auth })).status, 403);
      assert.equal(
        (await fetch(`${API_BASE}/api/users/search`, { headers: { 'x-tenant-id': tempTenantId } })).status,
        403
      );
      assert.equal((await fetch(`${API_BASE}/api/users/search?tenant=${tempSub}`)).status, 403);
      assert.equal((await fetch(`${API_BASE}/api/interests?type=received`, { headers: m1Auth })).status, 403);
      assert.equal((await fetch(`${API_BASE}/api/messages/conversations`, { headers: m1Auth })).status, 403);
      assert.equal((await fetch(`${API_BASE}/api/notifications`, { headers: m1Auth })).status, 403);
      assert.equal((await fetch(`${API_BASE}/api/tenants/admin/stats`, { headers: adminAuth })).status, 403);
      assert.equal((await fetch(`${API_BASE}/api/tenants/admin/members`, { headers: adminAuth })).status, 403);

      const expLoginBlocked8 = await fetch(`${API_BASE}/api/auth/login`, {
        method: 'POST',
        headers: tenantHeaders,
        body: JSON.stringify({ loginIdentifier: `m1@${tempSub}.com`, password: 'resetpass123' })
      });
      assert.equal(expLoginBlocked8.status, 403);

      // Existing open Socket.io session disconnected & new handshakes rejected
      const postExpSocketPoll8 = await fetch(`${API_BASE}/socket.io/?EIO=4&transport=polling&sid=${liveSocketBeforeExp8}`);
      const postExpSocketText8 = await postExpSocketPoll8.text();
      assert.ok(
        postExpSocketPoll8.status === 400 ||
          postExpSocketText8.includes('session_revoked') ||
          postExpSocketText8.includes('41'),
        `Expected expired socket termination, got ${postExpSocketPoll8.status}: ${postExpSocketText8}`
      );
      const expSocketHandshake8 = await checkSocketHandshake({ token: m1.token });
      assert.ok(expSocketHandshake8.includes('44'), `Expected expired socket rejection, got: ${expSocketHandshake8}`);

      // Super Admin still sees full tenant record cleanly
      assert.equal(
        (await fetch(`${API_BASE}/api/super-admin/tenants/${tempTenantId}`, { headers: superAuthHeaders })).status,
        200
      );

      // 4) Billing-scoped admin renewal + failed payment guard + restoration after expiry
      const memberRenewAuthFail8 = await fetch(`${API_BASE}/api/tenants/admin/subscription/renew-auth`, {
        method: 'POST',
        headers: tenantHeaders,
        body: JSON.stringify({ loginIdentifier: `m1@${tempSub}.com`, password: 'resetpass123' })
      });
      assert.equal(memberRenewAuthFail8.status, 403);

      const adminRenewAuthRes8 = await fetch(`${API_BASE}/api/tenants/admin/subscription/renew-auth`, {
        method: 'POST',
        headers: tenantHeaders,
        body: JSON.stringify({ loginIdentifier: `admin@${tempSub}.com`, password: 'password123' })
      });
      const adminRenewAuthBody8 = await adminRenewAuthRes8.json();
      assert.equal(adminRenewAuthRes8.status, 200);
      assert.ok(adminRenewAuthBody8.token);

      const renewHeaders8 = { ...tenantHeaders, Authorization: `Bearer ${adminRenewAuthBody8.token}` };
      // Still blocked from non-billing admin endpoints until renewed
      assert.equal((await fetch(`${API_BASE}/api/tenants/admin/stats`, { headers: renewHeaders8 })).status, 403);
      assert.equal((await fetch(`${API_BASE}/api/tenants/admin/subscription`, { headers: renewHeaders8 })).status, 200);

      const renewOrderRes8 = await fetch(`${API_BASE}/api/tenants/admin/subscription/create-order`, {
        method: 'POST',
        headers: renewHeaders8,
        body: JSON.stringify({ plan: 'enterprise', billingCycle: 'monthly', provider: 'razorpay' })
      });
      const renewOrderBody8 = await renewOrderRes8.json();
      assert.equal(renewOrderRes8.status, 201);

      // Tampered payment verify must fail & leave tenant expired
      const badRenewVerify8 = await fetch(`${API_BASE}/api/tenants/admin/subscription/verify-payment`, {
        method: 'POST',
        headers: renewHeaders8,
        body: JSON.stringify({
          orderId: renewOrderBody8.order.orderId,
          paymentId: `pay_bad_renew_${t2Nonce}`,
          sandboxConfirmToken: 'tampered_token_xyz'
        })
      });
      assert.equal(badRenewVerify8.status, 400);
      assert.equal((await fetch(`${API_BASE}/api/tenants/config/${tempSub}`)).status, 403);

      // Failed gateway webhook must NOT restore access
      const failedHookPayload8 = JSON.stringify({
        event: 'payment.failed',
        payload: { payment: { entity: { id: `pay_hook_fail_${t2Nonce}`, order_id: renewOrderBody8.order.orderId } } }
      });
      const failedHookSig8 = crypto.createHmac('sha256', SANDBOX_SECRET).update(failedHookPayload8).digest('hex');
      await fetch(`${API_BASE}/api/webhooks/payments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': failedHookSig8 },
        body: failedHookPayload8
      });
      assert.equal((await fetch(`${API_BASE}/api/tenants/config/${tempSub}`)).status, 403);

      // Valid renewal payment restores portal immediately with fresh 30-day window from now
      const beforeRenewMs = Date.now();
      const goodRenewVerifyRes8 = await fetch(`${API_BASE}/api/tenants/admin/subscription/verify-payment`, {
        method: 'POST',
        headers: renewHeaders8,
        body: JSON.stringify({
          orderId: renewOrderBody8.order.orderId,
          paymentId: `pay_renew_ok_${t2Nonce}`,
          sandboxConfirmToken: renewOrderBody8.order.sandboxConfirmToken
        })
      });
      const goodRenewVerifyBody8 = await goodRenewVerifyRes8.json();
      assert.equal(goodRenewVerifyRes8.status, 200);
      assert.equal(goodRenewVerifyBody8.alreadyProcessed, false);
      assert.equal(goodRenewVerifyBody8.subscriptionState?.effectiveStatus, 'active');
      assert.equal(goodRenewVerifyBody8.subscriptionState?.isExpired, false);
      const renewedExpMs = new Date(goodRenewVerifyBody8.subscription?.expiresAt).getTime();
      const expectedMinMs = beforeRenewMs + 29 * 86400000;
      const expectedMaxMs = Date.now() + 31 * 86400000;
      assert.ok(renewedExpMs >= expectedMinMs && renewedExpMs <= expectedMaxMs, 'Expected ~30d expiry from now');

      // Duplicate verify does not double-extend expiry
      const dupRenewVerify8 = await fetch(`${API_BASE}/api/tenants/admin/subscription/verify-payment`, {
        method: 'POST',
        headers: renewHeaders8,
        body: JSON.stringify({
          orderId: renewOrderBody8.order.orderId,
          paymentId: `pay_renew_ok_${t2Nonce}`,
          sandboxConfirmToken: renewOrderBody8.order.sandboxConfirmToken
        })
      }).then((r) => r.json());
      assert.equal(dupRenewVerify8.alreadyProcessed, true);
      assert.equal(new Date(dupRenewVerify8.subscription?.expiresAt).getTime(), renewedExpMs);

      // Restored access works for config, members, admin, and Socket.io
      assert.equal((await fetch(`${API_BASE}/api/tenants/config/${tempSub}`)).status, 200);
      assert.equal((await fetch(`${API_BASE}/api/auth/me`, { headers: m1Auth })).status, 200);
      assert.equal((await fetch(`${API_BASE}/api/users/search`, { headers: tenantHeaders })).status, 200);
      assert.equal((await fetch(`${API_BASE}/api/tenants/admin/stats`, { headers: adminAuth })).status, 200);
      const restoredSocket8 = await checkSocketHandshake({ token: m1.token });
      assert.ok(restoredSocket8.includes('40{'), `Expected socket restoration, got: ${restoredSocket8}`);

      // =========================================================================
      // Section 13: Task 9 — Member Quota Enforcement & Concurrent Registration
      // =========================================================================
      const quotaSub = `quota${Date.now()}`;
      const quotaHeaders = { 'Content-Type': 'application/json', 'x-tenant-subdomain': quotaSub };
      const quotaOnboardRes = await fetch(`${API_BASE}/api/tenants/onboard`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyName: 'Quota Enforcement Agency',
          subdomain: quotaSub,
          adminEmail: `admin@${quotaSub}.com`,
          adminPassword: 'password123',
          maxMembers: 999999
        })
      });
      const quotaOnboard = await quotaOnboardRes.json();
      assert.equal(quotaOnboardRes.status, 201);
      // Onboarding ignores any client-supplied maxMembers
      assert.equal(quotaOnboard.tenant?.saasSubscription?.maxMembers, 500);
      const quotaTenantId = String(quotaOnboard.tenant.id);
      const quotaAdminAuth = { ...quotaHeaders, Authorization: `Bearer ${quotaOnboard.adminToken}` };

      // Set low quota limit of 3 via Super Admin
      await fetch(`${API_BASE}/api/super-admin/tenants/${quotaTenantId}`, {
        method: 'PUT',
        headers: superAuthHeaders,
        body: JSON.stringify({ maxMembers: 3 })
      }).then((r) => assert.equal(r.status, 200));

      const qInitStats = await fetch(`${API_BASE}/api/tenants/admin/stats`, { headers: quotaAdminAuth }).then((r) =>
        r.json()
      );
      assert.equal(qInitStats.stats.totalMembers, 0);
      assert.equal(qInitStats.stats.maxMembers, 3);
      assert.equal(qInitStats.stats.remainingMembers, 3);
      assert.equal(qInitStats.stats.isQuotaReached, false);

      // Tenant admin cannot tamper with quota or tenant limits via branding/plans APIs
      await fetch(`${API_BASE}/api/tenants/branding`, {
        method: 'PUT',
        headers: quotaAdminAuth,
        body: JSON.stringify({ saasSubscription: { maxMembers: 99999 }, branding: { tagline: 'Tamper Check' } })
      }).then((r) => assert.equal(r.status, 200));
      const afterBrandingTamper = await fetch(`${API_BASE}/api/tenants/admin/stats`, {
        headers: quotaAdminAuth
      }).then((r) => r.json());
      assert.equal(afterBrandingTamper.stats.maxMembers, 3);

      // Cross-tenant admin cannot inspect or spoof another tenant's stats/quota
      assert.equal(
        (
          await fetch(`${API_BASE}/api/tenants/admin/stats`, {
            headers: { ...quotaHeaders, Authorization: adminAuth.Authorization }
          })
        ).status,
        403
      );

      // 1) Registration below quota succeeds, and ignores client-injected tenantId/role/maxMembers
      const qReg1 = await fetch(`${API_BASE}/api/auth/register`, {
        method: 'POST',
        headers: quotaHeaders,
        body: JSON.stringify({
          email: `q1@${quotaSub}.com`,
          phone: '9600000001',
          password: 'password123',
          firstName: 'Ananya',
          lastName: 'Roy',
          gender: 'female',
          dob: '1997-02-10',
          religion: 'Hindu',
          role: 'tenant_admin',
          tenantId: tempTenantId,
          maxMembers: 999999
        })
      });
      const qReg1Body = await qReg1.json();
      assert.equal(qReg1.status, 201);
      assert.equal(qReg1Body.user?.role, 'member');

      // Failed validation registration (invalid dob) rejects with 400 and releases reserved slot cleanly
      const qBadFail = await fetch(`${API_BASE}/api/auth/register`, {
        method: 'POST',
        headers: quotaHeaders,
        body: JSON.stringify({
          email: `qbad@${quotaSub}.com`,
          phone: '9600000099',
          password: 'password123',
          firstName: 'Invalid',
          lastName: 'Dob',
          gender: 'male',
          dob: 'not-a-valid-date',
          religion: 'Hindu'
        })
      });
      assert.equal(qBadFail.status, 400);

      // Duplicate registration rejects cleanly & does not consume extra quota slots
      const qDupFail = await fetch(`${API_BASE}/api/auth/register`, {
        method: 'POST',
        headers: quotaHeaders,
        body: JSON.stringify({
          email: `q1@${quotaSub}.com`,
          phone: '9600000001',
          password: 'password123',
          firstName: 'Ananya',
          lastName: 'Dup',
          gender: 'female',
          dob: '1997-02-10',
          religion: 'Hindu'
        })
      });
      assert.equal(qDupFail.status, 400);

      // 2) Concurrent HTTP registrations cannot exceed remaining capacity (1 committed, 2 free out of 3)
      const httpBurstPayloads = [
        { email: `qc1@${quotaSub}.com`, phone: '9600000011' },
        { email: `qc2@${quotaSub}.com`, phone: '9600000012' },
        { email: `qc3@${quotaSub}.com`, phone: '9600000013' },
        { email: `qc4@${quotaSub}.com`, phone: '9600000014' },
        { email: `qc4@${quotaSub}.com`, phone: '9600000014' } // Concurrent duplicate
      ];
      const httpBurstResponses = await Promise.all(
        httpBurstPayloads.map((p, idx) =>
          fetch(`${API_BASE}/api/auth/register`, {
            method: 'POST',
            headers: quotaHeaders,
            body: JSON.stringify({
              ...p,
              password: 'password123',
              firstName: 'Burst',
              lastName: `User${idx}`,
              gender: idx % 2 === 0 ? 'female' : 'male',
              dob: '1996-06-15',
              religion: 'Hindu'
            })
          })
        )
      );
      const burstCreatedCount = httpBurstResponses.filter((r) => r.status === 201).length;
      assert.equal(burstCreatedCount, 2, `Expected exactly 2 remaining quota seats created, got ${burstCreatedCount}`);

      // Registration at quota (3 / 3) rejects cleanly with MEMBER_QUOTA_EXCEEDED
      const qConfigAtFull = await fetch(`${API_BASE}/api/tenants/config/${quotaSub}`).then((r) => r.json());
      assert.equal(qConfigAtFull.tenant?.quotaReached, true);
      assert.equal(qConfigAtFull.tenant?.totalMembers, undefined);

      const qAtLimitFail = await fetch(`${API_BASE}/api/auth/register`, {
        method: 'POST',
        headers: quotaHeaders,
        body: JSON.stringify({
          email: `qfull@${quotaSub}.com`,
          phone: '9600000020',
          password: 'password123',
          firstName: 'Over',
          lastName: 'Limit',
          gender: 'male',
          dob: '1994-01-01',
          religion: 'Hindu'
        })
      });
      const qAtLimitBody = await qAtLimitFail.json();
      assert.equal(qAtLimitFail.status, 403);
      assert.equal(qAtLimitBody.code, 'MEMBER_QUOTA_EXCEEDED');

      // 3) Plan downgrade preserves all 3 existing members and blocks additional registrations while over quota
      const qDowngradeRes = await fetch(`${API_BASE}/api/super-admin/tenants/${quotaTenantId}`, {
        method: 'PUT',
        headers: superAuthHeaders,
        body: JSON.stringify({ maxMembers: 1 })
      });
      const qDowngradeBody = await qDowngradeRes.json();
      assert.equal(qDowngradeRes.status, 200);
      assert.equal(qDowngradeBody.tenant.memberUsage.currentMembers, 3);
      assert.equal(qDowngradeBody.tenant.memberUsage.maxMembers, 1);
      assert.equal(qDowngradeBody.tenant.memberUsage.isOverQuota, true);

      const qMembersAfterDowngrade = await fetch(`${API_BASE}/api/tenants/admin/members`, {
        headers: quotaAdminAuth
      }).then((r) => r.json());
      assert.equal(qMembersAfterDowngrade.total, 3);

      const qOverQuotaBlocked = await fetch(`${API_BASE}/api/auth/register`, {
        method: 'POST',
        headers: quotaHeaders,
        body: JSON.stringify({
          email: `qover@${quotaSub}.com`,
          phone: '9600000021',
          password: 'password123',
          firstName: 'Still',
          lastName: 'Blocked',
          gender: 'female',
          dob: '1997-01-01',
          religion: 'Hindu'
        })
      });
      assert.equal(qOverQuotaBlocked.status, 403);
      assert.equal((await qOverQuotaBlocked.json()).code, 'MEMBER_QUOTA_EXCEEDED');

      // 4) Plan upgrade via Super Admin increases capacity & restores member registration immediately
      const qUpgradeRes = await fetch(`${API_BASE}/api/super-admin/tenants/${quotaTenantId}`, {
        method: 'PUT',
        headers: superAuthHeaders,
        body: JSON.stringify({ plan: 'growth', status: 'active' })
      });
      const qUpgradeBody = await qUpgradeRes.json();
      assert.equal(qUpgradeRes.status, 200);
      assert.equal(qUpgradeBody.tenant.saasSubscription.maxMembers, 3000);
      assert.equal(qUpgradeBody.tenant.memberUsage.isOverQuota, false);

      const qAfterUpgradeReg = await fetch(`${API_BASE}/api/auth/register`, {
        method: 'POST',
        headers: quotaHeaders,
        body: JSON.stringify({
          email: `qupgraded@${quotaSub}.com`,
          phone: '9600000022',
          password: 'password123',
          firstName: 'Upgraded',
          lastName: 'Member',
          gender: 'male',
          dob: '1994-03-03',
          religion: 'Hindu'
        })
      });
      assert.equal(qAfterUpgradeReg.status, 201);

      // =========================================================================
      // Section 14: Task 10 — Search, Input Validation & Query Safety Hardening
      // =========================================================================
      // Update m2 city with regex metacharacters so literal vs regex injection behavior is proven
      const m2ProfileUpd10 = await fetch(`${API_BASE}/api/users/profile`, {
        method: 'PUT',
        headers: m2Auth,
        body: JSON.stringify({
          location: { city: 'Pune (West) [Main]' },
          role: 'tenant_admin',
          status: 'suspended',
          membership: { contactsRemaining: 999 }
        })
      });
      const m2ProfileUpdBody10 = await m2ProfileUpd10.json();
      assert.equal(m2ProfileUpd10.status, 200);
      assert.equal(m2ProfileUpdBody10.user.role, 'member');
      assert.equal(m2ProfileUpdBody10.user.status, 'active');

      // 1) Regex injection & malformed regex patterns never throw 500 and match strictly literally
      const malformedCityRes = await fetch(
        `${API_BASE}/api/users/search?caste=${encodeURIComponent('[invalid(')}&religion=${encodeURIComponent('^*+$')}`,
        { headers: tenantHeaders }
      );
      assert.equal(malformedCityRes.status, 200);
      assert.deepEqual((await malformedCityRes.json()).profiles, []);

      const wildcardAttackRes = await fetch(
        `${API_BASE}/api/users/search?city=${encodeURIComponent('.*')}`,
        { headers: tenantHeaders }
      );
      assert.equal(wildcardAttackRes.status, 200);
      assert.equal((await wildcardAttackRes.json()).profiles.length, 0);

      const literalMatchRes = await fetch(
        `${API_BASE}/api/users/search?gender=male&city=${encodeURIComponent('Pune (West) [Main]')}`,
        { headers: m1Auth }
      );
      const literalMatchBody = await literalMatchRes.json();
      assert.equal(literalMatchRes.status, 200);
      assert.ok(literalMatchBody.profiles.some((p) => String(p._id) === String(m2.user._id)));

      // Admin member search also handles malformed regex input safely
      const adminBadRegexSearch = await fetch(
        `${API_BASE}/api/tenants/admin/members?search=${encodeURIComponent('[broken\\regex(')}`,
        { headers: adminAuth }
      );
      assert.equal(adminBadRegexSearch.status, 200);

      // 2) Pagination bounds, large limits, negative values, invalid sorts/filters, object injection -> 400
      const invalidSearchQueries = [
        'limit=10000',
        'limit=-5',
        'limit=0',
        'page=-1',
        'page=abc',
        'sortBy=hacked_sort',
        'gender=alien',
        'diet=invalid_diet',
        'minAge=45&maxAge=22',
        'minAge=10',
        'diet[$ne]=veg'
      ];
      for (const qs of invalidSearchQueries) {
        const invalidSearchRes = await fetch(`${API_BASE}/api/users/search?${qs}`, { headers: tenantHeaders });
        assert.equal(invalidSearchRes.status, 400, `Expected 400 for query ?${qs}, got ${invalidSearchRes.status}`);
      }

      // Bounded valid best_match search works and honors limit + tenant isolation
      const bestMatchRes10 = await fetch(`${API_BASE}/api/users/search?sortBy=best_match&page=1&limit=2`, {
        headers: m1Auth
      });
      const bestMatchBody10 = await bestMatchRes10.json();
      assert.equal(bestMatchRes10.status, 200);
      assert.equal(bestMatchBody10.limit, 2);
      assert.ok(bestMatchBody10.profiles.length <= 2);

      // Cross-tenant isolation check in search & profile lookup
      const quotaSearch10 = await fetch(`${API_BASE}/api/users/search`, { headers: quotaHeaders }).then((r) => r.json());
      assert.equal(quotaSearch10.profiles.some((p) => String(p._id) === String(m2.user._id)), false);
      assert.equal((await fetch(`${API_BASE}/api/users/${m2.user._id}`, { headers: quotaHeaders })).status, 404);

      // 3) Invalid ObjectIds, invalid enums, malformed JSON -> 400 (never 500 or stack trace)
      assert.equal((await fetch(`${API_BASE}/api/users/invalid-object-id`, { headers: tenantHeaders })).status, 400);
      assert.equal(
        (await fetch(`${API_BASE}/api/users/invalid-id/shortlist`, { method: 'POST', headers: m1Auth })).status,
        400
      );
      assert.equal(
        (await fetch(`${API_BASE}/api/users/invalid-id/block`, { method: 'POST', headers: m1Auth })).status,
        400
      );
      assert.equal(
        (
          await fetch(`${API_BASE}/api/users/invalid-id/report`, {
            method: 'POST',
            headers: m1Auth,
            body: JSON.stringify({ reason: 'scam' })
          })
        ).status,
        400
      );
      assert.equal(
        (await fetch(`${API_BASE}/api/users/invalid-id/unlock-contact`, { method: 'POST', headers: m1Auth })).status,
        400
      );
      assert.equal(
        (
          await fetch(`${API_BASE}/api/interests`, {
            method: 'POST',
            headers: m1Auth,
            body: JSON.stringify({ receiverId: 'invalid-id' })
          })
        ).status,
        400
      );
      assert.equal(
        (
          await fetch(`${API_BASE}/api/interests/invalid-id/respond`, {
            method: 'PUT',
            headers: m1Auth,
            body: JSON.stringify({ status: 'accepted' })
          })
        ).status,
        400
      );
      assert.equal(
        (await fetch(`${API_BASE}/api/interests/invalid-id/cancel`, { method: 'PUT', headers: m1Auth })).status,
        400
      );
      assert.equal((await fetch(`${API_BASE}/api/interests?type=bad_tab`, { headers: m1Auth })).status, 400);
      assert.equal((await fetch(`${API_BASE}/api/messages/invalid-id`, { headers: m1Auth })).status, 400);
      assert.equal(
        (
          await fetch(`${API_BASE}/api/messages/invalid-id`, {
            method: 'POST',
            headers: m1Auth,
            body: JSON.stringify({ content: 'hello' })
          })
        ).status,
        400
      );
      assert.equal(
        (
          await fetch(`${API_BASE}/api/notifications/read`, {
            method: 'PUT',
            headers: m1Auth,
            body: JSON.stringify({ notificationId: 'invalid-id' })
          })
        ).status,
        400
      );
      assert.equal(
        (
          await fetch(`${API_BASE}/api/tenants/admin/members/invalid-id/status`, {
            method: 'PUT',
            headers: adminAuth,
            body: JSON.stringify({ status: 'active' })
          })
        ).status,
        400
      );
      assert.equal(
        (
          await fetch(`${API_BASE}/api/tenants/admin/reports/invalid-id`, {
            method: 'PUT',
            headers: adminAuth,
            body: JSON.stringify({ status: 'resolved' })
          })
        ).status,
        400
      );

      // Invalid profile updates, invalid report enum, invalid messageType, malformed JSON
      assert.equal(
        (
          await fetch(`${API_BASE}/api/users/profile`, {
            method: 'PUT',
            headers: m1Auth,
            body: JSON.stringify({ personal: { dob: 'not-a-date' } })
          })
        ).status,
        400
      );
      assert.equal(
        (
          await fetch(`${API_BASE}/api/users/profile`, {
            method: 'PUT',
            headers: m1Auth,
            body: JSON.stringify({ preferences: { minAge: 42, maxAge: 21 } })
          })
        ).status,
        400
      );
      assert.equal(
        (
          await fetch(`${API_BASE}/api/users/${m2.user._id}/report`, {
            method: 'POST',
            headers: m1Auth,
            body: JSON.stringify({ reason: 'not_in_enum' })
          })
        ).status,
        400
      );
      assert.equal(
        (
          await fetch(`${API_BASE}/api/messages/${m2.user._id}`, {
            method: 'POST',
            headers: m1Auth,
            body: JSON.stringify({ content: 'hi', messageType: 'invalid_type' })
          })
        ).status,
        400
      );

      const malformedJsonRes = await fetch(`${API_BASE}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-tenant-subdomain': tempSub },
        body: '{"broken_json": '
      });
      const malformedJsonBody = await malformedJsonRes.json();
      assert.equal(malformedJsonRes.status, 400);
      assert.equal(malformedJsonBody.code, 'MALFORMED_JSON');
      assert.equal(malformedJsonBody.stack, undefined);

      // =========================================================================
      // Section 15: Task 11 — Background Job Monitoring Endpoint Access & Status
      // =========================================================================
      assert.equal((await fetch(`${API_BASE}/api/super-admin/jobs`)).status, 401);
      assert.equal(
        (await fetch(`${API_BASE}/api/super-admin/jobs`, { headers: { Authorization: adminAuth.Authorization } })).status,
        403
      );
      const jobsStatusRes = await fetch(`${API_BASE}/api/super-admin/jobs`, { headers: superAuthHeaders });
      const jobsStatusBody = await jobsStatusRes.json();
      assert.equal(jobsStatusRes.status, 200);
      assert.equal(jobsStatusBody.success, true);
      assert.equal(typeof jobsStatusBody.config?.enabled, 'boolean');
      assert.ok(Array.isArray(jobsStatusBody.jobs));

      // =========================================================================
      // Section 16: Task 12 — Live Upload Validation, Replacement & Deletion Lifecycle
      // =========================================================================
      const m1Bearer = { Authorization: m1Auth.Authorization, 'x-tenant-subdomain': tempSub };
      const spoofPhotoForm = new FormData();
      spoofPhotoForm.append('photo', new Blob([Buffer.from('<html>xss</html>')], { type: 'image/png' }), 'xss.png');
      assert.equal(
        (await fetch(`${API_BASE}/api/users/upload-photo`, { method: 'POST', headers: m1Bearer, body: spoofPhotoForm })).status,
        400
      );

      const livePhoto2Form = new FormData();
      livePhoto2Form.append('photo', new Blob([tinyPng], { type: 'image/png' }), 'second.png');
      const livePhoto2Res = await fetch(`${API_BASE}/api/users/upload-photo`, {
        method: 'POST',
        headers: m1Bearer,
        body: livePhoto2Form
      });
      const livePhoto2Body = await livePhoto2Res.json();
      assert.equal(livePhoto2Res.status, 200);
      assert.ok(livePhoto2Body.photoUrl.startsWith('/uploads/tenants/'));

      const delLivePhotoRes = await fetch(`${API_BASE}/api/users/photos`, {
        method: 'DELETE',
        headers: m1Auth,
        body: JSON.stringify({ url: livePhoto2Body.photoUrl })
      });
      assert.equal(delLivePhotoRes.status, 200);
      assert.equal((await fetch(`${API_BASE}${livePhoto2Body.photoUrl}`, { headers: m1Bearer })).status, 404);

      // =========================================================================
      // Section 17: Task 14 — Live Subdomain Onboarding Hardening & CORS Check
      // =========================================================================
      const evilCorsLiveRes = await fetch(`${API_BASE}/health`, {
        headers: { Origin: 'https://evil-cross-site.example' }
      });
      assert.equal(evilCorsLiveRes.status, 403);
      assert.equal(evilCorsLiveRes.headers.get('access-control-allow-origin'), null);

      const devCorsLiveRes = await fetch(`${API_BASE}/health`, {
        headers: { Origin: 'http://localhost:3000' }
      });
      assert.equal(devCorsLiveRes.status, 200);
      assert.equal(devCorsLiveRes.headers.get('access-control-allow-origin'), 'http://localhost:3000');
      assert.equal(devCorsLiveRes.headers.get('access-control-allow-credentials'), 'true');

      for (const badOnboardSub of ['admin', 'SUPER-ADMIN', 'roy$al', '-leadhyphen']) {
        const rejRes = await fetch(`${API_BASE}/api/tenants/onboard`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            companyName: 'Bad Sub Agency',
            subdomain: badOnboardSub,
            adminEmail: `bad-${Date.now()}@example.com`,
            adminPassword: 'Password123!'
          })
        });
        assert.equal(rejRes.status, 400, `Expected 400 for subdomain "${badOnboardSub}"`);
      }

      const tamperRes = await fetch(`${API_BASE}/api/tenants/onboard`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyName: 'Tamper Field Agency',
          subdomain: `validtamper${Date.now()}`,
          adminEmail: `tamper-${Date.now()}@example.com`,
          adminPassword: 'Password123!',
          saasSubscription: { plan: 'enterprise', status: 'active' }
        })
      });
      assert.equal(tamperRes.status, 400);

      const validMixedSub = `ValidWed${Date.now()}`;
      const validOnboardRes = await fetch(`${API_BASE}/api/tenants/onboard`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyName: 'Valid MixedCase Agency',
          subdomain: `  ${validMixedSub}  `,
          adminEmail: `valid-${validMixedSub.toLowerCase()}@example.com`,
          adminPassword: 'Password123!'
        })
      });
      const validOnboardBody = await validOnboardRes.json();
      assert.equal(validOnboardRes.status, 201, JSON.stringify(validOnboardBody));
      assert.equal(validOnboardBody.tenant?.subdomain, validMixedSub.toLowerCase());
      assert.equal(validOnboardBody.tenant?.saasSubscription?.plan, 'trial');

      // Ensure newly onboarded agency admin cannot read tempSub tenant data
      const crossIsolated = await fetch(`${API_BASE}/api/tenants/admin/members`, {
        headers: {
          Authorization: `Bearer ${validOnboardBody.adminToken}`,
          'x-tenant-subdomain': tempSub
        }
      });
      assert.equal(crossIsolated.status, 403);

      // =========================================================================
      // Section 18: Task 15 — Live Super Admin Payment Ledger, Archive & Audit Smoke
      // =========================================================================
      const livePaymentsRes = await fetch(`${API_BASE}/api/super-admin/payments?tenantId=${tempTenantId}`, {
        headers: superAuthHeaders
      });
      const livePaymentsBody = await livePaymentsRes.json();
      assert.equal(livePaymentsRes.status, 200);
      assert.equal(livePaymentsBody.success, true);
      assert.ok(livePaymentsBody.payments.every((p) => p.billingScope === 'b2b_saas'));

      const liveAuditRes = await fetch(`${API_BASE}/api/super-admin/audit-logs?tenantId=${tempTenantId}`, {
        headers: superAuthHeaders
      });
      assert.equal(liveAuditRes.status, 200);
      const liveAuditBody = await liveAuditRes.json();
      assert.ok(Array.isArray(liveAuditBody.logs) && liveAuditBody.logs.length >= 1);

      // =========================================================================
      // Section 19: Task 16 — Live Health/Readiness Probes & Payment Webhook Hardening
      // =========================================================================
      const [liveProbeRes, readyProbeRes, rootHealthRes] = await Promise.all([
        fetch(`${API_BASE}/health/live`),
        fetch(`${API_BASE}/health/ready`),
        fetch(`${API_BASE}/health`)
      ]);
      assert.equal(liveProbeRes.status, 200);
      assert.equal(readyProbeRes.status, 200);
      assert.equal(rootHealthRes.status, 200);
      assert.equal((await liveProbeRes.json()).check, 'liveness');
      assert.equal((await readyProbeRes.json()).checks?.database, 'connected');
      assert.equal((await rootHealthRes.json()).status, 'online');

      const webhookSecretForTest = getSandboxSecret();
      const signRzpWebhook = (payloadStr) =>
        crypto.createHmac('sha256', webhookSecretForTest).update(payloadStr).digest('hex');
      const signStripeWebhook = (payloadStr) => {
        const tsNow = Math.floor(Date.now() / 1000);
        const sigHex = crypto.createHmac('sha256', webhookSecretForTest).update(`${tsNow}.${payloadStr}`).digest('hex');
        return `t=${tsNow},v1=${sigHex}`;
      };

      // A) Failed webhook records status='failed' without adding credits
      const meBeforeWebhook = await fetch(`${API_BASE}/api/auth/me`, { headers: m1Auth }).then((r) => r.json());
      const startCredits = Number(meBeforeWebhook.user?.membership?.contactsRemaining || 0);

      const failOrderRes = await fetch(`${API_BASE}/api/users/membership/create-order`, {
        method: 'POST',
        headers: m1Auth,
        body: JSON.stringify({ planType: 'silver', provider: 'razorpay' })
      });
      assert.equal(failOrderRes.status, 201);
      const failOrderBody = await failOrderRes.json();

      const rzpFailPayload = JSON.stringify({
        event: 'payment.failed',
        payload: { payment: { entity: { id: `pay_fail_${Date.now()}`, order_id: failOrderBody.order.orderId } } }
      });
      const failHookRes = await fetch(`${API_BASE}/api/webhooks/payments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': signRzpWebhook(rzpFailPayload) },
        body: rzpFailPayload
      });
      assert.equal(failHookRes.status, 200);
      const failHookBody = await failHookRes.json();
      assert.equal(failHookBody.eventCategory, 'failed');
      assert.equal(failHookBody.status, 'failed');

      const meAfterFail = await fetch(`${API_BASE}/api/auth/me`, { headers: m1Auth }).then((r) => r.json());
      assert.equal(meAfterFail.user?.membership?.contactsRemaining, startCredits);

      // B) Amount-tampered paid webhook is rejected with 400 cleanly
      const tamperOrdRes = await fetch(`${API_BASE}/api/users/membership/create-order`, {
        method: 'POST',
        headers: m1Auth,
        body: JSON.stringify({ planType: 'silver', provider: 'razorpay' })
      }).then((r) => r.json());
      const tamperedPaidPayload = JSON.stringify({
        event: 'payment.captured',
        payload: {
          payment: {
            entity: {
              id: `pay_tamper_${Date.now()}`,
              order_id: tamperOrdRes.order.orderId,
              amount: 100,
              currency: tamperOrdRes.order.currency
            }
          }
        }
      });
      const tamperHookRes = await fetch(`${API_BASE}/api/webhooks/payments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': signRzpWebhook(tamperedPaidPayload) },
        body: tamperedPaidPayload
      });
      assert.equal(tamperHookRes.status, 400);

      // C) Paid -> late failed ignored -> refund webhook transitions to 'refunded' -> replay/verify blocked
      const refundOrdRes = await fetch(`${API_BASE}/api/users/membership/create-order`, {
        method: 'POST',
        headers: m1Auth,
        body: JSON.stringify({ planType: 'silver', provider: 'stripe' })
      }).then((r) => r.json());
      const stripeIntentId = `pi_refund_live_${Date.now()}`;
      const stripePaidPayload = JSON.stringify({
        type: 'checkout.session.completed',
        data: {
          object: {
            id: refundOrdRes.order.orderId,
            payment_intent: stripeIntentId,
            amount_total: Math.round(Number(refundOrdRes.order.amount) * 100),
            currency: refundOrdRes.order.currency
          }
        }
      });
      const stripePaidRes = await fetch(`${API_BASE}/api/webhooks/payments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'stripe-signature': signStripeWebhook(stripePaidPayload) },
        body: stripePaidPayload
      }).then((r) => r.json());
      assert.equal(stripePaidRes.alreadyProcessed, false);

      // Out-of-order failed webhook never downgrades an already-paid record
      const lateFailPayload = JSON.stringify({
        type: 'payment_intent.payment_failed',
        data: { object: { id: stripeIntentId, payment_intent: stripeIntentId } }
      });
      const lateFailBody = await fetch(`${API_BASE}/api/webhooks/payments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'stripe-signature': signStripeWebhook(lateFailPayload) },
        body: lateFailPayload
      }).then((r) => r.json());
      assert.equal(lateFailBody.updated, false);
      assert.equal(lateFailBody.status, 'paid');

      // Charge refunded webhook transitions paid -> refunded cleanly
      const stripeRefundPayload = JSON.stringify({
        type: 'charge.refunded',
        data: { object: { id: `ch_${Date.now()}`, payment_intent: stripeIntentId } }
      });
      const refundHookRes = await fetch(`${API_BASE}/api/webhooks/payments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'stripe-signature': signStripeWebhook(stripeRefundPayload) },
        body: stripeRefundPayload
      });
      const refundHookBody = await refundHookRes.json();
      assert.equal(refundHookRes.status, 200);
      assert.equal(refundHookBody.eventCategory, 'refunded');
      assert.equal(refundHookBody.status, 'refunded');

      // Replay verify & webhook on refunded order cannot re-fulfill
      const verifyRefundedRes = await fetch(`${API_BASE}/api/users/membership/verify-payment`, {
        method: 'POST',
        headers: m1Auth,
        body: JSON.stringify({
          orderId: refundOrdRes.order.orderId,
          sandboxConfirmToken: refundOrdRes.order.sandboxConfirmToken
        })
      });
      assert.equal(verifyRefundedRes.status, 409);

      const replayAfterRefund = await fetch(`${API_BASE}/api/webhooks/payments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'stripe-signature': signStripeWebhook(stripePaidPayload) },
        body: stripePaidPayload
      }).then((r) => r.json());
      assert.equal(replayAfterRefund.ignored, true);
      assert.equal(replayAfterRefund.code, 'PAYMENT_REFUNDED');
    }
  } finally {
    await mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/matrimony_saas');
    const db = mongoose.connection.db;
    const tempTenants = await db
      .collection('tenants')
      .find({ $or: [{ subdomain: { $in: [tempSub, otherSub] } }, { subdomain: { $regex: /^(quota|validwed)/ } }] })
      .toArray();
    const tempIds = tempTenants.map((x) => x._id);
    if (tempIds.length > 0) {
      await db.collection('superadminauditlogs').deleteMany({ tenantId: { $in: tempIds } });
      await db.collection('usageledgers').deleteMany({ tenantId: { $in: tempIds } });
      await db.collection('payments').deleteMany({ tenantId: { $in: tempIds } });
      await db.collection('interests').deleteMany({ tenantId: { $in: tempIds } });
      await db.collection('messages').deleteMany({ tenantId: { $in: tempIds } });
      await db.collection('notifications').deleteMany({ tenantId: { $in: tempIds } });
      await db.collection('users').deleteMany({ tenantId: { $in: tempIds } });
      await db.collection('tenants').deleteMany({ _id: { $in: tempIds } });
      const fsCleanup = require('fs');
      const pathCleanup = require('path');
      for (const tid of tempIds) {
        fsCleanup.rmSync(pathCleanup.join(__dirname, '..', 'uploads', 'tenants', String(tid)), {
          recursive: true,
          force: true
        });
      }
    }
    await mongoose.disconnect();
  }
});
