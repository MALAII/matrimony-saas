const mongoose = require('mongoose');
const { validateAgencySubdomain } = require('../utils/subdomain');

const DEFAULT_MEMBERSHIP_PLANS = [
  {
    planType: 'silver',
    name: 'Silver',
    price: 1499,
    durationDays: 30,
    contactLimit: 15,
    features: ['15 Verified Contacts', 'Send Unlimited Interests'],
    isPopular: false
  },
  {
    planType: 'gold',
    name: 'Gold',
    price: 2999,
    durationDays: 90,
    contactLimit: 45,
    features: ['45 Verified Contacts', 'Instant 1-on-1 Chat', 'Gold Profile Highlight'],
    isPopular: true
  },
  {
    planType: 'platinum',
    name: 'Platinum',
    price: 5999,
    durationDays: 180,
    contactLimit: 100,
    features: ['100 Verified Contacts', 'Priority Match Listing', 'Dedicated Relationship Mgr'],
    isPopular: false
  }
];

const MembershipPlanSchema = new mongoose.Schema({
  planType: { type: String, enum: ['silver', 'gold', 'platinum'], required: true },
  name: { type: String, required: true, trim: true },
  price: { type: Number, required: true, min: 0 },
  durationDays: { type: Number, required: true, min: 1 },
  contactLimit: { type: Number, required: true, min: 1 },
  features: [{ type: String }],
  isPopular: { type: Boolean, default: false }
}, { _id: false });

const TenantSchema = new mongoose.Schema({
  name: { 
    type: String, 
    required: [true, 'Tenant agency/company name is required'], 
    trim: true 
  },
  subdomain: { 
    type: String, 
    required: [true, 'Subdomain is required'], 
    unique: true, 
    lowercase: true, 
    trim: true,
    validate: {
      validator: (value) => validateAgencySubdomain(value).ok,
      message: (props) => validateAgencySubdomain(props.value).message
    },
    index: true 
  },
  customDomain: { 
    type: String, 
    default: undefined,
    set: (v) => (v && String(v).trim() ? String(v).trim().toLowerCase() : undefined),
    unique: true, 
    sparse: true,
    lowercase: true,
    trim: true
  },
  branding: {
    logoUrl: { type: String, default: '' },
    faviconUrl: { type: String, default: '' },
    bannerUrl: { type: String, default: '' },
    colors: {
      primary: { type: String, default: '#E11D48' }, // Default Rose/Crimson
      secondary: { type: String, default: '#4F46E5' },
      accent: { type: String, default: '#F59E0B' }
    },
    tagline: { type: String, default: 'Find Your Perfect Soulmate' }
  },
  contact: {
    email: { type: String, required: true },
    phone: { type: String, default: '' },
    supportAddress: { type: String, default: '' }
  },
  saasSubscription: {
    plan: { 
      type: String, 
      enum: ['trial', 'starter', 'growth', 'enterprise'], 
      default: 'trial' 
    },
    status: { 
      type: String, 
      enum: ['active', 'past_due', 'expired', 'canceled', 'trialing'], 
      default: 'trialing' 
    },
    maxMembers: { type: Number, default: 500 },
    billingCycle: { type: String, enum: ['monthly', 'yearly'], default: 'monthly' },
    startedAt: { type: Date, default: Date.now },
    expiresAt: { type: Date, default: () => new Date(+new Date() + 14 * 24 * 60 * 60 * 1000) }
  },
  quotaVersion: {
    type: Number,
    default: 0,
    select: false
  },
  quotaLeases: {
    type: [
      {
        leaseId: { type: String, required: true },
        email: { type: String, required: true, lowercase: true, trim: true },
        phone: { type: String, required: true, trim: true },
        expiresAt: { type: Date, required: true }
      }
    ],
    default: [],
    select: false
  },
  maintenanceAlerts: {
    expiringWarningForExpiry: { type: Date, default: null },
    graceNoticeForExpiry: { type: Date, default: null },
    expiredNoticeForExpiry: { type: Date, default: null },
    deliveredEmailKeys: { type: [String], default: [] }
  },
  config: {
    allowedReligions: [{ type: String }],
    requireIdVerification: { type: Boolean, default: false },
    currency: { type: String, default: 'INR' },
    paymentGateway: {
      provider: { type: String, enum: ['razorpay', 'stripe', 'none'], default: 'none' },
      accountId: { type: String, default: '' }
    }
  },
  membershipPlans: {
    type: [MembershipPlanSchema],
    default: () => DEFAULT_MEMBERSHIP_PLANS.map((p) => ({ ...p, features: [...p.features] }))
  },
  isActive: { type: Boolean, default: true },
  isDeleted: { type: Boolean, default: false },
  deletedAt: { type: Date, default: null },
  archivedBy: { type: String, default: '' },
  archiveReason: { type: String, default: '' }
}, { timestamps: true });

TenantSchema.statics.DEFAULT_MEMBERSHIP_PLANS = DEFAULT_MEMBERSHIP_PLANS;

module.exports = mongoose.model('Tenant', TenantSchema);
