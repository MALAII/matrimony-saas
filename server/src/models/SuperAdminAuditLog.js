const mongoose = require('mongoose');

const AUDIT_ACTIONS = [
  'tenant_suspended',
  'tenant_reactivated',
  'tenant_subscription_updated',
  'tenant_archived',
  'tenant_restored',
  'tenant_admin_password_reset_initiated',
  'tenant_admin_password_reset_completed'
];

const SuperAdminAuditLogSchema = new mongoose.Schema(
  {
    actorEmail: {
      type: String,
      required: true,
      lowercase: true,
      trim: true
    },
    actorRole: {
      type: String,
      enum: ['super_admin'],
      default: 'super_admin'
    },
    action: {
      type: String,
      enum: AUDIT_ACTIONS,
      required: true,
      index: true
    },
    tenantId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Tenant',
      required: true,
      index: true
    },
    targetUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null
    },
    summary: {
      type: String,
      required: true,
      trim: true
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {}
    },
    ipAddress: {
      type: String,
      default: ''
    }
  },
  { timestamps: true }
);

SuperAdminAuditLogSchema.index({ tenantId: 1, createdAt: -1 });
SuperAdminAuditLogSchema.index({ action: 1, createdAt: -1 });

module.exports = mongoose.model('SuperAdminAuditLog', SuperAdminAuditLogSchema);
module.exports.AUDIT_ACTIONS = AUDIT_ACTIONS;
