const fs = require('fs');
const path = require('path');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const Tenant = require('../models/Tenant');
const User = require('../models/User');
const Interest = require('../models/Interest');
const {
  UPLOAD_ROOT,
  StorageError,
  fetchCloudinaryBuffer,
  redactSensitive
} = require('../utils/storageProvider');
const { assertTenantAvailable } = require('../middlewares/tenantResolver');
const { getJwtSecret } = require('../config/securityConfig');

const ALLOWED_EXTS = {
  photos: new Set(['.jpg', '.jpeg', '.png', '.webp']),
  kyc: new Set(['.jpg', '.jpeg', '.png', '.webp', '.pdf'])
};

const MIME_BY_EXT = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf'
};

/**
 * Strictly parse and canonicalize a requested upload sub-path (/tenants/:tenantId/:folder/:filename).
 * Rejects traversal sequences, encoded dots/slashes, unexpected folders, or invalid filenames.
 */
const parseUploadPath = (rawPath, originalUrl = '') => {
  const urlWithoutQuery = String(originalUrl || '').split('?')[0];
  if (/(%2e|\.\.|%5c|\\|%00|\0)/i.test(urlWithoutQuery) || /(%2e|\.\.|%5c|\\|%00|\0)/i.test(String(rawPath || ''))) {
    return { valid: false, status: 400, message: 'Invalid file path.' };
  }

  let decoded;
  try {
    decoded = decodeURIComponent(String(rawPath || ''));
  } catch {
    return { valid: false, status: 400, message: 'Malformed file path.' };
  }

  if (decoded.includes('..') || decoded.includes('\\') || decoded.includes('\0')) {
    return { valid: false, status: 400, message: 'Invalid file path.' };
  }

  const segments = decoded.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
  if (segments.length !== 4 || segments[0] !== 'tenants') {
    return { valid: false, status: 404, message: 'File not found.' };
  }

  const [, tenantId, folder, filename] = segments;

  if (!/^[a-fA-F0-9]{24}$/.test(tenantId) || !mongoose.Types.ObjectId.isValid(tenantId)) {
    return { valid: false, status: 400, message: 'Invalid tenant identifier in file path.' };
  }

  if (folder !== 'photos' && folder !== 'kyc') {
    return { valid: false, status: 404, message: 'File category not found.' };
  }

  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,180}$/.test(filename) || filename.includes('..')) {
    return { valid: false, status: 400, message: 'Invalid filename.' };
  }

  const ext = path.extname(filename).toLowerCase();
  if (!ALLOWED_EXTS[folder].has(ext) || !MIME_BY_EXT[ext]) {
    return { valid: false, status: 403, message: 'Unsupported file type.' };
  }

  const uploadRoot = path.resolve(UPLOAD_ROOT);
  const expectedDir = path.resolve(uploadRoot, 'tenants', tenantId, folder);
  const targetPath = path.resolve(expectedDir, filename);

  if (!targetPath.startsWith(expectedDir + path.sep)) {
    return { valid: false, status: 400, message: 'Invalid file path.' };
  }

  return {
    valid: true,
    tenantId,
    folder,
    filename,
    ext,
    mimeType: MIME_BY_EXT[ext],
    expectedDir,
    targetPath,
    canonicalUrl: `/uploads/tenants/${tenantId}/${folder}/${filename}`
  };
};

/**
 * Extract and verify optional Bearer token from Authorization header.
 * Returns:
 * - { provided: false, viewer: null } when no Authorization header is supplied
 * - { provided: true, valid: false, status, message } when token is malformed/invalid/inactive
 * - { provided: true, valid: true, viewer } when verified
 */
const authenticateOptionalViewer = async (req) => {
  const authHeader = req.headers.authorization;
  if (!authHeader) {
    return { provided: false, valid: false, viewer: null };
  }
  if (!authHeader.startsWith('Bearer ')) {
    return { provided: true, valid: false, status: 401, message: 'Invalid authentication header.' };
  }

  const token = authHeader.split(' ')[1];
  if (!token) {
    return { provided: true, valid: false, status: 401, message: 'Authentication token required.' };
  }

  try {
    const decoded = jwt.verify(token, getJwtSecret());

    if (decoded.role === 'super_admin') {
      return {
        provided: true,
        valid: true,
        viewer: { kind: 'super_admin', decoded }
      };
    }

    const user = await User.findById(decoded.id).select('-passwordHash');
    if (!user) {
      return { provided: true, valid: false, status: 401, message: 'User no longer exists.' };
    }

    if (user.status !== 'active') {
      return { provided: true, valid: false, status: 403, message: 'Your account is not active.' };
    }

    return {
      provided: true,
      valid: true,
      viewer: { kind: 'user', user }
    };
  } catch {
    return { provided: true, valid: false, status: 401, message: 'Invalid or expired token.' };
  }
};

