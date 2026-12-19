const mongoose = require('mongoose');

const REGEX_META_CHARS = /[.*+?^${}()|[\]\\]/g;

/**
 * Escape all RegExp metacharacters so user-supplied strings match literally.
 */
const escapeRegex = (value) => String(value ?? '').replace(REGEX_META_CHARS, '\\$&');

/**
 * Validate a strict 24-character hex MongoDB ObjectId string.
 */
const isValidObjectId = (value) =>
  typeof value === 'string' &&
  /^[a-fA-F0-9]{24}$/.test(value) &&
  mongoose.Types.ObjectId.isValid(value);

/**
 * Parse and validate a string parameter/field (rejects NoSQL object/array injection).
 */
const parseStringParam = (
  value,
  { field = 'parameter', maxLength = 80, required = false, minLength = 0 } = {}
) => {
  if (value === undefined || value === null || value === '') {
    if (required) {
      return { ok: false, message: `${field} is required.` };
    }
    return { ok: true, value: '' };
  }

  if (typeof value !== 'string') {
    return { ok: false, message: `Invalid format for ${field}. Expected text.` };
  }

  const trimmed = value.trim();
  if (required && !trimmed) {
    return { ok: false, message: `${field} is required.` };
  }
  if (trimmed.length < minLength) {
    return { ok: false, message: `${field} must be at least ${minLength} characters.` };
  }
  if (trimmed.length > maxLength) {
    return { ok: false, message: `${field} must not exceed ${maxLength} characters.` };
  }

  return { ok: true, value: trimmed };
};

/**
 * Strictly parse an integer query/body parameter within [min, max].
 */
const parseBoundedInt = (value, { defaultValue, min = 1, max = 50, field = 'value' } = {}) => {
  if (value === undefined || value === null || value === '') {
    return { ok: true, value: defaultValue };
  }

  if (typeof value !== 'string' && typeof value !== 'number') {
    return { ok: false, message: `${field} must be a whole number between ${min} and ${max}.` };
  }

  const rawStr = String(value).trim();
  if (!/^-?\d+$/.test(rawStr)) {
    return { ok: false, message: `${field} must be a valid whole number.` };
  }

  const num = Number(rawStr);
  if (!Number.isSafeInteger(num) || num < min || num > max) {
    return { ok: false, message: `${field} must be between ${min} and ${max}.` };
  }

  return { ok: true, value: num };
};

/**
 * Parse a finite number within [min, max].
 */
const parseBoundedNumber = (
  value,
  { defaultValue = undefined, min = 0, max = Number.MAX_SAFE_INTEGER, field = 'value' } = {}
) => {
  if (value === undefined || value === null || value === '') {
    return { ok: true, value: defaultValue };
  }

  if (typeof value === 'boolean' || (typeof value !== 'number' && typeof value !== 'string')) {
    return { ok: false, message: `${field} must be a valid number.` };
  }

  const num = Number(value);
  if (!Number.isFinite(num) || num < min || num > max) {
    return { ok: false, message: `${field} must be between ${min} and ${max}.` };
  }

  return { ok: true, value: num };
};

/**
 * Check whether a value is a non-null plain object (rejecting arrays and primitives).
 */
const isPlainObject = (val) => Boolean(val && typeof val === 'object' && !Array.isArray(val));

/**
 * Map Mongoose/Express parsing and validation failures to clean 4xx responses
 * while logging full unexpected failures only server-side.
 */
const handleControllerError = (res, error, context = 'Request') => {
  if (error?.type === 'entity.parse.failed' || (error instanceof SyntaxError && error?.status === 400)) {
    return res.status(400).json({
      success: false,
      code: 'MALFORMED_JSON',
      message: 'Malformed JSON request body.'
    });
  }

  if (error?.name === 'MulterError' || error?.code === 'UPLOAD_VALIDATION_ERROR') {
    return res.status(400).json({
      success: false,
      code: 'UPLOAD_VALIDATION_ERROR',
      message: error.message || 'Invalid file upload.'
    });
  }

  if (error?.name === 'StorageError') {
    return res.status(error.status || 502).json({
      success: false,
      code: error.code || 'STORAGE_PROVIDER_ERROR',
      message: error.message || 'File storage operation failed.'
    });
  }

  if (error?.code === 'CORS_ORIGIN_DENIED') {
    return res.status(403).json({
      success: false,
      code: 'CORS_ORIGIN_DENIED',
      message: error.message || 'Cross-origin request blocked by CORS policy.'
    });
  }

  if (error?.name === 'CastError') {
    console.warn(`[${context} CastError]:`, error.path || error.message);
    return res.status(400).json({
      success: false,
      code: 'INVALID_IDENTIFIER',
      message: 'Invalid identifier or field value format.'
    });
  }

  if (error?.name === 'ValidationError') {
    const firstKey = error.errors ? Object.keys(error.errors)[0] : null;
    const detail = firstKey ? error.errors[firstKey].message : 'Request failed schema validation.';
    console.warn(`[${context} ValidationError]:`, detail);
    return res.status(400).json({
      success: false,
      code: 'VALIDATION_ERROR',
      message: detail
    });
  }

  if (error?.code === 11000) {
    return res.status(400).json({
      success: false,
      code: 'DUPLICATE_VALUE',
      message: 'A record with this unique value already exists.'
    });
  }

  console.error(`[${context} Error]:`, error);
  return res.status(error?.status && error.status < 500 ? error.status : 500).json({
    success: false,
    message: process.env.NODE_ENV === 'production'
      ? 'An internal server error occurred.'
      : error?.message || 'Internal Server Error'
  });
};

module.exports = {
  escapeRegex,
  isValidObjectId,
  parseStringParam,
  parseBoundedInt,
  parseBoundedNumber,
  isPlainObject,
  handleControllerError
};
