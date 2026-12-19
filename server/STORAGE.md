# File Storage, Cloud Integration & Migration Guide

MatrimonyCloud SaaS supports pluggable file storage backed by **Cloudinary** (recommended for multi-instance production) with an optional **local filesystem** fallback for development.

## Security Model (Preserved Across Local & Cloud Storage)

All member photos and sensitive KYC documents are served through the authenticated media gateway (`GET /uploads/tenants/:tenantId/:folder/:filename` and `GET /api/files/tenants/:tenantId/:folder/:filename`), never via public static folders or unauthenticated cloud URLs.

1. **Private Authenticated Cloud Storage**
   - Files uploaded to Cloudinary use `type: 'authenticated'` in tenant-isolated folders:
     - Photos: `<CLOUDINARY_FOLDER_PREFIX>/tenants/<tenantId>/photos`
     - KYC Documents: `<CLOUDINARY_FOLDER_PREFIX>/tenants/<tenantId>/kyc`
   - Sensitive KYC files are **never** stored as public Cloudinary assets and raw cloud URLs/credentials are **never** returned to the browser.
   - The backend validates JWT authentication, user status (`active`), tenant availability (`isActive` + subscription expiry/grace rules), same-tenant ownership, KYC role (`super_admin`, same-tenant `tenant_admin`, or document owner), blocks, and photo privacy (`public`, `request_only`, `blurred`) **before** generating a short-lived signed download request to stream bytes to the client.

2. **Upload Validation**
   - Files are buffered in memory (`multer.memoryStorage()`), never written unvalidated to disk.
   - Strictly validates **file size** (`<= 5 MB`), **MIME type**, **filename extension**, and **header magic bytes** (`JPEG`, `PNG`, `WEBP` for photos; `+ PDF` for KYC).
   - Server generates canonical filenames (`<userId>_<timestamp>_<hex><ext>`) and rejects client-supplied storage keys/URLs.

3. **Safe Lifecycle & Rollback**
   - Database save failures automatically delete the newly uploaded file from Cloudinary or local disk so orphan objects are avoided.
   - Replacing a KYC document, deleting a photo (`DELETE /api/users/photos`), or removing photos via `PUT /api/users/profile` cleans up old files only when no other database record references that URL or `storageKey`.

---

## Environment Configuration

Configure `server/.env`:

```env
# Storage Provider: 'local' (dev fallback) or 'cloudinary' (production)
STORAGE_PROVIDER=cloudinary

# Local fallback root (used when STORAGE_PROVIDER=local)
UPLOAD_DIR=

# Cloudinary credentials (server-side only; never expose to client/)
CLOUDINARY_CLOUD_NAME=your_cloud_name
CLOUDINARY_API_KEY=your_api_key
CLOUDINARY_API_SECRET=your_api_secret
CLOUDINARY_FOLDER_PREFIX=matrimony-saas
CLOUDINARY_TIMEOUT_MS=15000
CLOUDINARY_SIGNED_URL_TTL_SECONDS=120
```

---

## Migrating Existing Local Uploads to Cloudinary

Run the migration script **before** scaling to multiple backend instances or retiring the local `uploads/` volume.

> **Important:** The migration script **does not delete local files** from disk. Existing local files remain intact as a backup until you verify cloud delivery and choose to archive them manually.

### 1. Dry-Run Preview

Preview which records and files will be migrated without modifying Cloudinary or MongoDB:

```bash
cd server
node src/scripts/migrateUploadsToCloudinary.js --dry-run
```

Filter to a single tenant or test batch if desired:

```bash
node src/scripts/migrateUploadsToCloudinary.js --dry-run --tenant-id=<TENANT_OBJECT_ID> --limit=50
```

### 2. Execute Migration

Ensure `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and `CLOUDINARY_API_SECRET` are set in `server/.env`, then run:

```bash
cd server
npm run migrate:storage
```

The script is **idempotent**:
- Uploads local photos and KYC documents into Cloudinary (`type: 'authenticated'`, tenant-scoped folders).
- Updates `photos[].storageProvider` / `storageKey` and `verification.idDocumentStorage` in MongoDB while preserving the canonical `/uploads/tenants/...` URL path.
- Skips files already marked `storageProvider: 'cloudinary'` on repeat runs.
- Keeps local disk files untouched.

### 3. Switch Production Traffic to Cloudinary

1. Set `STORAGE_PROVIDER=cloudinary` across all backend instances.
2. Restart/redeploy backend instances cleanly.
3. Verify existing migrated photos and KYC documents load cleanly through `/uploads/...` and `/api/files/...`.
