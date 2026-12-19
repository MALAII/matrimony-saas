const express = require('express');
const rateLimit = require('express-rate-limit');
const router = express.Router();
const {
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
  getBackgroundJobsStatus
} = require('../controllers/superAdminController');

const superAuthLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many login attempts. Please try again later.' }
});

router.post('/login', superAuthLimiter, loginSuperAdmin);
router.get('/overview', protectSuperAdmin, getPlatformOverview);
router.get('/payments', protectSuperAdmin, getB2bPaymentLedger);
router.get('/tenants/:id', protectSuperAdmin, getTenantDetailsBySuperAdmin);
router.put('/tenants/:id', protectSuperAdmin, updateTenantBySuperAdmin);
router.delete('/tenants/:id', protectSuperAdmin, archiveTenantBySuperAdmin);
router.post('/tenants/:id/archive', protectSuperAdmin, archiveTenantBySuperAdmin);
router.post('/tenants/:id/reset-admin-password', protectSuperAdmin, initiateTenantAdminPasswordReset);
router.get('/usage-ledger', protectSuperAdmin, getUsageLedger);
router.get('/audit-logs', protectSuperAdmin, getAuditLogs);
router.get('/jobs', protectSuperAdmin, getBackgroundJobsStatus);

module.exports = router;
