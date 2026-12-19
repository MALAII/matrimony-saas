const express = require('express');
const router = express.Router();
const Payment = require('../models/Payment');
const { fulfillMembershipPayment } = require('../controllers/userController');
const { fulfillSaasSubscriptionPayment } = require('../controllers/tenantController');
const {
  verifyRazorpayWebhookSignature,
  verifyStripeWebhookSignature
} = require('../utils/paymentGateway');

const RAZORPAY_PAID_EVENTS = new Set(['payment.captured', 'order.paid']);
const RAZORPAY_FAILED_EVENTS = new Set(['payment.failed', 'order.payment_failed']);
const RAZORPAY_REFUND_EVENTS = new Set(['refund.processed', 'payment.refunded']);

const STRIPE_PAID_EVENTS = new Set([
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded'
]);
const STRIPE_FAILED_EVENTS = new Set([
  'payment_intent.payment_failed',
  'checkout.session.expired',
  'checkout.session.async_payment_failed'
]);
const STRIPE_REFUND_EVENTS = new Set(['charge.refunded']);

const parseWebhookEvent = (req) => {
  const razorpaySig = req.headers['x-razorpay-signature'];
  const stripeSig = req.headers['stripe-signature'];
  const rawBody = req.rawBody || Buffer.from(JSON.stringify(req.body || {}), 'utf8');

  if (razorpaySig) {
    if (!verifyRazorpayWebhookSignature(rawBody, razorpaySig)) {
      return { errorStatus: 400, errorMessage: 'Invalid Razorpay webhook signature.' };
    }
    const event = req.body?.event;
    const paymentEntity = req.body?.payload?.payment?.entity || {};
    const orderEntity = req.body?.payload?.order?.entity || {};
    const refundEntity = req.body?.payload?.refund?.entity || {};

    const orderId = paymentEntity.order_id || orderEntity.id || refundEntity.order_id || null;
    const gatewayPaymentId =
      paymentEntity.id || refundEntity.payment_id || (RAZORPAY_PAID_EVENTS.has(event) || !event ? `pay_${Date.now()}` : null);

    let category = 'ignored';
    if (!event || RAZORPAY_PAID_EVENTS.has(event)) category = 'paid';
    else if (RAZORPAY_FAILED_EVENTS.has(event)) category = 'failed';
    else if (RAZORPAY_REFUND_EVENTS.has(event)) category = 'refunded';

    const amountMinorUnits =
      paymentEntity.amount !== undefined
        ? Number(paymentEntity.amount)
        : orderEntity.amount !== undefined
          ? Number(orderEntity.amount)
          : undefined;
    const currency = paymentEntity.currency || orderEntity.currency || undefined;

    return { provider: 'razorpay', category, orderId, gatewayPaymentId, amountMinorUnits, currency };
  }

  if (stripeSig) {
    if (!verifyStripeWebhookSignature(rawBody, stripeSig)) {
      return { errorStatus: 400, errorMessage: 'Invalid Stripe webhook signature.' };
    }
    const eventType = req.body?.type;
    const obj = req.body?.data?.object || {};

    let category = 'ignored';
    if (!eventType || STRIPE_PAID_EVENTS.has(eventType)) category = 'paid';
    else if (STRIPE_FAILED_EVENTS.has(eventType)) category = 'failed';
    else if (STRIPE_REFUND_EVENTS.has(eventType)) category = 'refunded';

    const isCheckoutSession = typeof obj.id === 'string' && obj.id.startsWith('cs_');
    const orderId =
      obj.metadata?.orderId ||
      (isCheckoutSession || !eventType || eventType.startsWith('checkout.session.') ? obj.id : null);
    const gatewayPaymentId = obj.payment_intent || (!isCheckoutSession ? obj.id : null) || orderId;

    const amountMinorUnits = obj.amount_total !== undefined ? Number(obj.amount_total) : undefined;
    const currency = obj.currency || undefined;

    return { provider: 'stripe', category, orderId, gatewayPaymentId, amountMinorUnits, currency };
  }

  return { errorStatus: 400, errorMessage: 'Missing gateway webhook signature header.' };
};

