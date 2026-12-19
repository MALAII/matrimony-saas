const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const UPLOAD_ROOT = process.env.UPLOAD_DIR
  ? path.resolve(process.env.UPLOAD_DIR)
  : path.join(__dirname, '../../uploads');

class StorageError extends Error {
  constructor(code, message, status = 502) {
    super(message);
    this.name = 'StorageError';
    this.code = code;
    this.status = status;
  }
}

const clampInt = (raw, fallback, min, max) => {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(num)));
};

const getStorageConfig = () => {
  const rawProvider = String(process.env.STORAGE_PROVIDER || 'local').trim().toLowerCase();
  const provider = rawProvider || 'local';
  if (provider !== 'local' && provider !== 'cloudinary') {
    throw new StorageError(
      'STORAGE_MISCONFIGURED',
      `Unsupported STORAGE_PROVIDER "${rawProvider}". Use "local" or "cloudinary".`,
      500
    );
  }

  const cloudName = String(process.env.CLOUDINARY_CLOUD_NAME || '').trim();
  const apiKey = String(process.env.CLOUDINARY_API_KEY || '').trim();
  const apiSecret = String(process.env.CLOUDINARY_API_SECRET || '').trim();
  const folderPrefix = String(process.env.CLOUDINARY_FOLDER_PREFIX || 'matrimony-saas')
    .trim()
    .replace(/^\/+|\/+$/g, '') || 'matrimony-saas';
  const apiBaseUrl = String(process.env.CLOUDINARY_UPLOAD_BASE_URL || 'https://api.cloudinary.com')
    .trim()
    .replace(/\/+$/g, '');
  const timeoutMs = clampInt(process.env.CLOUDINARY_TIMEOUT_MS, 15000, 300, 60000);
  const signedUrlTtlSeconds = clampInt(process.env.CLOUDINARY_SIGNED_URL_TTL_SECONDS, 120, 30, 900);

  const isCloudinaryConfigured = Boolean(cloudName && apiKey && apiSecret);

  return {
    provider,
    cloudName,
    apiKey,
    apiSecret,
    folderPrefix,
    apiBaseUrl,
    timeoutMs,
    signedUrlTtlSeconds,
    isCloudinaryConfigured
  };
};

const requireCloudinaryConfig = (config) => {
  if (!config.cloudName || !config.apiKey || !config.apiSecret) {
    throw new StorageError(
      'STORAGE_MISCONFIGURED',
      'Cloudinary storage is enabled, but CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, or CLOUDINARY_API_SECRET is missing.',
      503
    );
  }
};

const redactSensitive = (text, config = null) => {
  let out = String(text || '');
  out = out.replace(/([?&](?:api_key|signature|token|secret)=)[^&\s]+/gi, '$1[REDACTED]');
  if (config?.apiSecret) {
    out = out.split(config.apiSecret).join('[REDACTED_SECRET]');
  }
  if (config?.apiKey) {
    out = out.split(config.apiKey).join('[REDACTED_KEY]');
  }
  return out;
};

/**
 * Generates standard Cloudinary SHA-1 request signature.
 */
const generateCloudinarySignature = (params = {}, apiSecret) => {
  const excluded = new Set(['file', 'api_key', 'resource_type', 'signature', 'cloud_name']);
  const keys = Object.keys(params)
    .filter((k) => !excluded.has(k) && params[k] !== undefined && params[k] !== null && params[k] !== '')
    .sort();

  const payload = keys.map((k) => `${k}=${params[k]}`).join('&') + apiSecret;
  return crypto.createHash('sha1').update(payload).digest('hex');
};

const validateSafeSegment = (value, label) => {
  const str = String(value || '').trim();
  if (!str || str === '.' || str === '..' || !/^[A-Za-z0-9._-]+$/.test(str)) {
    throw new StorageError('INVALID_STORAGE_PATH', `Invalid storage ${label}.`, 400);
  }
  return str;
};

const buildCanonicalUploadPath = ({ tenantId, folder, filename }) => {
  const cleanTenant = validateSafeSegment(tenantId, 'tenant identifier');
  const cleanFolder = folder === 'photos' || folder === 'kyc'
    ? folder
    : (() => {
        throw new StorageError('INVALID_STORAGE_PATH', 'Invalid storage folder.', 400);
      })();
  const cleanFilename = validateSafeSegment(filename, 'filename');
  return `/uploads/tenants/${cleanTenant}/${cleanFolder}/${cleanFilename}`;
};

