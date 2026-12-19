const crypto = require('crypto');
const User = require('../models/User');
const Interest = require('../models/Interest');
const Payment = require('../models/Payment');
const Report = require('../models/Report');
const { resolveMembershipPlans } = require('./tenantController');
const { computeCompatibility } = require('../utils/compatibility');
const { applyProfilePrivacy } = require('../utils/privacy');
const { parseUploadPath } = require('./fileController');
const {
  uploadBuffer,
  deleteStoredFile,
  deleteStoredFileIfUnreferenced
} = require('../utils/storageProvider');
const { createAndEmitNotification } = require('./notificationController');
const { recordUsageEvent } = require('../utils/usageLedger');
const { sendEmail } = require('../utils/mailer');
const { buildPaymentReceiptEmail } = require('../utils/emailTemplates');
const Tenant = require('../models/Tenant');
const {
  escapeRegex,
  isValidObjectId,
  parseStringParam,
  parseBoundedInt,
  parseBoundedNumber,
  isPlainObject,
  handleControllerError
} = require('../utils/inputValidation');
const {
  createGatewayOrder,
  signSandboxConfirmToken,
  verifyGatewayAuthorization
} = require('../utils/paymentGateway');

const MAX_SEARCH_LIMIT = 50;
const MAX_SEARCH_PAGE = 1000;
const BEST_MATCH_MAX_CANDIDATES = 200;
const ALLOWED_GENDERS = new Set(['male', 'female', 'other']);
const ALLOWED_DIETS = new Set(['veg', 'non_veg', 'eggetarian', 'jain']);
const ALLOWED_SORTS = new Set(['newest', 'best_match']);
const ALLOWED_PROFILE_FOR = new Set(['self', 'son', 'daughter', 'brother', 'sister', 'friend', 'relative']);
const ALLOWED_MARITAL_STATUS = new Set(['never_married', 'divorced', 'widowed', 'separated']);
const ALLOWED_MANGLIK = new Set(['no', 'yes', 'anshik', 'dont_know']);
const ALLOWED_EMPLOYED_IN = new Set(['private', 'government', 'business', 'defence', 'self_employed', 'not_working']);
const ALLOWED_FAMILY_TYPE = new Set(['nuclear', 'joint']);
const ALLOWED_FAMILY_VALUES = new Set(['traditional', 'moderate', 'liberal']);
const ALLOWED_YES_NO_OCCASIONAL = new Set(['no', 'occasionally', 'yes']);
const ALLOWED_PHOTO_VISIBILITY = new Set(['public', 'request_only', 'blurred']);
const ALLOWED_PHONE_VISIBILITY = new Set(['all_members', 'premium_only', 'accepted_interests_only']);
const ALLOWED_REPORT_REASONS = new Set(['fake_profile', 'inappropriate_content', 'harassment', 'scam', 'other']);

const parseStringArrayField = (val, { field, maxItems = 20, maxLength = 60 }) => {
  if (val === undefined) return { ok: true, value: undefined };
  if (!Array.isArray(val)) {
    return { ok: false, message: `${field} must be an array of text values.` };
  }
  if (val.length > maxItems) {
    return { ok: false, message: `${field} must contain at most ${maxItems} items.` };
  }
  const cleaned = [];
  for (const item of val) {
    if (typeof item !== 'string') {
      return { ok: false, message: `All items in ${field} must be text strings.` };
    }
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (trimmed.length > maxLength) {
      return { ok: false, message: `Each item in ${field} must not exceed ${maxLength} characters.` };
    }
    cleaned.push(trimmed);
  }
  return { ok: true, value: cleaned };
};

