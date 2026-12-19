const mongoose = require('mongoose');

const UserSchema = new mongoose.Schema({
  // Tenant Isolation Key
  tenantId: { 
    type: mongoose.Schema.Types.ObjectId, 
    ref: 'Tenant', 
    required: true, 
    index: true 
  },

  // Auth & Roles
  email: { type: String, required: true, lowercase: true, trim: true },
  phone: { type: String, required: true, trim: true },
  passwordHash: { type: String, required: true },
  role: { 
    type: String, 
    enum: ['member', 'moderator', 'tenant_admin'], 
    default: 'member' 
  },

  profileFor: { 
    type: String, 
    enum: ['self', 'son', 'daughter', 'brother', 'sister', 'friend', 'relative'], 
    default: 'self' 
  },

  // Personal Info
  personal: {
    firstName: { type: String, required: true },
    lastName: { type: String, required: true },
    gender: { type: String, enum: ['male', 'female', 'other'], required: true },
    dob: { type: Date, required: true },
    maritalStatus: { 
      type: String, 
      enum: ['never_married', 'divorced', 'widowed', 'separated'], 
      default: 'never_married' 
    },
    heightCm: { type: Number, default: 165 },
    weightKg: { type: Number },
    motherTongue: { type: String, default: '' },
    aboutMe: { type: String, maxlength: 2000, default: '' }
  },

  // Religious Details
  religious: {
    religion: { type: String, required: true, default: 'Hindu' },
    caste: { type: String, default: '' },
    subCaste: { type: String, default: '' },
    gotra: { type: String, default: '' },
    rashi: { type: String, default: '' },
    nakshatra: { type: String, default: '' },
    manglik: { type: String, enum: ['no', 'yes', 'anshik', 'dont_know'], default: 'dont_know' }
  },

  // Professional Details
  professional: {
    highestEducation: { type: String, default: '' },
    educationField: { type: String, default: '' },
    employedIn: { 
      type: String, 
      enum: ['private', 'government', 'business', 'defence', 'self_employed', 'not_working'],
      default: 'private'
    },
    occupation: { type: String, default: '' },
    annualIncome: { type: Number, default: 0 },
    incomeCurrency: { type: String, default: 'INR' }
  },

  // Location
  location: {
    country: { type: String, default: 'India' },
    state: { type: String, default: '' },
    city: { type: String, default: '' },
    citizenship: { type: String, default: 'Indian' }
  },

  // Family Info
  family: {
    familyType: { type: String, enum: ['nuclear', 'joint'], default: 'nuclear' },
    familyValues: { type: String, enum: ['traditional', 'moderate', 'liberal'], default: 'moderate' },
    fatherStatus: { type: String, default: '' },
    motherStatus: { type: String, default: '' },
    brothersCount: { type: Number, default: 0 },
    sistersCount: { type: Number, default: 0 }
  },

  // Lifestyle
  lifestyle: {
    diet: { type: String, enum: ['veg', 'non_veg', 'eggetarian', 'jain'], default: 'veg' },
    smoking: { type: String, enum: ['no', 'occasionally', 'yes'], default: 'no' },
    drinking: { type: String, enum: ['no', 'occasionally', 'yes'], default: 'no' }
  },

  // Partner Preferences for Matching
  preferences: {
    minAge: { type: Number, default: 21 },
    maxAge: { type: Number, default: 35 },
    minHeightCm: { type: Number, default: 150 },
    maxHeightCm: { type: Number, default: 190 },
    maritalStatus: [{ type: String }],
    religions: [{ type: String }],
    castes: [{ type: String }],
    educationLevels: [{ type: String }],
    minAnnualIncome: { type: Number, default: 0 },
    diet: [{ type: String }],
    locations: [{ type: String }]
  },

  // Photos
  photos: [{
    url: { type: String, required: true },
    isProfilePicture: { type: Boolean, default: false },
    isApproved: { type: Boolean, default: true },
    storageProvider: { type: String, enum: ['local', 'cloudinary', 'external'], default: 'local' },
    storageKey: { type: String, default: '' },
    storageResourceType: { type: String, enum: ['image', 'raw', ''], default: 'image' },
    storageFormat: { type: String, default: '' }
  }],

  // Privacy
  privacy: {
    photoVisibility: { 
      type: String, 
      enum: ['public', 'request_only', 'blurred'], 
      default: 'public' 
    },
    phoneVisibility: { 
      type: String, 
      enum: ['all_members', 'premium_only', 'accepted_interests_only'], 
      default: 'premium_only' 
    }
  },

  // Trust & Verification
  verification: {
    isPhoneVerified: { type: Boolean, default: false },
    isEmailVerified: { type: Boolean, default: false },
    isGovtIdVerified: { type: Boolean, default: false },
    idType: { type: String, default: '' },
    idDocumentUrl: { type: String, default: '' },
    idDocumentStorage: {
      storageProvider: { type: String, enum: ['local', 'cloudinary', ''], default: '' },
      storageKey: { type: String, default: '' },
      storageResourceType: { type: String, enum: ['image', 'raw', ''], default: '' },
      storageFormat: { type: String, default: '' }
    },
    kycStatus: {
      type: String,
      enum: ['not_submitted', 'pending', 'approved', 'rejected'],
      default: 'not_submitted'
    },
    kycNotes: { type: String, default: '' },
    verificationBadge: { type: Boolean, default: false }
  },

  // B2C Membership Level
  membership: {
    planType: { type: String, enum: ['free', 'silver', 'gold', 'platinum'], default: 'free' },
    expiresAt: { type: Date, default: null },
    contactsRemaining: { type: Number, default: 0 },
    unlockedProfiles: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }]
  },

  // Safety & Shortlist Actions
  shortlistedProfiles: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
  blockedProfiles: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],

  // Security Tokens & Attempt Tracking (Excluded from queries by default)
  security: {
    resetPasswordOtpHash: { type: String, select: false },
    resetPasswordExpires: { type: Date, select: false },
    resetPasswordAttempts: { type: Number, default: 0, select: false },
    resetPasswordLockedUntil: { type: Date, default: null, select: false },
    resetPasswordLastSentAt: { type: Date, default: null, select: false },
    emailOtpHash: { type: String, select: false },
    emailOtpExpires: { type: Date, select: false },
    emailOtpAttempts: { type: Number, default: 0, select: false },
    emailOtpLockedUntil: { type: Date, default: null, select: false },
    emailOtpLastSentAt: { type: Date, default: null, select: false },
    adminResetTokenHash: { type: String, select: false },
    adminResetExpires: { type: Date, select: false },
    adminResetInitiatedBy: { type: String, select: false },
    adminResetInitiatedAt: { type: Date, default: null, select: false }
  },

  status: { 
    type: String, 
    enum: ['active', 'pending_approval', 'suspended', 'deactivated'], 
    default: 'active' 
  },
  isDeleted: {
    type: Boolean,
    default: false
  },
  deletedAt: {
    type: Date,
    default: null
  }
}, { timestamps: true });

// Scoped compound unique indexes
UserSchema.index({ tenantId: 1, email: 1 }, { unique: true });
UserSchema.index({ tenantId: 1, phone: 1 }, { unique: true });

// Matching query index
UserSchema.index({ 
  tenantId: 1, 
  'personal.gender': 1, 
  'religious.religion': 1, 
  'location.city': 1, 
  status: 1 
});

module.exports = mongoose.model('User', UserSchema);
