const User = require('../models/User');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { getJwtSecret } = require('../config/securityConfig');
const { sendEmail } = require('../utils/mailer');
const { buildWelcomeEmail } = require('../utils/emailTemplates');
const { reserveMemberSlot, releaseMemberSlot } = require('../utils/memberQuota');
const { parseStringParam, parseBoundedNumber, handleControllerError } = require('../utils/inputValidation');
const {
  forgotPassword,
  resetPassword,
  sendEmailOtp,
  verifyEmailOtp
} = require('./otpController');

const generateToken = (user) => {
  return jwt.sign(
    { id: user._id, tenantId: user.tenantId, role: user.role },
    getJwtSecret(),
    { expiresIn: process.env.JWT_EXPIRES_IN || '7d' }
  );
};

const formatAuthUser = (user) => ({
  id: user._id,
  _id: user._id,
  email: user.email,
  phone: user.phone,
  role: user.role,
  personal: user.personal,
  religious: user.religious,
  professional: user.professional,
  location: user.location,
  membership: user.membership,
  verification: user.verification,
  photos: user.photos
});

/**
 * Register Member on Current Tenant
 * POST /api/auth/register
 */
const register = async (req, res) => {
  try {
    const {
      email,
      phone,
      password,
      profileFor,
      firstName,
      lastName,
      gender,
      dob,
      religion,
      caste,
      motherTongue,
      highestEducation,
      employedIn,
      occupation,
      annualIncome,
      state,
      city
    } = req.body;

    if (!email || !phone || !password || !firstName || !lastName || !gender || !dob || !religion) {
      return res.status(400).json({ 
        success: false, 
        message: 'Please provide all mandatory profile fields: email, phone, password, firstName, lastName, gender, dob, religion.' 
      });
    }

    if (
      typeof email !== 'string' ||
      typeof phone !== 'string' ||
      typeof password !== 'string' ||
      typeof firstName !== 'string' ||
      typeof lastName !== 'string' ||
      typeof gender !== 'string' ||
      typeof religion !== 'string'
    ) {
      return res.status(400).json({
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Invalid registration input types.'
      });
    }

    const cleanEmail = email.toLowerCase().trim();
    const cleanPhone = phone.trim();
    const cleanFirstName = firstName.trim();
    const cleanLastName = lastName.trim();
    const cleanReligion = religion.trim();

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) || cleanEmail.length > 120) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'Please provide a valid email address.' });
    }
    if (cleanPhone.length < 5 || cleanPhone.length > 25) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'Please provide a valid phone number.' });
    }
    if (password.length < 6 || password.length > 128) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'Password must be between 6 and 128 characters.' });
    }
    if (!cleanFirstName || cleanFirstName.length > 60 || !cleanLastName || cleanLastName.length > 60) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'First and last names must be between 1 and 60 characters.' });
    }
    if (!['male', 'female', 'other'].includes(gender)) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: "gender must be 'male', 'female', or 'other'." });
    }
    const parsedDob = new Date(dob);
    if (Number.isNaN(parsedDob.getTime()) || parsedDob > new Date()) {
      return res.status(400).json({ success: false, code: 'INVALID_REGISTRATION_DATA', message: 'Please provide a valid date of birth.' });
    }
    if (!cleanReligion || cleanReligion.length > 60) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'Religion must be between 1 and 60 characters.' });
    }
    if (profileFor !== undefined && (typeof profileFor !== 'string' || !['self', 'son', 'daughter', 'brother', 'sister', 'friend', 'relative'].includes(profileFor))) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'Invalid profileFor value.' });
    }
    if (employedIn !== undefined && employedIn !== '' && (typeof employedIn !== 'string' || !['private', 'government', 'business', 'defence', 'self_employed', 'not_working'].includes(employedIn))) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'Invalid employedIn value.' });
    }

    const optFields = [
      ['caste', caste, 80],
      ['motherTongue', motherTongue, 60],
      ['highestEducation', highestEducation, 100],
      ['occupation', occupation, 100],
      ['state', state, 80],
      ['city', city, 80]
    ];
    for (const [field, val, maxLength] of optFields) {
      const check = parseStringParam(val, { field, maxLength });
      if (!check.ok) {
        return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: check.message });
      }
    }

    const incomeCheck = parseBoundedNumber(annualIncome, { defaultValue: 0, min: 0, max: 1000000000, field: 'annualIncome' });
    if (!incomeCheck.ok) {
      return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: incomeCheck.message });
    }

    // Atomically enforce & reserve tenant member capacity quota (prevents concurrent & duplicate overruns)
    const reservation = await reserveMemberSlot({
      tenantId: req.tenantId,
      email: cleanEmail,
      phone: cleanPhone
    });
    if (!reservation.ok) {
      return res.status(reservation.status).json({
        success: false,
        code: reservation.code,
        message: reservation.message,
        ...(reservation.usage ? { usage: reservation.usage } : {})
      });
    }

    let user;
    try {
      // Hash password
      const salt = await bcrypt.genSalt(10);
      const passwordHash = await bcrypt.hash(password, salt);

      // Create user strictly bound to resolved req.tenantId and role 'member'
      user = await User.create({
        tenantId: req.tenantId,
        email: cleanEmail,
        phone: cleanPhone,
        passwordHash,
        role: 'member',
        profileFor: profileFor || 'self',
        personal: {
          firstName: cleanFirstName,
          lastName: cleanLastName,
          gender,
          dob: parsedDob,
          motherTongue: typeof motherTongue === 'string' ? motherTongue.trim() : ''
        },
        religious: {
          religion: cleanReligion,
          caste: typeof caste === 'string' ? caste.trim() : ''
        },
        professional: {
          highestEducation: typeof highestEducation === 'string' ? highestEducation.trim() : '',
          employedIn: employedIn || '',
          occupation: typeof occupation === 'string' ? occupation.trim() : '',
          annualIncome: incomeCheck.value
        },
        location: {
          country: '',
          state: typeof state === 'string' ? state.trim() : '',
          city: typeof city === 'string' ? city.trim() : ''
        }
      });
    } finally {
      await releaseMemberSlot(req.tenantId, reservation.leaseId);
    }

    const token = generateToken(user);

    const portalName = req.tenant?.name || 'Matrimony Portal';
    const welcomeTemplate = buildWelcomeEmail({
      portalName,
      primaryColor: req.tenant?.branding?.colors?.primary,
      firstName: user.personal?.firstName || 'Member'
    });
    sendEmail({
      to: user.email,
      brandName: portalName,
      subject: welcomeTemplate.subject,
      text: welcomeTemplate.text,
      html: welcomeTemplate.html
    }).catch((err) => console.error('[Welcome Email Error]:', err.code || err.message));

    res.status(201).json({
      success: true,
      message: 'Matrimony profile created successfully.',
      token,
      user: formatAuthUser(user)
    });
  } catch (error) {
    if (error?.code === 11000) {
      return res.status(400).json({
        success: false,
        code: 'DUPLICATE_MEMBER',
        message: 'A user with this email or phone number already exists in this matrimony portal.'
      });
    }
    return handleControllerError(res, error, 'Register');
  }
};