const parseCanonicalUploadPath = (urlPath) => {
  const normalized = String(urlPath || '').trim().split('?')[0];
  let sub = null;
  if (normalized.startsWith('/uploads/')) {
    sub = normalized.slice('/uploads'.length);
  } else if (normalized.startsWith('/api/files/')) {
    sub = normalized.slice('/api/files'.length);
  } else {
    return null;
  }

  const parts = sub.replace(/^\/+/, '').split('/');
  if (parts.length !== 4 || parts[0] !== 'tenants') return null;
  const [, tenantId, folder, filename] = parts;
  if (folder !== 'photos' && folder !== 'kyc') return null;
  if (!/^[A-Za-z0-9_-]+$/.test(tenantId)) return null;
  if (!/^[A-Za-z0-9._-]+$/.test(filename) || filename.includes('..')) return null;

  return { tenantId, folder, filename, canonicalUrl: `/uploads/tenants/${tenantId}/${folder}/${filename}` };
};

const resolveLocalFilePath = ({ tenantId, folder, filename }) => {
  const cleanTenant = validateSafeSegment(tenantId, 'tenant identifier');
  if (folder !== 'photos' && folder !== 'kyc') {
    throw new StorageError('INVALID_STORAGE_PATH', 'Invalid storage folder.', 400);
  }
  const cleanFilename = validateSafeSegment(filename, 'filename');
  const baseRoot = path.resolve(UPLOAD_ROOT);
  const target = path.resolve(baseRoot, 'tenants', cleanTenant, folder, cleanFilename);
  if (!target.startsWith(baseRoot + path.sep)) {
    throw new StorageError('INVALID_STORAGE_PATH', 'Resolved storage path escapes upload root.', 400);
  }
  return target;
};

const getResourceMetadata = (filename, mimeType) => {
  const ext = path.extname(String(filename || '')).toLowerCase();
  const isPdf = mimeType === 'application/pdf' || ext === '.pdf';
  if (isPdf) {
    return {
      resourceType: 'raw',
      format: 'pdf',
      publicIdName: String(filename)
    };
  }
  const cleanExt = ext.replace(/^\./, '') || 'jpg';
  const format = cleanExt === 'jpeg' ? 'jpg' : cleanExt;
  return {
    resourceType: 'image',
    format,
    publicIdName: path.basename(String(filename), ext)
  };
};

const uploadToLocalDisk = async ({ buffer, tenantId, folder, filename, mimeType }) => {
  const targetPath = resolveLocalFilePath({ tenantId, folder, filename });
  await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });
  await fs.promises.writeFile(targetPath, buffer);
  const meta = getResourceMetadata(filename, mimeType);
  return {
    url: buildCanonicalUploadPath({ tenantId, folder, filename }),
    storageProvider: 'local',
    storageKey: `tenants/${tenantId}/${folder}/${filename}`,
    storageResourceType: meta.resourceType,
    storageFormat: meta.format
  };
};

const uploadToCloudinary = async ({ buffer, tenantId, folder, filename, mimeType, config }) => {
  requireCloudinaryConfig(config);

  const cleanTenant = validateSafeSegment(tenantId, 'tenant identifier');
  const cleanFilename = validateSafeSegment(filename, 'filename');
  const meta = getResourceMetadata(cleanFilename, mimeType);
  const cloudFolder = `${config.folderPrefix}/tenants/${cleanTenant}/${folder}`;
  const timestamp = Math.floor(Date.now() / 1000);

  const signParams = {
    folder: cloudFolder,
    overwrite: 'false',
    public_id: meta.publicIdName,
    timestamp,
    type: 'authenticated'
  };
  const signature = generateCloudinarySignature(signParams, config.apiSecret);

  const form = new FormData();
  const fileBlob = new Blob([buffer], { type: mimeType || 'application/octet-stream' });
  form.append('file', fileBlob, cleanFilename);
  form.append('api_key', config.apiKey);
  form.append('folder', cloudFolder);
  form.append('overwrite', 'false');
  form.append('public_id', meta.publicIdName);
  form.append('timestamp', String(timestamp));
  form.append('type', 'authenticated');
  form.append('signature', signature);

  const endpoint = `${config.apiBaseUrl}/v1_1/${encodeURIComponent(config.cloudName)}/${meta.resourceType}/upload`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      body: form,
      signal: controller.signal
    });

    const data = await response.json().catch(() => null);
    if (!response.ok || !data || !data.public_id) {
      const remoteErr = data?.error?.message || `HTTP ${response.status}`;
      console.error(`[Storage Cloudinary Upload Error]: ${redactSensitive(remoteErr, config)}`);
      throw new StorageError('STORAGE_UPLOAD_FAILED', 'Cloud media upload failed. Please retry.', 502);
    }

    return {
      url: buildCanonicalUploadPath({ tenantId, folder, filename: cleanFilename }),
      storageProvider: 'cloudinary',
      storageKey: String(data.public_id),
      storageResourceType: String(data.resource_type || meta.resourceType),
      storageFormat: String(data.format || meta.format || '')
    };
  } catch (err) {
    if (err instanceof StorageError) throw err;
    const msg = err?.name === 'AbortError'
      ? 'Cloud media upload timed out.'
      : `Cloud media upload error: ${redactSensitive(err?.message, config)}`;
    console.error(`[Storage Cloudinary Upload Exception]: ${msg}`);
    throw new StorageError(
      err?.name === 'AbortError' ? 'STORAGE_TIMEOUT' : 'STORAGE_UPLOAD_FAILED',
      err?.name === 'AbortError'
        ? 'Cloud media upload timed out. Please try again.'
        : 'Unable to store media with cloud storage provider.',
      err?.name === 'AbortError' ? 504 : 502
    );
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Store a validated upload buffer using the configured storage provider ('local' or 'cloudinary').
 */
const uploadBuffer = async ({ buffer, tenantId, folder, filename, mimeType, providerOverride = null }) => {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new StorageError('EMPTY_FILE', 'Uploaded file buffer is empty.', 400);
  }

  const config = getStorageConfig();
  const provider = providerOverride || config.provider;

  if (provider === 'cloudinary') {
    return uploadToCloudinary({ buffer, tenantId, folder, filename, mimeType, config });
  }
  return uploadToLocalDisk({ buffer, tenantId, folder, filename, mimeType });
};