/**
 * Payment Gateway Webhook Receiver (Razorpay & Stripe)
 * POST /api/webhooks/payments
 */
router.post('/payments', async (req, res) => {
  try {
    const parsed = parseWebhookEvent(req);
    if (parsed.errorStatus) {
      return res.status(parsed.errorStatus).json({ success: false, message: parsed.errorMessage });
    }

    if (parsed.category === 'ignored') {
      return res.json({ success: true, ignored: true, message: 'Webhook event acknowledged.' });
    }

    const { provider, category, orderId, gatewayPaymentId, amountMinorUnits, currency } = parsed;
    if (!orderId && !gatewayPaymentId) {
      return res.status(400).json({ success: false, message: 'Webhook payload missing order identifier.' });
    }

    const lookupOr = [];
    if (orderId) lookupOr.push({ gatewayOrderId: orderId });
    if (category !== 'paid' && gatewayPaymentId) {
      lookupOr.push({ gatewayPaymentId });
    }

    const payment = lookupOr.length > 0 ? await Payment.findOne({ $or: lookupOr }) : null;
    if (!payment) {
      return res.status(404).json({ success: false, message: 'Order record not found.' });
    }

    if (category === 'failed') {
      const updated = await Payment.findOneAndUpdate(
        { _id: payment._id, status: 'created' },
        { $set: { status: 'failed' } },
        { new: true }
      );
      return res.json({
        success: true,
        eventCategory: 'failed',
        updated: Boolean(updated),
        paymentId: payment._id,
        status: updated?.status || payment.status
      });
    }

    if (category === 'refunded') {
      const updated = await Payment.findOneAndUpdate(
        { _id: payment._id, status: 'paid' },
        { $set: { status: 'refunded' } },
        { new: true }
      );
      return res.json({
        success: true,
        eventCategory: 'refunded',
        updated: Boolean(updated),
        paymentId: payment._id,
        status: updated?.status || payment.status
      });
    }

    // Paid event verification & replay / tamper guards
    if (payment.status === 'refunded') {
      return res.json({
        success: true,
        ignored: true,
        code: 'PAYMENT_REFUNDED',
        message: 'Payment was already refunded.',
        paymentId: payment._id
      });
    }

    if (amountMinorUnits !== undefined && Number.isFinite(amountMinorUnits)) {
      const expectedMinorUnits = Math.round(Number(payment.amount) * 100);
      if (amountMinorUnits !== expectedMinorUnits) {
        return res.status(400).json({
          success: false,
          message: 'Webhook paid amount does not match order amount.'
        });
      }
    }

    if (currency) {
      const normalizedCur = String(currency).toUpperCase();
      const expectedCur = String(payment.currency || 'INR').toUpperCase();
      if (normalizedCur !== expectedCur) {
        return res.status(400).json({
          success: false,
          message: 'Webhook currency does not match order currency.'
        });
      }
    }

    if (gatewayPaymentId) {
      const duplicateRef = await Payment.findOne({
        gatewayPaymentId,
        _id: { $ne: payment._id }
      }).select('_id');
      if (duplicateRef) {
        return res.status(409).json({
          success: false,
          message: 'This payment reference has already been used for another order.'
        });
      }
    }

    const fulfillmentMeta = {
      gatewayPaymentId,
      provider: provider || payment.provider
    };
    const result =
      payment.billingScope === 'b2b_saas'
        ? await fulfillSaasSubscriptionPayment(payment._id, fulfillmentMeta)
        : await fulfillMembershipPayment(req.app, payment._id, fulfillmentMeta);

    return res.json({
      success: true,
      alreadyProcessed: result.alreadyProcessed,
      paymentId: payment._id,
      receiptNumber: result.payment?.receiptNumber
    });
  } catch (error) {
    console.error('[Webhook Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

module.exports = router;
