const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
require('dotenv').config({ path: path.join(__dirname, '../../.env') });

const User = require('../models/User');
const {
  getStorageConfig,
  parseCanonicalUploadPath,
  resolveLocalFilePath,
  uploadBuffer,
  redactSensitive
} = require('../utils/storageProvider');

const MIME_BY_EXT = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf'
};

/**
 * Safely migrates existing local disk uploads (member photos and KYC documents)
 * to Cloudinary private/authenticated tenant folders WITHOUT deleting source local files.
 */
const migrateLocalUploads = async ({ dryRun = false, tenantId = null, limit = 0 } = {}) => {
  const config = getStorageConfig();
  if (!dryRun && (!config.cloudName || !config.apiKey || !config.apiSecret)) {
    throw new Error(
      'Cloudinary credentials (CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET) are required for non-dry-run migration.'
    );
  }

  const query = {
    $or: [
      { 'photos.0': { $exists: true } },
      { 'verification.idDocumentUrl': { $exists: true, $ne: '' } }
    ]
  };
  if (tenantId) {
    query.tenantId = tenantId;
  }

  let cursorQuery = User.find(query)
    .select('_id tenantId photos verification.idDocumentUrl verification.idDocumentStorage')
    .sort({ _id: 1 });

  if (limit > 0) {
    cursorQuery = cursorQuery.limit(limit);
  }

  const users = await cursorQuery.lean();
  const stats = {
    dryRun: Boolean(dryRun),
    usersScanned: users.length,
    usersUpdated: 0,
    photosMigrated: 0,
    kycMigrated: 0,
    skippedAlreadyCloud: 0,
    skippedExternal: 0,
    missingFiles: 0,
    errors: []
  };

  for (const user of users) {
    let userModified = false;
    const setOps = {};

    // 1) Migrate member photos safely while keeping canonical /uploads/... app URL intact
    if (Array.isArray(user.photos) && user.photos.length > 0) {
      const updatedPhotos = [];
      let photosChanged = false;

      for (const photo of user.photos) {
        const cloned = { ...photo };
        if (cloned.storageProvider === 'cloudinary' && cloned.storageKey) {
          stats.skippedAlreadyCloud += 1;
          updatedPhotos.push(cloned);
          continue;
        }

        const parsed = parseCanonicalUploadPath(cloned.url);
        if (!parsed || parsed.folder !== 'photos') {
          stats.skippedExternal += 1;
          updatedPhotos.push(cloned);
          continue;
        }

        if (String(parsed.tenantId) !== String(user.tenantId)) {
          stats.errors.push(`Skipped cross-tenant photo path on user ${user._id}`);
          updatedPhotos.push(cloned);
          continue;
        }

        try {
          const localPath = resolveLocalFilePath(parsed);
          const stat = await fs.promises.stat(localPath).catch(() => null);
          if (!stat || !stat.isFile()) {
            stats.missingFiles += 1;
            updatedPhotos.push(cloned);
            continue;
          }

          if (dryRun) {
            stats.photosMigrated += 1;
            photosChanged = true;
            updatedPhotos.push(cloned);
            continue;
          }

          const buffer = await fs.promises.readFile(localPath);
          const ext = path.extname(parsed.filename).toLowerCase();
          const mimeType = MIME_BY_EXT[ext] || 'image/jpeg';

          const uploaded = await uploadBuffer({
            buffer,
            tenantId: user.tenantId,
            folder: 'photos',
            filename: parsed.filename,
            mimeType,
            providerOverride: 'cloudinary'
          });

          cloned.storageProvider = uploaded.storageProvider;
          cloned.storageKey = uploaded.storageKey;
          cloned.storageResourceType = uploaded.storageResourceType;
          cloned.storageFormat = uploaded.storageFormat;
          photosChanged = true;
          stats.photosMigrated += 1;
          updatedPhotos.push(cloned);
        } catch (err) {
          stats.errors.push(`Photo migration failed (${user._id}/${parsed.filename}): ${redactSensitive(err.message, config)}`);
          updatedPhotos.push(cloned);
        }
      }

      if (photosChanged) {
        setOps.photos = updatedPhotos;
        userModified = true;
      }
    }

    // 2) Migrate sensitive KYC ID document safely (always private/authenticated on Cloudinary)
    const kycUrl = String(user.verification?.idDocumentUrl || '').trim();
    const kycStorage = user.verification?.idDocumentStorage || {};
    if (kycUrl) {
      if (kycStorage.storageProvider === 'cloudinary' && kycStorage.storageKey) {
        stats.skippedAlreadyCloud += 1;
      } else {
        const parsedKyc = parseCanonicalUploadPath(kycUrl);
        if (!parsedKyc || parsedKyc.folder !== 'kyc') {
          stats.skippedExternal += 1;
        } else if (String(parsedKyc.tenantId) !== String(user.tenantId)) {
          stats.errors.push(`Skipped cross-tenant KYC path on user ${user._id}`);
        } else {
          try {
            const localKycPath = resolveLocalFilePath(parsedKyc);
            const stat = await fs.promises.stat(localKycPath).catch(() => null);
            if (!stat || !stat.isFile()) {
              stats.missingFiles += 1;
            } else if (dryRun) {
              stats.kycMigrated += 1;
              userModified = true;
            } else {
              const buffer = await fs.promises.readFile(localKycPath);
              const ext = path.extname(parsedKyc.filename).toLowerCase();
              const mimeType = MIME_BY_EXT[ext] || 'application/octet-stream';

              const uploaded = await uploadBuffer({
                buffer,
                tenantId: user.tenantId,
                folder: 'kyc',
                filename: parsedKyc.filename,
                mimeType,
                providerOverride: 'cloudinary'
              });

              setOps['verification.idDocumentStorage'] = {
                storageProvider: uploaded.storageProvider,
                storageKey: uploaded.storageKey,
                storageResourceType: uploaded.storageResourceType,
                storageFormat: uploaded.storageFormat
              };
              userModified = true;
              stats.kycMigrated += 1;
            }
          } catch (err) {
            stats.errors.push(`KYC migration failed (${user._id}/${parsedKyc.filename}): ${redactSensitive(err.message, config)}`);
          }
        }
      }
    }

    if (userModified) {
      stats.usersUpdated += 1;
      if (!dryRun && Object.keys(setOps).length > 0) {
        await User.updateOne({ _id: user._id, tenantId: user.tenantId }, { $set: setOps });
      }
    }
  }

  return stats;
};

if (require.main === module) {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const tenantArg = args.find((a) => a.startsWith('--tenant-id='));
  const limitArg = args.find((a) => a.startsWith('--limit='));
  const tenantId = tenantArg ? tenantArg.split('=')[1] : null;
  const limit = limitArg ? Number(limitArg.split('=')[1]) || 0 : 0;

  const mongoUri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/matrimony_saas';
  mongoose
    .connect(mongoUri)
    .then(async () => {
      const summary = await migrateLocalUploads({ dryRun, tenantId, limit });
      console.log('[Upload Migration Summary]:', JSON.stringify(summary, null, 2));
      await mongoose.disconnect();
      process.exit(summary.errors.length > 0 ? 1 : 0);
    })
    .catch(async (err) => {
      console.error('[Upload Migration Fatal Error]:', redactSensitive(err?.message || err));
      await mongoose.disconnect().catch(() => {});
      process.exit(1);
    });
}

module.exports = {
  migrateLocalUploads
};