/**
 * Generates a short-lived signed Cloudinary download URL for authenticated private delivery.
 * Intended only for backend retrieval inside authorized controllers — never exposed directly to browsers.
 */
const buildCloudinaryPrivateDownloadUrl = (storageMeta = {}, config = getStorageConfig()) => {
  requireCloudinaryConfig(config);
  const publicId = String(storageMeta.storageKey || '').trim();
  if (!publicId) {
    throw new StorageError('MISSING_STORAGE_KEY', 'Missing cloud asset identifier.', 500);
  }
  const resourceType = storageMeta.storageResourceType === 'raw' ? 'raw' : 'image';
  const timestamp = Math.floor(Date.now() / 1000);
  const expiresAt = timestamp + config.signedUrlTtlSeconds;

  const signParams = {
    attachment: 'false',
    expires_at: expiresAt,
    public_id: publicId,
    timestamp,
    type: 'authenticated'
  };
  if (resourceType === 'image' && storageMeta.storageFormat) {
    signParams.format = String(storageMeta.storageFormat).toLowerCase();
  }

  const signature = generateCloudinarySignature(signParams, config.apiSecret);
  const query = new URLSearchParams({
    ...Object.fromEntries(Object.entries(signParams).map(([k, v]) => [k, String(v)])),
    api_key: config.apiKey,
    signature
  });

  return `${config.apiBaseUrl}/v1_1/${encodeURIComponent(config.cloudName)}/${resourceType}/download?${query.toString()}`;
};

/**
 * Fetches bytes for a Cloudinary-stored file using a short-lived signed private download URL.
 */
const fetchCloudinaryBuffer = async (storageMeta, config = getStorageConfig()) => {
  const signedUrl = buildCloudinaryPrivateDownloadUrl(storageMeta, config);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);

  try {
    const response = await fetch(signedUrl, {
      method: 'GET',
      signal: controller.signal
    });
    if (!response.ok) {
      console.error(`[Storage Cloudinary Fetch Error]: HTTP ${response.status} for asset ${storageMeta?.storageKey || 'unknown'}`);
      throw new StorageError(
        response.status === 404 ? 'STORAGE_NOT_FOUND' : 'STORAGE_FETCH_FAILED',
        response.status === 404 ? 'Media file not found in cloud storage.' : 'Unable to fetch stored media file.',
        response.status === 404 ? 404 : 502
      );
    }
    const arrayBuf = await response.arrayBuffer();
    return Buffer.from(arrayBuf);
  } catch (err) {
    if (err instanceof StorageError) throw err;
    const isTimeout = err?.name === 'AbortError';
    console.error(`[Storage Cloudinary Fetch Exception]: ${redactSensitive(err?.message, config)}`);
    throw new StorageError(
      isTimeout ? 'STORAGE_TIMEOUT' : 'STORAGE_FETCH_FAILED',
      isTimeout ? 'Timed out retrieving media file.' : 'Unable to retrieve stored media file.',
      isTimeout ? 504 : 502
    );
  } finally {
    clearTimeout(timer);
  }
};

