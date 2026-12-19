const jwt = require('jsonwebtoken');
const User = require('../models/User');
const Tenant = require('../models/Tenant');
const { assertTenantAvailable } = require('./tenantResolver');
const { getJwtSecret } = require('../config/securityConfig');

const isUserActive = (user) => Boolean(user && user.status === 'active');

/**
 * Protect routes: Validates JWT, rejects Super Admin impersonation on tenant endpoints,
 * enforces current database active user status, ensures active tenant, and checks tenant ownership.
 */
const createProtect = ({ allowExpired = false, allowGrace = true } = {}) => async (req, res, next) => {
  try {
    let token;

    if (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
      token = req.headers.authorization.split(' ')[1];
    }

    if (!token) {
      return res.status(401).json({ success: false, message: 'Authentication required. Please login.' });
    }

    // Verify token
    const decoded = jwt.verify(token, getJwtSecret());

    if (decoded.role === 'super_admin' || !decoded.id) {
      return res.status(403).json({
        success: false,
        message: 'Forbidden: Super Admin tokens cannot operate as tenant users.'
      });
    }

    // Retrieve current user from database so status changes take immediate effect
    const user = await User.findById(decoded.id).select('-passwordHash');

    if (!user) {
      return res.status(401).json({ success: false, message: 'User no longer exists.' });
    }

    if (!isUserActive(user)) {
      return res.status(403).json({
        success: false,
        message:
          user.status === 'pending_approval'
            ? 'Your account is pending approval and cannot access this resource yet.'
            : 'Your account is suspended or deactivated. Please contact support.'
      });
    }

    // Ensure token tenantId matches database user tenantId
    if (decoded.tenantId && String(decoded.tenantId) !== String(user.tenantId)) {
      return res.status(403).json({
        success: false,
        message: 'Cross-tenant access violation. Token tenant mismatch.'
      });
    }

    // Strict multi-tenant security verification against resolved tenant
    if (req.tenantId && String(user.tenantId) !== String(req.tenantId)) {
      return res.status(403).json({
        success: false,
        message: 'Cross-tenant access violation. You do not belong to this matrimony portal.'
      });
    }

    // Verify the user's tenant itself is active (guards routes even if invoked without tenantResolver)
    const activeTenant = req.tenant || (await Tenant.findById(user.tenantId));
    const tenantCheck = assertTenantAvailable(activeTenant, { allowExpired, allowGrace });
    if (!tenantCheck.ok) {
      return res.status(tenantCheck.status).json({
        success: false,
        code: tenantCheck.code,
        message: tenantCheck.message
      });
    }

    if (!req.tenant) {
      req.tenant = activeTenant;
      req.tenantId = activeTenant._id;
    }
    if (!req.subscriptionState) {
      req.subscriptionState = tenantCheck.subscriptionState;
    }

    req.user = user;
    next();
  } catch (error) {
    return res.status(401).json({ success: false, message: 'Invalid or expired token.' });
  }
};

const protect = createProtect();
const protectBillingRenewal = createProtect({ allowExpired: true, allowGrace: true });

/**
 * Role-Based Access Control
 */
const authorize = (...roles) => {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        message: `Forbidden: Access requires one of [${roles.join(', ')}] role.`
      });
    }
    next();
  };
};

/**
 * Prevent non-active accounts (suspended, deactivated, pending_approval) from logging in or resetting passwords.
 */
const ensureActiveUserForAuth = ({ antiEnumerationForgot = false } = {}) => {
  return async (req, res, next) => {
    try {
      const rawIdentifier = String(req.body?.loginIdentifier || req.body?.email || '').trim();
      if (!rawIdentifier || !req.tenantId) {
        return next();
      }

      const user = await User.findOne({
        tenantId: req.tenantId,
        $or: [{ email: rawIdentifier.toLowerCase() }, { phone: rawIdentifier }]
      }).select('status');

      if (user && !isUserActive(user)) {
        if (antiEnumerationForgot) {
          return res.json({
            success: true,
            message: 'If a matching active account exists, a 6-digit password reset code has been sent to your registered email.'
          });
        }
        return res.status(403).json({
          success: false,
          message:
            user.status === 'pending_approval'
              ? 'Your account is pending approval. Please wait for administrator activation.'
              : 'Your account is suspended or deactivated. Please contact support.'
        });
      }

      return next();
    } catch (error) {
      return res.status(500).json({ success: false, message: error.message });
    }
  };
};

module.exports = { protect, protectBillingRenewal, createProtect, authorize, isUserActive, ensureActiveUserForAuth };
