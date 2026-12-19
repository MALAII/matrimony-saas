const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const { UPLOAD_ROOT } = require('../utils/storageProvider');

const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024;

const MEDIA_SPECS = {
  'image/jpeg': { exts: ['.jpg', '.jpeg'], canonicalExt: '.jpg', magicType: 'jpeg' },
  'image/png': { exts: ['.png'], canonicalExt: '.png', magicType: 'png' },
  'image/webp': { exts: ['.webp'], canonicalExt: '.webp', magicType: 'webp' },
  'application/pdf': { exts: ['.pdf'], canonicalExt: '.pdf', magicType: 'pdf' }
};

/**
 * Inspect file header magic bytes so renamed scripts/HTML/SVG cannot masquerade as images or PDFs.
 */
const detectMagicFileType = (buffer) => {
  if (!Buffer.isBuffer(buffer) || buffer.length < 3) return null;

  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'jpeg';
  }

  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'png';
  }

  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'webp';
  }

  const head = buffer.subarray(0, Math.min(buffer.length, 32)).toString('ascii').trimStart();
  if (head.startsWith('%PDF-')) {
    return 'pdf';
  }

  return null;
};

const createValidationError = (message) => {
  const err = new Error(message);
  err.status = 400;
  err.code = 'UPLOAD_VALIDATION_ERROR';
  return err;
};

const createUploader = (folderName, allowPdf = false) => {
  const allowedMimes = allowPdf
    ? ['image/jpeg', 'image/png', 'image/webp', 'application/pdf']
    : ['image/jpeg', 'image/png', 'image/webp'];

  const invalidTypeMessage = allowPdf
    ? 'Only valid JPG, PNG, WEBP, or PDF files are allowed.'
    : 'Only valid JPG, PNG, or WEBP images are allowed.';

  const fileFilter = (req, file, cb) => {
    const mime = String(file?.mimetype || '').toLowerCase();
    const spec = MEDIA_SPECS[mime];
    if (!spec || !allowedMimes.includes(mime)) {
      return cb(createValidationError(invalidTypeMessage));
    }

    const baseName = path.basename(String(file.originalname || ''));
    const rawExt = path.extname(baseName).toLowerCase();
    if (rawExt) {
      if (!/^\.[a-z0-9]+$/.test(rawExt) || !spec.exts.includes(rawExt)) {
        return cb(createValidationError(`File extension "${rawExt}" does not match declared MIME type "${mime}".`));
      }
    }

    return cb(null, true);
  };

  const multerInstance = multer({
    storage: multer.memoryStorage(),
    fileFilter,
    limits: {
      fileSize: MAX_FILE_SIZE_BYTES,
      files: 1
    }
  });

  const validateAndStampFile = (req, res, next) => {
    if (!req.file) return next();

    if (!Buffer.isBuffer(req.file.buffer) || req.file.buffer.length === 0) {
      return next(createValidationError('Uploaded file cannot be empty.'));
    }

    if (req.file.buffer.length > MAX_FILE_SIZE_BYTES) {
      return next(createValidationError('Uploaded file exceeds maximum allowed size of 5MB.'));
    }

    const mime = String(req.file.mimetype || '').toLowerCase();
    const spec = MEDIA_SPECS[mime];
    const detectedType = detectMagicFileType(req.file.buffer);
    if (!spec || !detectedType || spec.magicType !== detectedType) {
      return next(createValidationError(`File contents failed security validation. ${invalidTypeMessage}`));
    }

    const userIdPart = req.user?._id && /^[A-Za-z0-9_-]+$/.test(String(req.user._id))
      ? String(req.user._id)
      : 'user';
    const uniqueSuffix = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    req.file.filename = `${userIdPart}_${uniqueSuffix}${spec.canonicalExt}`;
    req.file.uploadFolder = folderName;
    req.file.validatedMimeType = mime;

    return next();
  };

  return {
    single: (fieldName) => [multerInstance.single(fieldName), validateAndStampFile],
    detectMagicFileType
  };
};

const uploadPhoto = createUploader('photos', false);
const uploadKyc = createUploader('kyc', true);

module.exports = {
  uploadPhoto,
  uploadKyc,
  UPLOAD_ROOT,
  MAX_FILE_SIZE_BYTES,
  MEDIA_SPECS,
  detectMagicFileType
};