/**
 * Login Member on Current Tenant
 * POST /api/auth/login
 */
const login = async (req, res) => {
  try {
    const { loginIdentifier, password } = req.body; // Can be email or phone

    if (!loginIdentifier || !password) {
      return res.status(400).json({ 
        success: false, 
        message: 'Please provide email or phone and password.' 
      });
    }

    const cleanIdentifier = loginIdentifier.trim();

    // Query strictly within this tenant
    const user = await User.findOne({
      tenantId: req.tenantId,
      $or: [
        { email: cleanIdentifier.toLowerCase() },
        { phone: cleanIdentifier }
      ]
    });

    if (!user) {
      return res.status(401).json({ 
        success: false, 
        message: 'Invalid credentials or user not registered with this matrimony service.' 
      });
    }

    if (user.status === 'suspended' || user.status === 'deactivated') {
      return res.status(403).json({ 
        success: false, 
        message: 'Your account is suspended or deactivated. Please contact support.' 
      });
    }

    const isMatch = await bcrypt.compare(password, user.passwordHash);
    if (!isMatch) {
      return res.status(401).json({ success: false, message: 'Invalid credentials.' });
    }

    const token = generateToken(user);

    res.json({
      success: true,
      message: 'Logged in successfully.',
      token,
      user: formatAuthUser(user)
    });
  } catch (error) {
    console.error('[Login Error]:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Get Current User Profile
 * GET /api/auth/me
 */
const getMe = async (req, res) => {
  try {
    res.json({
      success: true,
      user: req.user
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Change Password for Authenticated Member / Admin
 * PUT /api/auth/password
 */
const changePassword = async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (!currentPassword || !newPassword || typeof currentPassword !== 'string' || typeof newPassword !== 'string') {
      return res.status(400).json({
        success: false,
        message: 'Please provide both currentPassword and newPassword.'
      });
    }
    if (newPassword.length < 6 || newPassword.length > 128) {
      return res.status(400).json({
        success: false,
        message: 'New password must be between 6 and 128 characters long.'
      });
    }

    const user = await User.findById(req.user._id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    const isMatch = await bcrypt.compare(currentPassword, user.passwordHash);
    if (!isMatch) {
      return res.status(401).json({ success: false, message: 'Current password is incorrect.' });
    }

    const salt = await bcrypt.genSalt(10);
    user.passwordHash = await bcrypt.hash(newPassword, salt);
    await user.save();

    res.json({
      success: true,
      message: 'Password updated successfully.'
    });
  } catch (error) {
    return handleControllerError(res, error, 'ChangePassword');
  }
};

module.exports = {
  register,
  login,
  getMe,
  changePassword,
  forgotPassword,
  resetPassword,
  sendEmailOtp,
  verifyEmailOtp
};
