const mongoose = require('mongoose');

const ReportSchema = new mongoose.Schema({
  tenantId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Tenant',
    required: true,
    index: true
  },
  reporterId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  reportedUserId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  reason: {
    type: String,
    enum: ['fake_profile', 'inappropriate_content', 'harassment', 'scam', 'other'],
    required: true
  },
  details: {
    type: String,
    maxlength: 1000,
    default: ''
  },
  status: {
    type: String,
    enum: ['open', 'resolved', 'dismissed'],
    default: 'open'
  },
  adminNote: {
    type: String,
    default: ''
  }
}, { timestamps: true });

ReportSchema.index({ tenantId: 1, status: 1, createdAt: -1 });

module.exports = mongoose.model('Report', ReportSchema);