const sanitizeProfileUpdates = (body, existingUser) => {
  if (!isPlainObject(body)) {
    return { ok: false, message: 'Invalid request body. Expected JSON object.' };
  }

  const updates = {};

  if (body.profileFor !== undefined) {
    if (typeof body.profileFor !== 'string' || !ALLOWED_PROFILE_FOR.has(body.profileFor)) {
      return { ok: false, message: 'Invalid profileFor value.' };
    }
    updates.profileFor = body.profileFor;
  }

  if (body.personal !== undefined) {
    if (!isPlainObject(body.personal)) {
      return { ok: false, message: 'personal section must be an object.' };
    }
    const base = existingUser.personal?.toObject ? existingUser.personal.toObject() : (existingUser.personal || {});
    const next = { ...base };
    const p = body.personal;

    if (p.firstName !== undefined) {
      const c = parseStringParam(p.firstName, { field: 'firstName', maxLength: 60, required: true });
      if (!c.ok) return c;
      next.firstName = c.value;
    }
    if (p.lastName !== undefined) {
      const c = parseStringParam(p.lastName, { field: 'lastName', maxLength: 60, required: true });
      if (!c.ok) return c;
      next.lastName = c.value;
    }
    if (p.gender !== undefined) {
      if (typeof p.gender !== 'string' || !ALLOWED_GENDERS.has(p.gender)) {
        return { ok: false, message: 'Invalid gender value.' };
      }
      next.gender = p.gender;
    }
    if (p.dob !== undefined) {
      const parsedDob = new Date(p.dob);
      if (Number.isNaN(parsedDob.getTime()) || parsedDob > new Date()) {
        return { ok: false, message: 'Please provide a valid date of birth.' };
      }
      next.dob = parsedDob;
    }
    if (p.maritalStatus !== undefined) {
      if (typeof p.maritalStatus !== 'string' || (p.maritalStatus !== '' && !ALLOWED_MARITAL_STATUS.has(p.maritalStatus))) {
        return { ok: false, message: 'Invalid maritalStatus value.' };
      }
      next.maritalStatus = p.maritalStatus;
    }
    if (p.heightCm !== undefined) {
      if (p.heightCm === null || p.heightCm === '') {
        next.heightCm = null;
      } else {
        const h = parseBoundedNumber(p.heightCm, { min: 90, max: 250, field: 'heightCm' });
        if (!h.ok) return h;
        if (h.value !== undefined) next.heightCm = h.value;
      }
    }
    if (p.weightKg !== undefined) {
      if (p.weightKg === null || p.weightKg === '') {
        delete next.weightKg;
      } else {
        const w = parseBoundedNumber(p.weightKg, { min: 25, max: 300, field: 'weightKg' });
        if (!w.ok) return w;
        if (w.value !== undefined) next.weightKg = w.value;
      }
    }
    if (p.motherTongue !== undefined) {
      const c = parseStringParam(p.motherTongue, { field: 'motherTongue', maxLength: 60 });
      if (!c.ok) return c;
      next.motherTongue = c.value;
    }
    if (p.aboutMe !== undefined) {
      const c = parseStringParam(p.aboutMe, { field: 'aboutMe', maxLength: 2000 });
      if (!c.ok) return c;
      next.aboutMe = c.value;
    }
    updates.personal = next;
  }

  if (body.religious !== undefined) {
    if (!isPlainObject(body.religious)) {
      return { ok: false, message: 'religious section must be an object.' };
    }
    const base = existingUser.religious?.toObject ? existingUser.religious.toObject() : (existingUser.religious || {});
    const next = { ...base };
    const r = body.religious;
    for (const [k, maxLen] of [['religion', 60], ['caste', 80], ['subCaste', 80], ['gotra', 80], ['rashi', 60], ['nakshatra', 60]]) {
      if (r[k] !== undefined) {
        const c = parseStringParam(r[k], { field: k, maxLength: maxLen, required: k === 'religion' });
        if (!c.ok) return c;
        next[k] = c.value;
      }
    }
    if (r.manglik !== undefined) {
      if (typeof r.manglik !== 'string' || (r.manglik !== '' && !ALLOWED_MANGLIK.has(r.manglik))) {
        return { ok: false, message: 'Invalid manglik value.' };
      }
      next.manglik = r.manglik;
    }
    updates.religious = next;
  }

  if (body.professional !== undefined) {
    if (!isPlainObject(body.professional)) {
      return { ok: false, message: 'professional section must be an object.' };
    }
    const base = existingUser.professional?.toObject ? existingUser.professional.toObject() : (existingUser.professional || {});
    const next = { ...base };
    const pr = body.professional;
    for (const [k, maxLen] of [['highestEducation', 100], ['educationField', 100], ['occupation', 100], ['incomeCurrency', 10]]) {
      if (pr[k] !== undefined) {
        const c = parseStringParam(pr[k], { field: k, maxLength: maxLen });
        if (!c.ok) return c;
        next[k] = c.value;
      }
    }
    if (pr.employedIn !== undefined) {
      if (typeof pr.employedIn !== 'string' || (pr.employedIn !== '' && !ALLOWED_EMPLOYED_IN.has(pr.employedIn))) {
        return { ok: false, message: 'Invalid employedIn value.' };
      }
      next.employedIn = pr.employedIn;
    }
    if (pr.annualIncome !== undefined) {
      const inc = parseBoundedNumber(pr.annualIncome, { min: 0, max: 1000000000, defaultValue: 0, field: 'annualIncome' });
      if (!inc.ok) return inc;
      next.annualIncome = inc.value;
    }
    updates.professional = next;
  }

  if (body.location !== undefined) {
    if (!isPlainObject(body.location)) {
      return { ok: false, message: 'location section must be an object.' };
    }
    const base = existingUser.location?.toObject ? existingUser.location.toObject() : (existingUser.location || {});
    const next = { ...base };
    for (const k of ['country', 'state', 'city', 'citizenship']) {
      if (body.location[k] !== undefined) {
        const c = parseStringParam(body.location[k], { field: k, maxLength: 80 });
        if (!c.ok) return c;
        next[k] = c.value;
      }
    }
    updates.location = next;
  }

  if (body.family !== undefined) {
    if (!isPlainObject(body.family)) {
      return { ok: false, message: 'family section must be an object.' };
    }
    const base = existingUser.family?.toObject ? existingUser.family.toObject() : (existingUser.family || {});
    const next = { ...base };
    const f = body.family;
    if (f.familyType !== undefined) {
      if (typeof f.familyType !== 'string' || (f.familyType !== '' && !ALLOWED_FAMILY_TYPE.has(f.familyType))) {
        return { ok: false, message: 'Invalid familyType value.' };
      }
      next.familyType = f.familyType;
    }
    if (f.familyValues !== undefined) {
      if (typeof f.familyValues !== 'string' || (f.familyValues !== '' && !ALLOWED_FAMILY_VALUES.has(f.familyValues))) {
        return { ok: false, message: 'Invalid familyValues value.' };
      }
      next.familyValues = f.familyValues;
    }
    for (const k of ['fatherStatus', 'motherStatus']) {
      if (f[k] !== undefined) {
        const c = parseStringParam(f[k], { field: k, maxLength: 120 });
        if (!c.ok) return c;
        next[k] = c.value;
      }
    }
    for (const k of ['brothersCount', 'sistersCount']) {
      if (f[k] !== undefined) {
        if (f[k] === null || f[k] === '') {
          next[k] = null;
        } else {
          const n = parseBoundedInt(f[k], { defaultValue: 0, min: 0, max: 25, field: k });
          if (!n.ok) return n;
          next[k] = n.value;
        }
      }
    }
    updates.family = next;
  }

  if (body.lifestyle !== undefined) {
    if (!isPlainObject(body.lifestyle)) {
      return { ok: false, message: 'lifestyle section must be an object.' };
    }
    const base = existingUser.lifestyle?.toObject ? existingUser.lifestyle.toObject() : (existingUser.lifestyle || {});
    const next = { ...base };
    const l = body.lifestyle;
    if (l.diet !== undefined) {
      if (typeof l.diet !== 'string' || (l.diet !== '' && !ALLOWED_DIETS.has(l.diet))) {
        return { ok: false, message: 'Invalid diet value.' };
      }
      next.diet = l.diet;
    }
    for (const k of ['smoking', 'drinking']) {
      if (l[k] !== undefined) {
        if (typeof l[k] !== 'string' || (l[k] !== '' && !ALLOWED_YES_NO_OCCASIONAL.has(l[k]))) {
          return { ok: false, message: `Invalid ${k} value.` };
        }
        next[k] = l[k];
      }
    }
    updates.lifestyle = next;
  }

  if (body.preferences !== undefined) {
    if (!isPlainObject(body.preferences)) {
      return { ok: false, message: 'preferences section must be an object.' };
    }
    const base = existingUser.preferences?.toObject ? existingUser.preferences.toObject() : (existingUser.preferences || {});
    const next = { ...base };
    const pf = body.preferences;
    if (pf.minAge !== undefined) {
      const n = parseBoundedInt(pf.minAge, { defaultValue: 21, min: 18, max: 100, field: 'minAge' });
      if (!n.ok) return n;
      next.minAge = n.value;
    }
    if (pf.maxAge !== undefined) {
      const n = parseBoundedInt(pf.maxAge, { defaultValue: 35, min: 18, max: 100, field: 'maxAge' });
      if (!n.ok) return n;
      next.maxAge = n.value;
    }
    if ((next.minAge ?? 18) > (next.maxAge ?? 100)) {
      return { ok: false, message: 'Preference minAge cannot exceed maxAge.' };
    }
    if (pf.minHeightCm !== undefined) {
      const n = parseBoundedNumber(pf.minHeightCm, { defaultValue: 150, min: 90, max: 250, field: 'minHeightCm' });
      if (!n.ok) return n;
      next.minHeightCm = n.value;
    }
    if (pf.maxHeightCm !== undefined) {
      const n = parseBoundedNumber(pf.maxHeightCm, { defaultValue: 190, min: 90, max: 250, field: 'maxHeightCm' });
      if (!n.ok) return n;
      next.maxHeightCm = n.value;
    }
    if ((next.minHeightCm ?? 90) > (next.maxHeightCm ?? 250)) {
      return { ok: false, message: 'Preference minHeightCm cannot exceed maxHeightCm.' };
    }
    if (pf.minAnnualIncome !== undefined) {
      const inc = parseBoundedNumber(pf.minAnnualIncome, { defaultValue: 0, min: 0, max: 1000000000, field: 'minAnnualIncome' });
      if (!inc.ok) return inc;
      next.minAnnualIncome = inc.value;
    }
    for (const k of ['maritalStatus', 'religions', 'castes', 'educationLevels', 'diet', 'locations']) {
      if (pf[k] !== undefined) {
        const arr = parseStringArrayField(pf[k], { field: `preferences.${k}` });
        if (!arr.ok) return arr;
        next[k] = arr.value;
      }
    }
    updates.preferences = next;
  }

  if (body.privacy !== undefined) {
    if (!isPlainObject(body.privacy)) {
      return { ok: false, message: 'privacy section must be an object.' };
    }
    const base = existingUser.privacy?.toObject ? existingUser.privacy.toObject() : (existingUser.privacy || {});
    const next = { ...base };
    if (body.privacy.photoVisibility !== undefined) {
      if (typeof body.privacy.photoVisibility !== 'string' || !ALLOWED_PHOTO_VISIBILITY.has(body.privacy.photoVisibility)) {
        return { ok: false, message: 'Invalid photoVisibility value.' };
      }
      next.photoVisibility = body.privacy.photoVisibility;
    }
    if (body.privacy.phoneVisibility !== undefined) {
      if (typeof body.privacy.phoneVisibility !== 'string' || !ALLOWED_PHONE_VISIBILITY.has(body.privacy.phoneVisibility)) {
        return { ok: false, message: 'Invalid phoneVisibility value.' };
      }
      next.phoneVisibility = body.privacy.phoneVisibility;
    }
    updates.privacy = next;
  }

  return { ok: true, updates };
};