/**
 * Ensure optional tenant identification headers/query, if present, match the target tenantId.
 */
const verifyRequestedTenantConsistency = (req, targetTenant) => {
  const directTenantId = req.headers['x-tenant-id'];
  if (directTenantId && String(directTenantId).trim() !== String(targetTenant._id)) {
    return false;
  }

  const explicitKey = String(req.headers['x-tenant-subdomain'] || req.query.tenant || '')
    .toLowerCase()
    .trim()
    .replace(/^www\./, '');

  if (explicitKey) {
    const matchesSubdomain = explicitKey === String(targetTenant.subdomain || '').toLowerCase();
    const matchesCustomDomain = Boolean(
      targetTenant.customDomain && explicitKey === String(targetTenant.customDomain).toLowerCase()
    );
    if (!matchesSubdomain && !matchesCustomDomain) {
      return false;
    }
  }

  return true;
};

const sendVerifiedFile = async (res, parsed, cacheControl, storageMeta = null) => {
  res.setHeader('Content-Type', parsed.mimeType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', cacheControl);
  res.setHeader('Content-Disposition', `inline; filename="${parsed.filename}"`);
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');

  if (storageMeta?.storageProvider === 'cloudinary' && storageMeta?.storageKey) {
    const buffer = await fetchCloudinaryBuffer(storageMeta);
    res.setHeader('Content-Length', String(buffer.length));
    if (res.req?.method === 'HEAD') {
      return res.status(200).end();
    }
    return res.status(200).send(buffer);
  }

  let realExpectedDir;
  let realTargetFile;
  try {
    realExpectedDir = await fs.promises.realpath(parsed.expectedDir);
    realTargetFile = await fs.promises.realpath(parsed.targetPath);
  } catch {
    return res.status(404).json({ success: false, message: 'File not found.' });
  }

  if (!realTargetFile.startsWith(realExpectedDir + path.sep)) {
    return res.status(400).json({ success: false, message: 'Invalid file path.' });
  }

  const stat = await fs.promises.stat(realTargetFile).catch(() => null);
  if (!stat || !stat.isFile()) {
    return res.status(404).json({ success: false, message: 'File not found.' });
  }

  return res.sendFile(realTargetFile);
};

/**
 * Serve protected member photos and KYC documents with strict auth, tenant, role, ownership, and privacy checks.
 * GET /uploads/tenants/:tenantId/:folder/:filename
 * GET /api/files/tenants/:tenantId/:folder/:filename
 */
const serveUploadedFile = async (req, res) => {
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return res.status(405).json({ success: false, message: 'Method not allowed.' });
    }

    const parsed = parseUploadPath(req.path, req.originalUrl);
    if (!parsed.valid) {
      return res.status(parsed.status).json({ success: false, message: parsed.message });
    }

    const authResult = await authenticateOptionalViewer(req);
    if (authResult.provided && !authResult.valid) {
      return res.status(authResult.status).json({ success: false, message: authResult.message });
    }
    const viewer = authResult.valid ? authResult.viewer : null;

    // Require authentication upfront for sensitive KYC documents before revealing existence
    if (parsed.folder === 'kyc' && !viewer) {
      return res.status(401).json({ success: false, message: 'Authentication required to access KYC documents.' });
    }

    const targetTenant = await Tenant.findById(parsed.tenantId).select(
      '_id subdomain customDomain isActive saasSubscription'
    );
    if (!targetTenant) {
      return res.status(404).json({ success: false, message: 'Matrimony portal not found.' });
    }

    if (viewer?.kind !== 'super_admin') {
      const tenantCheck = assertTenantAvailable(targetTenant, { allowExpired: false, allowGrace: true });
      if (!tenantCheck.ok) {
        return res.status(tenantCheck.status).json({
          success: false,
          code: tenantCheck.code,
          message: tenantCheck.message
        });
      }
    }

    if (!verifyRequestedTenantConsistency(req, targetTenant)) {
      return res.status(403).json({ success: false, message: 'Cross-tenant access violation.' });
    }

    if (viewer?.kind === 'user' && String(viewer.user.tenantId) !== String(parsed.tenantId)) {
      return res.status(403).json({
        success: false,
        message: 'Cross-tenant access violation. You do not belong to this matrimony portal.'
      });
    }

    if (parsed.folder === 'kyc') {
      // Only super_admin, same-tenant tenant_admin, or the uploading document owner may access KYC files
      if (viewer.kind === 'user' && viewer.user.role !== 'tenant_admin' && viewer.user.role !== 'member') {
        return res.status(403).json({ success: false, message: 'Forbidden: Unauthorized role for KYC document access.' });
      }

      const kycOwner = await User.findOne({
        tenantId: parsed.tenantId,
        'verification.idDocumentUrl': parsed.canonicalUrl
      }).select('_id tenantId status verification.idDocumentUrl verification.idDocumentStorage');

      if (!kycOwner) {
        if (viewer.kind === 'user' && viewer.user.role === 'member') {
          return res.status(403).json({ success: false, message: 'Forbidden: You are not authorized to access KYC documents.' });
        }
        return res.status(404).json({ success: false, message: 'KYC document not found.' });
      }

      const isAdminViewer =
        viewer.kind === 'super_admin' ||
        (viewer.kind === 'user' && viewer.user.role === 'tenant_admin' && String(viewer.user.tenantId) === String(kycOwner.tenantId));

      const isDocumentOwner =
        viewer.kind === 'user' &&
        String(viewer.user._id) === String(kycOwner._id) &&
        String(viewer.user.tenantId) === String(kycOwner.tenantId);

      if (!isAdminViewer && !isDocumentOwner) {
        return res.status(403).json({
          success: false,
          message: 'Forbidden: You are not authorized to view this KYC document.'
        });
      }

      return await sendVerifiedFile(
        res,
        parsed,
        'private, no-store',
        kycOwner.verification?.idDocumentStorage || null
      );
    }

    // Folder === 'photos'
    const photoOwner = await User.findOne({
      tenantId: parsed.tenantId,
      'photos.url': parsed.canonicalUrl
    }).select('_id tenantId status photos privacy blockedProfiles');

    if (!photoOwner) {
      if (!viewer) {
        return res.status(401).json({ success: false, message: 'Authentication required.' });
      }
      return res.status(404).json({ success: false, message: 'Photo not found.' });
    }

    const photoEntry = (photoOwner.photos || []).find((p) => p.url === parsed.canonicalUrl);
    const isSuperAdmin = viewer?.kind === 'super_admin';
    const isTenantAdmin =
      viewer?.kind === 'user' &&
      viewer.user.role === 'tenant_admin' &&
      String(viewer.user.tenantId) === String(photoOwner.tenantId);
    const isSelf =
      viewer?.kind === 'user' &&
      String(viewer.user._id) === String(photoOwner._id);

    if (photoOwner.status !== 'active' && !isSuperAdmin && !isTenantAdmin) {
      return res.status(viewer ? 403 : 401).json({ success: false, message: 'Photo access is restricted.' });
    }

    if (photoEntry && photoEntry.isApproved === false && !isSuperAdmin && !isTenantAdmin && !isSelf) {
      return res.status(viewer ? 403 : 401).json({ success: false, message: 'Photo is awaiting moderation approval.' });
    }

    if (viewer?.kind === 'user' && !isTenantAdmin && !isSelf) {
      const viewerIdStr = String(viewer.user._id);
      const ownerIdStr = String(photoOwner._id);
      const viewerBlockedOwner = (viewer.user.blockedProfiles || []).some((id) => String(id) === ownerIdStr);
      const ownerBlockedViewer = (photoOwner.blockedProfiles || []).some((id) => String(id) === viewerIdStr);

      if (viewerBlockedOwner || ownerBlockedViewer) {
        return res.status(403).json({ success: false, message: 'Photo access denied due to profile block.' });
      }
    }

    const photoVisibility = photoOwner.privacy?.photoVisibility || 'public';

    if (photoVisibility === 'public') {
      return await sendVerifiedFile(res, parsed, viewer ? 'private, max-age=60' : 'public, max-age=300', photoEntry);
    }

    // Private photos ('request_only' or 'blurred') require authentication & privacy authorization
    if (!viewer) {
      return res.status(401).json({ success: false, message: 'Authentication required to view private photos.' });
    }

    if (isSuperAdmin || isTenantAdmin || isSelf) {
      return await sendVerifiedFile(res, parsed, 'private, no-store', photoEntry);
    }

    const isUnlocked = (viewer.user.membership?.unlockedProfiles || []).some(
      (id) => String(id) === String(photoOwner._id)
    );

    const acceptedConnection = await Interest.findOne({
      tenantId: parsed.tenantId,
      status: 'accepted',
      $or: [
        { senderId: viewer.user._id, receiverId: photoOwner._id },
        { senderId: photoOwner._id, receiverId: viewer.user._id }
      ]
    }).select('_id');

    if (!isUnlocked && !acceptedConnection) {
      return res.status(403).json({
        success: false,
        message: 'Forbidden: This member’s photo privacy requires an accepted interest or profile unlock.'
      });
    }

    return await sendVerifiedFile(res, parsed, 'private, no-store', photoEntry);
  } catch (error) {
    if (error instanceof StorageError) {
      return res.status(error.status || 502).json({
        success: false,
        code: error.code,
        message: error.message
      });
    }
    console.error('[File Access Error]:', redactSensitive(error?.message || error));
    return res.status(500).json({ success: false, message: 'Failed to retrieve file.' });
  }
};

module.exports = {
  parseUploadPath,
  serveUploadedFile
};