const destroyFromCloudinary = async (storageMeta, config = getStorageConfig()) => {
  if (!storageMeta?.storageKey) return { deleted: false, reason: 'missing_key' };
  if (!config.isCloudinaryConfigured) {
    console.warn('[Storage Cleanup Warning]: Cloudinary delete skipped because credentials are missing.');
    return { deleted: false, reason: 'missing_credentials' };
  }

  const resourceType = storageMeta.storageResourceType === 'raw' ? 'raw' : 'image';
  const timestamp = Math.floor(Date.now() / 1000);
  const signParams = {
    invalidate: 'true',
    public_id: String(storageMeta.storageKey),
    timestamp,
    type: 'authenticated'
  };
  const signature = generateCloudinarySignature(signParams, config.apiSecret);

  const body = new URLSearchParams({
    ...Object.fromEntries(Object.entries(signParams).map(([k, v]) => [k, String(v)])),
    api_key: config.apiKey,
    signature
  });

  const endpoint = `${config.apiBaseUrl}/v1_1/${encodeURIComponent(config.cloudName)}/${resourceType}/destroy`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: controller.signal
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || (data?.result && data.result !== 'ok' && data.result !== 'not found')) {
      console.warn(`[Storage Cloudinary Destroy Warning]: ${redactSensitive(JSON.stringify(data || {}), config)}`);
      return { deleted: false, reason: 'provider_error' };
    }
    return { deleted: true, provider: 'cloudinary' };
  } catch (err) {
    console.warn(`[Storage Cloudinary Destroy Exception]: ${redactSensitive(err?.message, config)}`);
    return { deleted: false, reason: 'exception' };
  } finally {
    clearTimeout(timer);
  }
};

const deleteLocalFile = async ({ tenantId, folder, filename }) => {
  try {
    const targetPath = resolveLocalFilePath({ tenantId, folder, filename });
    await fs.promises.unlink(targetPath);
    return { deleted: true, provider: 'local' };
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return { deleted: false, reason: 'not_found' };
    }
    console.warn(`[Storage Local Delete Warning]: ${err?.message || err}`);
    return { deleted: false, reason: 'exception' };
  }
};

/**
 * Deletes an uploaded asset from its backing provider (typically used for DB rollback or unreferenced cleanup).
 */
const deleteStoredFile = async ({ fileUrl = '', storageMeta = null }) => {
  const provider = storageMeta?.storageProvider || (storageMeta?.storageKey?.includes('/') ? 'cloudinary' : 'local');

  if (provider === 'cloudinary' && storageMeta?.storageKey) {
    return destroyFromCloudinary(storageMeta);
  }

  const parsed = parseCanonicalUploadPath(fileUrl);
  if (!parsed) {
    return { deleted: false, reason: 'external_or_invalid_url' };
  }
  return deleteLocalFile(parsed);
};

/**
 * Deletes an old stored photo or KYC file ONLY if no remaining database record references it.
 */
const deleteStoredFileIfUnreferenced = async ({ fileUrl = '', storageMeta = null }) => {
  const cleanUrl = String(fileUrl || '').trim();
  const storageKey = String(storageMeta?.storageKey || '').trim();
  if (!cleanUrl && !storageKey) {
    return { deleted: false, reason: 'empty_reference' };
  }

  // Lazy require to avoid model cycle issues
  const User = require('../models/User');
  const orConditions = [];
  if (cleanUrl) {
    orConditions.push({ 'photos.url': cleanUrl });
    orConditions.push({ 'verification.idDocumentUrl': cleanUrl });
  }
  if (storageKey) {
    orConditions.push({ 'photos.storageKey': storageKey });
    orConditions.push({ 'verification.idDocumentStorage.storageKey': storageKey });
  }

  const stillReferenced = await User.exists({ $or: orConditions });
  if (stillReferenced) {
    return { deleted: false, reason: 'still_referenced' };
  }

  return deleteStoredFile({ fileUrl: cleanUrl, storageMeta });
};

module.exports = {
  UPLOAD_ROOT,
  StorageError,
  getStorageConfig,
  redactSensitive,
  generateCloudinarySignature,
  getResourceMetadata,
  buildCanonicalUploadPath,
  parseCanonicalUploadPath,
  resolveLocalFilePath,
  uploadBuffer,
  buildCloudinaryPrivateDownloadUrl,
  fetchCloudinaryBuffer,
  deleteStoredFile,
  deleteStoredFileIfUnreferenced
};