/**
 * Search Matrimony Profiles (Tenant-scoped)
 * GET /api/users/search
 */
const searchProfiles = async (req, res) => {
  try {
    const {
      gender,
      minAge,
      maxAge,
      religion,
      caste,
      city,
      diet,
      sortBy = 'newest',
      page = 1,
      limit = 12
    } = req.query;

    const pageCheck = parseBoundedInt(page, { defaultValue: 1, min: 1, max: MAX_SEARCH_PAGE, field: 'page' });
    if (!pageCheck.ok) {
      return res.status(400).json({ success: false, code: 'INVALID_SEARCH_PARAM', message: pageCheck.message });
    }

    const limitCheck = parseBoundedInt(limit, { defaultValue: 12, min: 1, max: MAX_SEARCH_LIMIT, field: 'limit' });
    if (!limitCheck.ok) {
      return res.status(400).json({ success: false, code: 'INVALID_SEARCH_PARAM', message: limitCheck.message });
    }

    const sortCheck = parseStringParam(sortBy, { field: 'sortBy', maxLength: 30 });
    if (!sortCheck.ok || (sortCheck.value && !ALLOWED_SORTS.has(sortCheck.value))) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_SEARCH_PARAM',
        message: "sortBy must be 'newest' or 'best_match'."
      });
    }
    const cleanSortBy = sortCheck.value || 'newest';

    const genderCheck = parseStringParam(gender, { field: 'gender', maxLength: 20 });
    if (!genderCheck.ok || (genderCheck.value && !ALLOWED_GENDERS.has(genderCheck.value))) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_SEARCH_PARAM',
        message: "gender must be 'male', 'female', or 'other'."
      });
    }

    const dietCheck = parseStringParam(diet, { field: 'diet', maxLength: 30 });
    if (!dietCheck.ok || (dietCheck.value && !ALLOWED_DIETS.has(dietCheck.value))) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_SEARCH_PARAM',
        message: "diet must be 'veg', 'non_veg', 'eggetarian', or 'jain'."
      });
    }

    const minAgeCheck = parseBoundedInt(minAge, { defaultValue: null, min: 18, max: 100, field: 'minAge' });
    if (!minAgeCheck.ok) {
      return res.status(400).json({ success: false, code: 'INVALID_SEARCH_PARAM', message: minAgeCheck.message });
    }
    const maxAgeCheck = parseBoundedInt(maxAge, { defaultValue: null, min: 18, max: 100, field: 'maxAge' });
    if (!maxAgeCheck.ok) {
      return res.status(400).json({ success: false, code: 'INVALID_SEARCH_PARAM', message: maxAgeCheck.message });
    }
    if (minAgeCheck.value !== null && maxAgeCheck.value !== null && minAgeCheck.value > maxAgeCheck.value) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_SEARCH_PARAM',
        message: 'minAge cannot be greater than maxAge.'
      });
    }

    const religionCheck = parseStringParam(religion, { field: 'religion', maxLength: 60 });
    if (!religionCheck.ok) {
      return res.status(400).json({ success: false, code: 'INVALID_SEARCH_PARAM', message: religionCheck.message });
    }
    const casteCheck = parseStringParam(caste, { field: 'caste', maxLength: 60 });
    if (!casteCheck.ok) {
      return res.status(400).json({ success: false, code: 'INVALID_SEARCH_PARAM', message: casteCheck.message });
    }
    const cityCheck = parseStringParam(city, { field: 'city', maxLength: 60 });
    if (!cityCheck.ok) {
      return res.status(400).json({ success: false, code: 'INVALID_SEARCH_PARAM', message: cityCheck.message });
    }

    const query = {
      tenantId: req.tenantId,
      role: 'member',
      status: 'active',
      isDeleted: { $ne: true },
      deletedAt: null
    };

    // If authenticated user is searching, exclude self + blocked profiles and default to opposite gender
    if (req.user) {
      const myBlocked = (req.user.blockedProfiles || []).map(String);
      query._id = { $nin: [req.user._id, ...myBlocked] };
      query.blockedProfiles = { $ne: req.user._id };
      if (!genderCheck.value && ['male', 'female'].includes(req.user.personal?.gender)) {
        query['personal.gender'] = req.user.personal.gender === 'male' ? 'female' : 'male';
      }
    }

    if (genderCheck.value) {
      query['personal.gender'] = genderCheck.value;
    }

    // Age filtering via Date of Birth calculation
    if (minAgeCheck.value !== null || maxAgeCheck.value !== null) {
      const today = new Date();
      query['personal.dob'] = {};
      if (maxAgeCheck.value !== null) {
        const minDob = new Date(today.getFullYear() - maxAgeCheck.value - 1, today.getMonth(), today.getDate());
        query['personal.dob'].$gte = minDob;
      }
      if (minAgeCheck.value !== null) {
        const maxDob = new Date(today.getFullYear() - minAgeCheck.value, today.getMonth(), today.getDate());
        query['personal.dob'].$lte = maxDob;
      }
    }

    if (religionCheck.value) {
      query['religious.religion'] = new RegExp(`^${escapeRegex(religionCheck.value)}$`, 'i');
    }

    if (casteCheck.value) {
      query['religious.caste'] = new RegExp(escapeRegex(casteCheck.value), 'i');
    }

    if (cityCheck.value) {
      query['location.city'] = new RegExp(escapeRegex(cityCheck.value), 'i');
    }

    if (dietCheck.value) {
      query['lifestyle.diet'] = dietCheck.value;
    }

    const pageNum = pageCheck.value;
    const limitNum = limitCheck.value;
    const skip = (pageNum - 1) * limitNum;
    const shouldSortByMatch = cleanSortBy === 'best_match' && Boolean(req.user);

    const selectFields = 'personal religious professional location lifestyle photos privacy verification membership createdAt';
    let pageProfiles = [];
    let total = 0;
    const scoreMap = new Map();

    if (shouldSortByMatch) {
      // Bound compatibility scoring pool so best_match never loads unbounded records
      const candidates = await User.find(query)
        .select(selectFields)
        .sort({ 'verification.verificationBadge': -1, createdAt: -1 })
        .limit(BEST_MATCH_MAX_CANDIDATES)
        .lean();

      const scored = candidates.map((candidate) => {
        const comp = computeCompatibility(req.user, candidate);
        scoreMap.set(String(candidate._id), comp);
        return { candidate, score: comp?.score || 0 };
      });

      scored.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return new Date(b.candidate.createdAt || 0) - new Date(a.candidate.createdAt || 0);
      });

      total = scored.length;
      pageProfiles = scored.slice(skip, skip + limitNum).map((item) => item.candidate);
    } else {
      const [docs, count] = await Promise.all([
        User.find(query)
          .select(selectFields)
          .sort({ createdAt: -1 })
          .skip(skip)
          .limit(limitNum)
          .lean(),
        User.countDocuments(query)
      ]);
      pageProfiles = docs;
      total = count;
    }

    // Map existing interests for authenticated user strictly for returned page profiles
    const connectionMap = new Map();
    if (req.user && pageProfiles.length > 0) {
      const profileIds = pageProfiles.map((p) => p._id);
      const interests = await Interest.find({
        tenantId: req.tenantId,
        $or: [
          { senderId: req.user._id, receiverId: { $in: profileIds } },
          { senderId: { $in: profileIds }, receiverId: req.user._id }
        ]
      });

      for (const item of interests) {
        const isSender = item.senderId.toString() === req.user._id.toString();
        const otherId = isSender ? item.receiverId.toString() : item.senderId.toString();
        connectionMap.set(otherId, {
          id: item._id,
          direction: isSender ? 'sent' : 'received',
          status: item.status
        });
      }
    }

    const shortlistedSet = new Set((req.user?.shortlistedProfiles || []).map(String));
    const unlockedSet = new Set((req.user?.membership?.unlockedProfiles || []).map(String));

    // Apply privacy masking, attach precomputed or page compatibility, and relationship flags
    const enrichedProfiles = pageProfiles.map((rawObj) => {
      const idStr = String(rawObj._id);
      const connection = connectionMap.get(idStr) || null;
      const masked = applyProfilePrivacy(rawObj, {
        viewer: req.user,
        connection,
        isUnlocked: unlockedSet.has(idStr),
        maskContact: false
      });

      if (req.user) {
        masked.compatibility = scoreMap.get(idStr) || computeCompatibility(req.user, masked);
      }

      return {
        ...masked,
        connection,
        isShortlisted: shortlistedSet.has(idStr)
      };
    });

    res.json({
      success: true,
      total,
      page: pageNum,
      limit: limitNum,
      totalPages: Math.ceil(total / limitNum),
      profiles: enrichedProfiles
    });
  } catch (error) {
    return handleControllerError(res, error, 'SearchProfiles');
  }
};

