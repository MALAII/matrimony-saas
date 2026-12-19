const mongoose = require('mongoose');

const PaymentSchema = new mongoose.Schema({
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
  billingScope: {
    type: String,
    enum: ['b2c_member', 'b2b_saas'],
    default: 'b2c_member'
  },
  planType: {
    type: String,
    enum: ['silver', 'gold', 'platinum']
  },
  saasPlan: {
    type: String,
    enum: ['starter', 'growth', 'enterprise']
  },
  billingCycle: {
    type: String,
    enum: ['monthly', 'yearly'],
    default: 'monthly'
  },
  planName: { type: String, required: true },
  amount: { type: Number, required: true },
  currency: { type: String, default: 'INR' },
  contactCreditsAdded: { type: Number, default: 0 },
  durationDays: { type: Number, required: true },
  provider: {
    type: String,
    enum: ['demo_checkout', 'razorpay', 'stripe'],
    default: 'demo_checkout'
  },
  gatewayMode: {
    type: String,
    enum: ['sandbox', 'live'],
    default: 'sandbox'
  },
  gatewayOrderId: { type: String, index: true },
  gatewayPaymentId: { type: String, unique: true, sparse: true },
  receiptNumber: { type: String },
  transactionRef: { type: String, required: true, unique: true },
  paidAt: { type: Date },
  status: {
    type: String,
    enum: ['created', 'paid', 'failed', 'refunded'],
    default: 'paid'
  }
}, { timestamps: true });

PaymentSchema.index({ tenantId: 1, createdAt: -1 });

module.exports = mongoose.model('Payment', PaymentSchema);
