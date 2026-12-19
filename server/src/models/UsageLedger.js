const mongoose = require('mongoose');

const USAGE_EVENT_TYPES = [
  'agency_onboarded',
  'member_registered',
  'interest_sent',
  'contact_unlocked',
  'kyc_submitted',
  'photo_uploaded',
  'saas_subscription_paid',
  'b2c_membership_paid'
];

const UsageLedgerSchema = new mongoose.Schema(
  {
    tenantId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Tenant',
      required: true,
      index: true
    },
    eventType: {
      type: String,
      enum: USAGE_EVENT_TYPES,
      required: true,
      index: true
    },
    quantity: {
      type: Number,
      required: true,
      min: 0,
      default: 1
    },
    unit: {
      type: String,
      default: 'count',
      trim: true
    },
    referenceId: {
      type: String,
      required: true,
      trim: true
    },
    actorUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {}
    },
    occurredAt: {
      type: Date,
      default: Date.now,
      index: true
    }
  },
  { timestamps: true }
);

// Prevent duplicate ledger entries for the same tenant event & reference
UsageLedgerSchema.index({ tenantId: 1, eventType: 1, referenceId: 1 }, { unique: true });
UsageLedgerSchema.index({ tenantId: 1, occurredAt: -1 });

module.exports = mongoose.model('UsageLedger', UsageLedgerSchema);
module.exports.USAGE_EVENT_TYPES = USAGE_EVENT_TYPES;