/**
 * Get Profile Details with Privacy & Paywall Gates
 * GET /api/users/:id
 */
const getProfileById = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_IDENTIFIER',
        message: 'Invalid profile ID.'
      });
    }

    const profile = await User.findOne({
      _id: req.params.id,
      tenantId: req.tenantId,
      role: 'member',
      status: 'active',
      isDeleted: { $ne: true },
      deletedAt: null
    }).select('-passwordHash');

    if (!profile) {
      return res.status(404).json({ success: false, message: 'Matrimony profile not found.' });
    }

    const result = profile.toObject();

    // Check connection status & whether contact / photos should be unlocked
    let connection = null;
    if (req.user) {
      const existingInterest = await Interest.findOne({
        tenantId: req.tenantId,
        $or: [
          { senderId: req.user._id, receiverId: profile._id },
          { senderId: profile._id, receiverId: req.user._id }
        ]
      });

      if (existingInterest) {
        const isSender = existingInterest.senderId.toString() === req.user._id.toString();
        connection = {
          id: existingInterest._id,
          direction: isSender ? 'sent' : 'received',
          status: existingInterest.status
        };
      }
    }

    const isUnlocked = Boolean(
      req.user &&
      (req.user.membership?.unlockedProfiles || []).map(String).includes(profile._id.toString())
    );

    const maskedResult = applyProfilePrivacy(result, {
      viewer: req.user,
      connection,
      isUnlocked,
      maskContact: true
    });

    maskedResult.connection = connection;
    maskedResult.viewerContactsRemaining = req.user?.membership?.contactsRemaining || 0;
    maskedResult.viewerPlanType = req.user?.membership?.planType || 'free';
    maskedResult.isShortlisted = Boolean(
      req.user && (req.user.shortlistedProfiles || []).map(String).includes(profile._id.toString())
    );
    maskedResult.isBlocked = Boolean(
      req.user && (req.user.blockedProfiles || []).map(String).includes(profile._id.toString())
    );
    if (req.user && req.user._id.toString() !== profile._id.toString()) {
      maskedResult.compatibility = computeCompatibility(req.user, result);
    }

    res.json({
      success: true,
      profile: maskedResult
    });
  } catch (error) {
    return handleControllerError(res, error, 'GetProfileById');
  }
};

/**
 * Update Profile Details
 * PUT /api/users/profile
 */
const updateProfile = async (req, res) => {
  try {
    const sanitized = sanitizeProfileUpdates(req.body, req.user);
    if (!sanitized.ok) {
      return res.status(400).json({
        success: false,
        code: 'VALIDATION_ERROR',
        message: sanitized.message
      });
    }
    const updates = sanitized.updates;

    let removedPhotos = [];
    if (req.body.photos !== undefined) {
      if (!Array.isArray(req.body.photos)) {
        return res.status(400).json({ success: false, message: 'photos must be an array.' });
      }
      if (req.body.photos.length > 10) {
        return res.status(400).json({ success: false, message: 'At most 10 profile photos are supported.' });
      }
      const existingPhotoMap = new Map(
        (req.user.photos || []).map((p) => [
          String(p.url || ''),
          p.toObject ? p.toObject() : { ...p }
        ])
      );
      const sanitizedPhotos = [];

      for (const item of req.body.photos) {
        const rawUrl = String(item?.url || '').trim();
        if (!rawUrl) continue;

        let localSubPath = null;
        if (rawUrl.startsWith('/uploads/') || rawUrl.startsWith('uploads/')) {
          localSubPath = '/' + rawUrl.replace(/^\/?uploads\/?/, '');
        } else if (rawUrl.startsWith('/api/files/') || rawUrl.startsWith('api/files/')) {
          localSubPath = '/' + rawUrl.replace(/^\/?api\/files\/?/, '');
        } else if (/^https?:\/\//i.test(rawUrl)) {
          try {
            const parsedUrl = new URL(rawUrl);
            if (parsedUrl.pathname.startsWith('/uploads/')) {
              localSubPath = parsedUrl.pathname.slice('/uploads'.length);
            } else if (parsedUrl.pathname.startsWith('/api/files/')) {
              localSubPath = parsedUrl.pathname.slice('/api/files'.length);
            }
          } catch {
            return res.status(400).json({ success: false, message: 'Invalid photo URL format.' });
          }
        } else {
          return res.status(400).json({
            success: false,
            message: 'Invalid photo URL. Use an uploaded /uploads/ path or valid http(s) URL.'
          });
        }

        if (localSubPath !== null) {
          const parsedUpload = parseUploadPath(localSubPath, rawUrl);
          if (!parsedUpload.valid || parsedUpload.folder !== 'photos') {
            return res.status(403).json({
              success: false,
              message: 'Forbidden: Local photo URL must reference a valid profile photo upload.'
            });
          }
          if (String(parsedUpload.tenantId) !== String(req.tenantId)) {
            return res.status(403).json({
              success: false,
              message: 'Forbidden: Cross-tenant photo URLs are not allowed.'
            });
          }
          const existingEntry = existingPhotoMap.get(parsedUpload.canonicalUrl);
          const isAlreadyOwned = Boolean(existingEntry);
          const matchesUserPrefix = parsedUpload.filename.startsWith(`${req.user._id}_`);
          if (!isAlreadyOwned && !matchesUserPrefix) {
            return res.status(403).json({
              success: false,
              message: 'Forbidden: You can only attach your own uploaded photos.'
            });
          }
          sanitizedPhotos.push({
            url: parsedUpload.canonicalUrl,
            isProfilePicture: Boolean(item?.isProfilePicture),
            isApproved: isAlreadyOwned ? existingEntry.isApproved !== false : true,
            storageProvider: existingEntry?.storageProvider || 'local',
            storageKey: existingEntry?.storageKey || '',
            storageResourceType: existingEntry?.storageResourceType || 'image',
            storageFormat: existingEntry?.storageFormat || ''
          });
        } else {
          sanitizedPhotos.push({
            url: rawUrl,
            isProfilePicture: Boolean(item?.isProfilePicture),
            isApproved: true,
            storageProvider: 'external',
            storageKey: '',
            storageResourceType: 'image',
            storageFormat: ''
          });
        }
      }

      const nextUrls = new Set(sanitizedPhotos.map((p) => String(p.url || '')));
      removedPhotos = (req.user.photos || []).filter((p) => p?.url && !nextUrls.has(String(p.url)));
      updates.photos = sanitizedPhotos;
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'No valid profile fields provided to update.'
      });
    }

    const updatedUser = await User.findByIdAndUpdate(
      req.user._id,
      { $set: updates },
      { new: true, runValidators: true }
    ).select('-passwordHash');

    for (const removed of removedPhotos) {
      await deleteStoredFileIfUnreferenced({
        fileUrl: removed.url,
        storageMeta: removed
      }).catch(() => {});
    }

    res.json({
      success: true,
      message: 'Profile updated successfully.',
      user: updatedUser
    });
  } catch (error) {
    return handleControllerError(res, error, 'UpdateProfile');
  }
};

