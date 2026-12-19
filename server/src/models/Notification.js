const mongoose = require('mongoose');

const NotificationSchema = new mongoose.Schema({
  tenantId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Tenant',
    required: true,
    index: true
  },
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  type: {
    type: String,
    enum: [
      'interest_received',
      'interest_accepted',
      'interest_declined',
      'kyc_reviewed',
      'membership_upgraded',
      'subscription_expiring',
      'subscription_grace_period',
      'subscription_expired'
    ],
    required: true
  },
  title: { type: String, required: true },
  message: { type: String, required: true },
  link: { type: String, default: '' },
  dedupeKey: { type: String, default: undefined },
  isRead: { type: Boolean, default: false }
}, { timestamps: true });

NotificationSchema.index({ tenantId: 1, userId: 1, createdAt: -1 });
NotificationSchema.index({ tenantId: 1, userId: 1, dedupeKey: 1 }, { unique: true, sparse: true });

module.exports = mongoose.model('Notification', NotificationSchema);
