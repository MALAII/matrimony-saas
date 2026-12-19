const express = require('express');
const rateLimit = require('express-rate-limit');
const router = express.Router();
const { 
  onboardTenant, 
  getTenantConfig, 
  updateTenantBranding,
  updateTenantPlans,
  getTenantStats,
  getTenantMembers,
  updateMemberStatus,
  getTenantReports,
  resolveTenantReport,
  renewAuthTenantAdmin,
  completeTenantAdminPasswordReset,
  getTenantSubscription,
  createTenantSubscriptionOrder,
  verifyTenantSubscriptionPayment
} = require('../controllers/tenantController');
const { tenantResolver, createTenantResolver } = require('../middlewares/tenantResolver');
const { protect, protectBillingRenewal, authorize } = require('../middlewares/auth');
const {
  rejectNonStringBodyFields,
  onboardIpLimiter,
  onboardTargetLimiter
} = require('../utils/otpSecurity');

const billingTenantResolver = createTenantResolver({ allowExpired: true, allowGrace: true });
const billingAuthLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many authentication attempts. Please try again later.' }
});

// Public route to register/onboard a new company/agency (rate limited by IP and agency identifier)
router.post(
  '/onboard',
  onboardIpLimiter,
  rejectNonStringBodyFields(['companyName', 'subdomain', 'adminEmail', 'adminPassword']),
  onboardTargetLimiter,
  onboardTenant
);

// Public route to fetch tenant's branding/theme for Next.js frontend by subdomain
router.get('/config/:subdomain', getTenantConfig);

// Protected Tenant Admin routes (scoped to the resolved tenant & tenant_admin role)
router.get('/admin/stats', tenantResolver, protect, authorize('tenant_admin'), getTenantStats);
router.get('/admin/members', tenantResolver, protect, authorize('tenant_admin'), getTenantMembers);
router.put('/admin/members/:id/status', tenantResolver, protect, authorize('tenant_admin'), updateMemberStatus);
router.get('/admin/reports', tenantResolver, protect, authorize('tenant_admin'), getTenantReports);
router.put('/admin/reports/:id', tenantResolver, protect, authorize('tenant_admin'), resolveTenantReport);
// Billing-scoped routes for Tenant Admin SaaS subscription inspection & renewal (accessible even when expired, unless suspended/canceled)
router.post(
  '/admin/subscription/renew-auth',
  billingAuthLimiter,
  billingTenantResolver,
  rejectNonStringBodyFields(['loginIdentifier', 'password']),
  renewAuthTenantAdmin
);
router.post(
  '/admin/complete-password-reset',
  billingAuthLimiter,
  billingTenantResolver,
  rejectNonStringBodyFields(['token', 'newPassword']),
  completeTenantAdminPasswordReset
);
router.get('/admin/subscription', billingTenantResolver, protectBillingRenewal, authorize('tenant_admin'), getTenantSubscription);
router.post('/admin/subscription/create-order', billingTenantResolver, protectBillingRenewal, authorize('tenant_admin'), createTenantSubscriptionOrder);
router.post('/admin/subscription/verify-payment', billingTenantResolver, protectBillingRenewal, authorize('tenant_admin'), verifyTenantSubscriptionPayment);
router.put('/branding', tenantResolver, protect, authorize('tenant_admin'), updateTenantBranding);
router.put('/plans', tenantResolver, protect, authorize('tenant_admin'), updateTenantPlans);

module.exports = router;