/**
 * Unlock a Profile's Contact Details using 1 Membership Credit
 * POST /api/users/:id/unlock-contact
 */
const unlockContact = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_IDENTIFIER',
        message: 'Invalid profile ID.'
      });
    }

    const profile = await User.findOne({
      _id: req.params.id,
      tenantId: req.tenantId,
      role: 'member',
      status: 'active',
      isDeleted: { $ne: true },
      deletedAt: null
    }).select('phone email privacy');

    if (!profile) {
      return res.status(404).json({ success: false, message: 'Matrimony profile not found.' });
    }

    const alreadyUnlocked = (req.user.membership?.unlockedProfiles || [])
      .map(String)
      .includes(String(profile._id));

    const accepted = await Interest.findOne({
      tenantId: req.tenantId,
      status: 'accepted',
      $or: [
        { senderId: req.user._id, receiverId: profile._id },
        { senderId: profile._id, receiverId: req.user._id }
      ]
    }).select('_id');

    const isSelf = String(req.user._id) === String(profile._id);
    const phoneVisibility = profile.privacy?.phoneVisibility || 'premium_only';

    if (isSelf || alreadyUnlocked || accepted || phoneVisibility === 'all_members') {
      return res.json({
        success: true,
        alreadyUnlocked: true,
        phone: profile.phone,
        email: profile.email,
        contactsRemaining: req.user.membership?.contactsRemaining || 0
      });
    }

    if (phoneVisibility === 'accepted_interests_only') {
      return res.status(403).json({
        success: false,
        message: 'This member shares contact details only after accepting your interest request.'
      });
    }

    // Atomically deduct 1 credit and record profile ID
    const updatedViewer = await User.findOneAndUpdate(
      {
        _id: req.user._id,
        tenantId: req.tenantId,
        'membership.contactsRemaining': { $gt: 0 }
      },
      {
        $inc: { 'membership.contactsRemaining': -1 },
        $addToSet: { 'membership.unlockedProfiles': profile._id }
      },
      { new: true }
    );

    if (!updatedViewer) {
      return res.status(402).json({
        success: false,
        message: 'No contact credits remaining. Please upgrade your membership plan.'
      });
    }

    await recordUsageEvent({
      tenantId: req.tenantId,
      eventType: 'contact_unlocked',
      quantity: 1,
      unit: 'credits',
      referenceId: `unlock:${req.user._id}:${profile._id}`,
      actorUserId: req.user._id,
      metadata: { targetProfileId: String(profile._id) }
    });

    res.json({
      success: true,
      message: 'Contact unlocked successfully!',
      phone: profile.phone,
      email: profile.email,
      contactsRemaining: updatedViewer.membership.contactsRemaining
    });
  } catch (error) {
    return handleControllerError(res, error, 'UnlockContact');
  }
};

/**
 * Idempotently mark a Payment as paid and credit user's membership & contacts
 */
const fulfillMembershipPayment = async (app, paymentId, paymentMeta = {}) => {
  const paidAt = new Date();
  const receiptNumber = `RCPT-${paidAt.getFullYear()}${String(paidAt.getMonth() + 1).padStart(2, '0')}-${String(
    paymentId
  )
    .slice(-6)
    .toUpperCase()}`;

  const updateFields = {
    status: 'paid',
    paidAt,
    receiptNumber
  };
  if (paymentMeta.gatewayPaymentId) {
    updateFields.gatewayPaymentId = paymentMeta.gatewayPaymentId;
    updateFields.transactionRef = paymentMeta.gatewayPaymentId;
  }
  if (paymentMeta.provider) {
    updateFields.provider = paymentMeta.provider;
  }

  // Atomic check ensures duplicate verify/webhook callbacks or refunded records never double-credit contacts
  const updatedPayment = await Payment.findOneAndUpdate(
    { _id: paymentId, status: { $nin: ['paid', 'refunded'] } },
    { $set: updateFields },
    { new: true }
  );

  if (!updatedPayment) {
    const existing = await Payment.findById(paymentId);
    const currentUser = existing ? await User.findById(existing.userId).select('-passwordHash') : null;
    return { alreadyProcessed: true, payment: existing, user: currentUser };
  }

  const userDoc = await User.findById(updatedPayment.userId).select('membership');
  const now = new Date();
  const baseDate =
    userDoc?.membership?.expiresAt && new Date(userDoc.membership.expiresAt) > now
      ? new Date(userDoc.membership.expiresAt)
      : now;
  const newExpiry = new Date(baseDate.getTime() + updatedPayment.durationDays * 24 * 60 * 60 * 1000);

  const updatedUser = await User.findByIdAndUpdate(
    updatedPayment.userId,
    {
      $set: {
        'membership.planType': updatedPayment.planType,
        'membership.expiresAt': newExpiry
      },
      $inc: {
        'membership.contactsRemaining': updatedPayment.contactCreditsAdded
      }
    },
    { new: true }
  ).select('-passwordHash');

  if (app) {
    await createAndEmitNotification(app, {
      tenantId: updatedPayment.tenantId,
      userId: updatedPayment.userId,
      type: 'membership_upgraded',
      title: `${updatedPayment.planName} Membership Active`,
      message: `${updatedPayment.contactCreditsAdded} verified contact unlock credits were added (Receipt ${updatedPayment.receiptNumber}).`,
      link: '/plans'
    });
  }

  await recordUsageEvent({
    tenantId: updatedPayment.tenantId,
    eventType: 'b2c_membership_paid',
    quantity: updatedPayment.amount,
    unit: updatedPayment.currency || 'INR',
    referenceId: `payment:${updatedPayment._id}`,
    actorUserId: updatedPayment.userId,
    metadata: {
      planType: updatedPayment.planType,
      creditsAdded: updatedPayment.contactCreditsAdded,
      receiptNumber: updatedPayment.receiptNumber
    },
    occurredAt: updatedPayment.paidAt || now
  });

  if (updatedUser?.email) {
    const portalDoc = await Tenant.findById(updatedPayment.tenantId)
      .select('name branding.colors.primary')
      .lean()
      .catch(() => null);
    const portalName = portalDoc?.name || 'Matrimony Portal';
    const receiptTemplate = buildPaymentReceiptEmail({
      portalName,
      primaryColor: portalDoc?.branding?.colors?.primary,
      recipientName: updatedUser.personal?.firstName || 'Member',
      subject: `Payment Receipt ${updatedPayment.receiptNumber} — ${updatedPayment.planName}`,
      heading: `${updatedPayment.planName} Membership Receipt`,
      intro: `Thank you for upgrading to ${updatedPayment.planName} on ${portalName}.`,
      detailRows: [
        { label: 'Plan', value: updatedPayment.planName },
        { label: 'Amount Paid', value: `${updatedPayment.currency} ${updatedPayment.amount}` },
        { label: 'Contact Credits Added', value: String(updatedPayment.contactCreditsAdded) },
        { label: 'Receipt #', value: updatedPayment.receiptNumber },
        { label: 'Transaction Ref', value: updatedPayment.transactionRef }
      ]
    });
    sendEmail({
      to: updatedUser.email,
      brandName: portalName,
      subject: receiptTemplate.subject,
      text: receiptTemplate.text,
      html: receiptTemplate.html
    }).catch((err) => console.error('[Receipt Email Error]:', err.code || err.message));
  }

  return { alreadyProcessed: false, payment: updatedPayment, user: updatedUser };
};

/**
 * Create a Payment Gateway Order (Razorpay / Stripe / Sandbox)
 * POST /api/users/membership/create-order
 */
const createMembershipOrder = async (req, res) => {
  try {
    if (req.user.status !== 'active') {
      return res.status(403).json({ success: false, message: 'Your account is not active.' });
    }

    const { planType, provider: requestedProvider } = req.body;
    const plans = resolveMembershipPlans(req.tenant);
    const chosenPlan = plans.find((p) => p.planType === planType);

    if (!chosenPlan || Number(chosenPlan.price) <= 0 || Number(chosenPlan.contactLimit) <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid membership plan selected.' });
    }

    const configuredProvider = req.tenant?.config?.paymentGateway?.provider;
    const chosenProvider =
      requestedProvider ||
      (['razorpay', 'stripe'].includes(configuredProvider) ? configuredProvider : 'demo_checkout');

    if (!['demo_checkout', 'razorpay', 'stripe'].includes(chosenProvider)) {
      return res.status(400).json({ success: false, message: 'Unsupported payment provider.' });
    }

    const currency = (req.tenant?.config?.currency || 'INR').toUpperCase();
    const clientBase = (req.headers.origin || process.env.CLIENT_URL || 'http://localhost:3000').replace(/\/$/, '');
    const plansPageBase = `${clientBase}/tenant/${req.tenant.subdomain}/plans`;
    const draftReceipt = `RCPT-${Date.now().toString(36).toUpperCase()}`;

    const gatewayOrder = await createGatewayOrder({
      provider: chosenProvider,
      amount: chosenPlan.price,
      currency,
      receipt: draftReceipt,
      notes: {
        billingScope: 'b2c_member',
        tenantId: req.tenantId.toString(),
        subdomain: req.tenant.subdomain,
        userId: req.user._id.toString(),
        planType: chosenPlan.planType,
        planName: chosenPlan.name
      },
      successUrl: `${plansPageBase}?payment_status=success&session_id={CHECKOUT_SESSION_ID}&provider=stripe`,
      cancelUrl: `${plansPageBase}?payment_status=canceled`
    });

    const payment = await Payment.create({
      tenantId: req.tenantId,
      userId: req.user._id,
      billingScope: 'b2c_member',
      planType: chosenPlan.planType,
      planName: chosenPlan.name,
      amount: chosenPlan.price,
      currency,
      contactCreditsAdded: chosenPlan.contactLimit,
      durationDays: chosenPlan.durationDays,
      provider: chosenProvider,
      gatewayMode: gatewayOrder.mode,
      gatewayOrderId: gatewayOrder.orderId,
      transactionRef: gatewayOrder.orderId,
      receiptNumber: draftReceipt,
      status: 'created'
    });

    const allowSandboxConfirm =
      gatewayOrder.mode === 'sandbox' && process.env.NODE_ENV !== 'production';

    res.status(201).json({
      success: true,
      order: {
        paymentRecordId: payment._id,
        orderId: gatewayOrder.orderId,
        amount: chosenPlan.price,
        currency,
        provider: chosenProvider,
        mode: gatewayOrder.mode,
        keyId: gatewayOrder.keyId,
        checkoutUrl: gatewayOrder.checkoutUrl,
        sandboxConfirmToken: allowSandboxConfirm
          ? signSandboxConfirmToken(gatewayOrder.orderId, req.user._id)
          : undefined,
        plan: chosenPlan
      }
    });
  } catch (error) {
    return handleControllerError(res, error, 'CreateMembershipOrder');
  }
};

/**
 * Verify Gateway Payment Signature or Stripe Session & Fulfill Plan
 * POST /api/users/membership/verify-payment
 */
const verifyMembershipPayment = async (req, res) => {
  try {
    if (req.user.status !== 'active') {
      return res.status(403).json({ success: false, message: 'Your account is not active.' });
    }

    const {
      orderId,
      paymentId,
      signature,
      sandboxConfirmToken,
      planType: bodyPlanType,
      amount: bodyAmount,
      currency: bodyCurrency,
      provider: bodyProvider,
      contactCreditsAdded: bodyCredits
    } = req.body;

    if (!orderId) {
      return res.status(400).json({ success: false, message: 'orderId is required.' });
    }

    const payment = await Payment.findOne({
      tenantId: req.tenantId,
      userId: req.user._id,
      billingScope: { $ne: 'b2b_saas' },
      gatewayOrderId: orderId
    });

    if (!payment) {
      return res.status(404).json({ success: false, message: 'Order record not found.' });
    }

    // Reject any attempt to manipulate plan, amount, currency, provider, or credit counts
    if (bodyPlanType !== undefined && bodyPlanType !== payment.planType) {
      return res.status(400).json({ success: false, message: 'Plan mismatch for this payment order.' });
    }
    if (bodyAmount !== undefined && Number(bodyAmount) !== Number(payment.amount)) {
      return res.status(400).json({ success: false, message: 'Payment amount mismatch for this order.' });
    }
    if (bodyCurrency !== undefined && String(bodyCurrency).toUpperCase() !== String(payment.currency).toUpperCase()) {
      return res.status(400).json({ success: false, message: 'Payment currency mismatch for this order.' });
    }
    if (bodyProvider !== undefined && bodyProvider !== payment.provider) {
      return res.status(400).json({ success: false, message: 'Payment provider mismatch for this order.' });
    }
    if (bodyCredits !== undefined && Number(bodyCredits) !== Number(payment.contactCreditsAdded)) {
      return res.status(400).json({ success: false, message: 'Credit count mismatch for this order.' });
    }

    if (payment.status === 'paid') {
      const currentUser = await User.findById(req.user._id).select('-passwordHash');
      return res.json({
        success: true,
        alreadyProcessed: true,
        message: 'Payment already verified and membership credited.',
        payment,
        user: currentUser
      });
    }

    if (payment.status === 'refunded') {
      return res.status(409).json({
        success: false,
        code: 'PAYMENT_REFUNDED',
        message: 'This payment was refunded and cannot be verified or credited.'
      });
    }

    const authCheck = await verifyGatewayAuthorization({
      payment,
      userId: req.user._id,
      paymentId,
      signature,
      sandboxConfirmToken
    });
    if (!authCheck.valid) {
      return res.status(400).json({ success: false, message: authCheck.error });
    }

    // Reject reuse of a gatewayPaymentId that was already consumed by a different order
    const duplicateGatewayPayment = await Payment.findOne({
      gatewayPaymentId: authCheck.paymentId,
      _id: { $ne: payment._id }
    }).select('_id');
    if (duplicateGatewayPayment) {
      return res.status(409).json({
        success: false,
        message: 'This payment reference has already been used for another order.'
      });
    }

    const result = await fulfillMembershipPayment(req.app, payment._id, {
      gatewayPaymentId: authCheck.paymentId
    });

    res.json({
      success: true,
      alreadyProcessed: result.alreadyProcessed,
      message: result.alreadyProcessed
        ? 'Payment already verified and membership credited.'
        : `Upgraded to ${result.payment.planName} Plan! ${result.payment.contactCreditsAdded} contact credits added.`,
      payment: result.payment,
      user: result.user
    });
  } catch (error) {
    return handleControllerError(res, error, 'VerifyMembershipPayment');
  }
};

/**
 * List Authenticated Member Billing History & Invoices
 * GET /api/users/membership/payments
 */
const getMyPayments = async (req, res) => {
  try {
    const payments = await Payment.find({
      tenantId: req.tenantId,
      userId: req.user._id,
      billingScope: { $ne: 'b2b_saas' }
    })
      .sort({ createdAt: -1 })
      .lean();

    res.json({
      success: true,
      total: payments.length,
      payments
    });
  } catch (error) {
    return handleControllerError(res, error, 'GetMyPayments');
  }
};

/**
 * Disabled Direct Unverified Checkout Endpoint (410 Gone)
 * POST /api/users/membership/checkout
 */
const checkoutMembership = async (req, res) => {
  return res.status(410).json({
    success: false,
    message:
      'Direct unverified membership checkout is disabled. Please create a payment order via /api/users/membership/create-order and verify via /api/users/membership/verify-payment.'
  });
};

/**
 * Upload Profile Photo (Multipart)
 * POST /api/users/upload-photo
 */
const uploadProfilePhoto = async (req, res) => {
  try {
    if (!req.file || !Buffer.isBuffer(req.file.buffer)) {
      return res.status(400).json({ success: false, message: 'Please select an image file to upload.' });
    }

    const uploaded = await uploadBuffer({
      buffer: req.file.buffer,
      tenantId: req.tenantId,
      folder: 'photos',
      filename: req.file.filename,
      mimeType: req.file.validatedMimeType || req.file.mimetype
    });

    const replaceExisting =
      String(req.body?.replaceExisting || '').trim().toLowerCase() === 'true' ||
      req.body?.replaceExisting === true;

    const currentPhotos = (req.user.photos || []).map((p) => (p.toObject ? p.toObject() : { ...p }));
    const existingPhotos = replaceExisting
      ? []
      : currentPhotos.map((p) => ({
          ...p,
          isProfilePicture: false
        }));

    const newPhotoEntry = {
      url: uploaded.url,
      isProfilePicture: true,
      isApproved: true,
      storageProvider: uploaded.storageProvider,
      storageKey: uploaded.storageKey,
      storageResourceType: uploaded.storageResourceType,
      storageFormat: uploaded.storageFormat
    };

    const combinedPhotos = [newPhotoEntry, ...existingPhotos];
    const keptPhotos = combinedPhotos.slice(0, 10);
    const removedPhotos = replaceExisting ? currentPhotos : combinedPhotos.slice(10);

    let updatedUser;
    try {
      updatedUser = await User.findByIdAndUpdate(
        req.user._id,
        { $set: { photos: keptPhotos } },
        { new: true, runValidators: true }
      ).select('-passwordHash');
      if (!updatedUser) {
        throw new Error('User record not found while updating profile photo.');
      }
    } catch (dbErr) {
      await deleteStoredFile({ fileUrl: uploaded.url, storageMeta: uploaded }).catch(() => {});
      throw dbErr;
    }

    for (const removed of removedPhotos) {
      if (removed?.url && removed.url !== uploaded.url) {
        await deleteStoredFileIfUnreferenced({
          fileUrl: removed.url,
          storageMeta: removed
        }).catch(() => {});
      }
    }

    await recordUsageEvent({
      tenantId: req.tenantId,
      eventType: 'photo_uploaded',
      quantity: 1,
      unit: 'count',
      referenceId: `photo:${req.user._id}:${req.file.filename}`,
      actorUserId: req.user._id,
      metadata: { filename: req.file.filename, storageProvider: uploaded.storageProvider }
    });

    res.json({
      success: true,
      message: 'Profile photo uploaded successfully!',
      photoUrl: uploaded.url,
      storageProvider: uploaded.storageProvider,
      user: updatedUser
    });
  } catch (error) {
    return handleControllerError(res, error, 'UploadProfilePhoto');
  }
};

/**
 * Delete an Owned Profile Photo
 * DELETE /api/users/photos
 */
const deleteProfilePhoto = async (req, res) => {
  try {
    const urlCheck = parseStringParam(req.body?.url || req.query?.url, {
      field: 'url',
      required: true,
      maxLength: 500
    });
    if (!urlCheck.ok) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: urlCheck.message });
    }

    const targetUrl = urlCheck.value;
    const currentPhotos = (req.user.photos || []).map((p) => (p.toObject ? p.toObject() : { ...p }));
    const targetIndex = currentPhotos.findIndex((p) => String(p.url || '') === targetUrl);

    if (targetIndex === -1) {
      return res.status(404).json({ success: false, message: 'Photo not found on your profile.' });
    }

    const [removedPhoto] = currentPhotos.splice(targetIndex, 1);
    if (currentPhotos.length > 0 && !currentPhotos.some((p) => p.isProfilePicture)) {
      currentPhotos[0].isProfilePicture = true;
    }

    const updatedUser = await User.findByIdAndUpdate(
      req.user._id,
      { $set: { photos: currentPhotos } },
      { new: true, runValidators: true }
    ).select('-passwordHash');

    await deleteStoredFileIfUnreferenced({
      fileUrl: removedPhoto.url,
      storageMeta: removedPhoto
    }).catch(() => {});

    return res.json({
      success: true,
      message: 'Profile photo deleted.',
      user: updatedUser
    });
  } catch (error) {
    return handleControllerError(res, error, 'DeleteProfilePhoto');
  }
};

/**
 * Upload Government ID Document for KYC Verification
 * POST /api/users/upload-kyc
 */
const uploadKycDocument = async (req, res) => {
  try {
    if (!req.file || !Buffer.isBuffer(req.file.buffer)) {
      return res.status(400).json({ success: false, message: 'Please attach a valid ID proof image or PDF.' });
    }

    const idTypeCheck = parseStringParam(req.body?.idType, { field: 'idType', maxLength: 80 });
    if (!idTypeCheck.ok) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: idTypeCheck.message });
    }

    const previousDocUrl = req.user.verification?.idDocumentUrl || '';
    const previousDocStorage = req.user.verification?.idDocumentStorage || null;
    const idType = idTypeCheck.value || 'Government ID';

    const uploaded = await uploadBuffer({
      buffer: req.file.buffer,
      tenantId: req.tenantId,
      folder: 'kyc',
      filename: req.file.filename,
      mimeType: req.file.validatedMimeType || req.file.mimetype
    });

    let updatedUser;
    try {
      updatedUser = await User.findByIdAndUpdate(
        req.user._id,
        {
          $set: {
            'verification.idType': idType,
            'verification.idDocumentUrl': uploaded.url,
            'verification.idDocumentStorage': {
              storageProvider: uploaded.storageProvider,
              storageKey: uploaded.storageKey,
              storageResourceType: uploaded.storageResourceType,
              storageFormat: uploaded.storageFormat
            },
            'verification.kycStatus': 'pending',
            'verification.kycNotes': ''
          }
        },
        { new: true, runValidators: true }
      ).select('-passwordHash');
      if (!updatedUser) {
        throw new Error('User record not found while updating KYC document.');
      }
    } catch (dbErr) {
      await deleteStoredFile({ fileUrl: uploaded.url, storageMeta: uploaded }).catch(() => {});
      throw dbErr;
    }

    if (previousDocUrl && previousDocUrl !== uploaded.url) {
      await deleteStoredFileIfUnreferenced({
        fileUrl: previousDocUrl,
        storageMeta: previousDocStorage
      }).catch(() => {});
    }

    await recordUsageEvent({
      tenantId: req.tenantId,
      eventType: 'kyc_submitted',
      quantity: 1,
      unit: 'count',
      referenceId: `kyc:${req.user._id}:${req.file.filename}`,
      actorUserId: req.user._id,
      metadata: { idType, filename: req.file.filename, storageProvider: uploaded.storageProvider }
    });

    res.json({
      success: true,
      message: 'KYC document submitted for Agency Admin review.',
      idDocumentUrl: uploaded.url,
      storageProvider: uploaded.storageProvider,
      user: updatedUser
    });
  } catch (error) {
    return handleControllerError(res, error, 'UploadKycDocument');
  }
};

/**
 * Toggle Shortlist / Bookmark on a Profile
 * POST /api/users/:id/shortlist
 */
const toggleShortlist = async (req, res) => {
  try {
    const targetId = req.params.id;
    if (!isValidObjectId(targetId)) {
      return res.status(400).json({ success: false, code: 'INVALID_IDENTIFIER', message: 'Invalid profile ID.' });
    }
    if (String(targetId) === String(req.user._id)) {
      return res.status(400).json({ success: false, message: 'Cannot shortlist your own profile.' });
    }

    const target = await User.findOne({ _id: targetId, tenantId: req.tenantId, role: 'member' }).select('_id');
    if (!target) {
      return res.status(404).json({ success: false, message: 'Profile not found.' });
    }

    const currentList = (req.user.shortlistedProfiles || []).map(String);
    const already = currentList.includes(String(targetId));

    const updateOp = already
      ? { $pull: { shortlistedProfiles: target._id } }
      : { $addToSet: { shortlistedProfiles: target._id } };

    const updated = await User.findByIdAndUpdate(req.user._id, updateOp, { new: true }).select('shortlistedProfiles');

    res.json({
      success: true,
      shortlisted: !already,
      message: !already ? 'Added to your shortlist!' : 'Removed from shortlist.',
      shortlistedProfiles: updated.shortlistedProfiles
    });
  } catch (error) {
    return handleControllerError(res, error, 'ToggleShortlist');
  }
};

/**
 * List Shortlisted Profiles
 * GET /api/users/shortlisted
 */
const getShortlistedProfiles = async (req, res) => {
  try {
    const ids = req.user.shortlistedProfiles || [];
    const profiles = ids.length
      ? await User.find({
          _id: { $in: ids },
          tenantId: req.tenantId,
          status: 'active',
          blockedProfiles: { $ne: req.user._id }
        })
          .select('personal religious professional location lifestyle photos privacy verification membership')
          .lean()
      : [];

    const unlockedSet = new Set((req.user?.membership?.unlockedProfiles || []).map(String));
    const connectionMap = new Map();
    if (profiles.length > 0) {
      const interests = await Interest.find({
        tenantId: req.tenantId,
        $or: [
          { senderId: req.user._id, receiverId: { $in: profiles.map((p) => p._id) } },
          { senderId: { $in: profiles.map((p) => p._id) }, receiverId: req.user._id }
        ]
      });
      for (const item of interests) {
        const isSender = String(item.senderId) === String(req.user._id);
        const otherId = isSender ? String(item.receiverId) : String(item.senderId);
        connectionMap.set(otherId, { status: item.status });
      }
    }

    const enriched = profiles.map((p) => {
      const idStr = String(p._id);
      const masked = applyProfilePrivacy(p, {
        viewer: req.user,
        connection: connectionMap.get(idStr) || null,
        isUnlocked: unlockedSet.has(idStr),
        maskContact: false
      });
      return {
        ...masked,
        isShortlisted: true,
        compatibility: computeCompatibility(req.user, masked)
      };
    });

    res.json({
      success: true,
      total: enriched.length,
      profiles: enriched
    });
  } catch (error) {
    return handleControllerError(res, error, 'GetShortlistedProfiles');
  }
};

/**
 * Toggle Block on a Profile
 * POST /api/users/:id/block
 */
const toggleBlockUser = async (req, res) => {
  try {
    const targetId = req.params.id;
    if (!isValidObjectId(targetId)) {
      return res.status(400).json({ success: false, code: 'INVALID_IDENTIFIER', message: 'Invalid profile ID.' });
    }
    if (String(targetId) === String(req.user._id)) {
      return res.status(400).json({ success: false, message: 'Cannot block your own profile.' });
    }

    const target = await User.findOne({ _id: targetId, tenantId: req.tenantId, role: 'member' }).select('_id');
    if (!target) {
      return res.status(404).json({ success: false, message: 'Profile not found.' });
    }

    const currentBlocked = (req.user.blockedProfiles || []).map(String);
    const already = currentBlocked.includes(String(targetId));

    const updateOp = already
      ? { $pull: { blockedProfiles: target._id } }
      : { $addToSet: { blockedProfiles: target._id }, $pull: { shortlistedProfiles: target._id } };

    const updated = await User.findByIdAndUpdate(req.user._id, updateOp, { new: true }).select('blockedProfiles');

    res.json({
      success: true,
      blocked: !already,
      message: !already ? 'User blocked. They will no longer appear in your search or message you.' : 'User unblocked.',
      blockedProfiles: updated.blockedProfiles
    });
  } catch (error) {
    return handleControllerError(res, error, 'ToggleBlockUser');
  }
};

/**
 * List Blocked Profiles
 * GET /api/users/blocked
 */
const getBlockedProfiles = async (req, res) => {
  try {
    const ids = req.user.blockedProfiles || [];
    const profiles = ids.length
      ? await User.find({
          _id: { $in: ids },
          tenantId: req.tenantId
        })
          .select('personal religious professional location photos verification')
          .lean()
      : [];

    res.json({
      success: true,
      total: profiles.length,
      profiles
    });
  } catch (error) {
    return handleControllerError(res, error, 'GetBlockedProfiles');
  }
};

/**
 * Report a Profile for Agency Admin Moderation
 * POST /api/users/:id/report
 */
const reportUser = async (req, res) => {
  try {
    const targetId = req.params.id;
    if (!isValidObjectId(targetId)) {
      return res.status(400).json({ success: false, code: 'INVALID_IDENTIFIER', message: 'Invalid profile ID.' });
    }
    if (!isPlainObject(req.body)) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'Invalid request body.' });
    }
    const { reason, details } = req.body;

    if (String(targetId) === String(req.user._id)) {
      return res.status(400).json({ success: false, message: 'Cannot report your own profile.' });
    }

    if (typeof reason !== 'string' || !ALLOWED_REPORT_REASONS.has(reason)) {
      return res.status(400).json({
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Please provide a valid report reason (fake_profile, inappropriate_content, harassment, scam, or other).'
      });
    }

    const detailsCheck = parseStringParam(details, { field: 'details', maxLength: 1000 });
    if (!detailsCheck.ok) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: detailsCheck.message });
    }

    const target = await User.findOne({ _id: targetId, tenantId: req.tenantId, role: 'member' }).select('_id');
    if (!target) {
      return res.status(404).json({ success: false, message: 'Profile not found.' });
    }

    const report = await Report.create({
      tenantId: req.tenantId,
      reporterId: req.user._id,
      reportedUserId: target._id,
      reason,
      details: detailsCheck.value
    });

    res.status(201).json({
      success: true,
      message: 'Report submitted to the Agency Admin moderation team.',
      report
    });
  } catch (error) {
    return handleControllerError(res, error, 'ReportUser');
  }
};

module.exports = {
  searchProfiles,
  getProfileById,
  updateProfile,
  unlockContact,
  fulfillMembershipPayment,
  createMembershipOrder,
  verifyMembershipPayment,
  getMyPayments,
  checkoutMembership,
  uploadProfilePhoto,
  deleteProfilePhoto,
  uploadKycDocument,
  toggleShortlist,
  getShortlistedProfiles,
  toggleBlockUser,
  getBlockedProfiles,
  reportUser
};
