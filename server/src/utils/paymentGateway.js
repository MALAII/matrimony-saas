const crypto = require('crypto');

const getSandboxSecret = () =>
  process.env.PAYMENT_SANDBOX_SECRET ||
  process.env.JWT_SECRET ||
  'super_secret_jwt_key_for_matrimony_saas_2026';

const isLiveRazorpayConfigured = () =>
  Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);

const isLiveStripeConfigured = () => Boolean(process.env.STRIPE_SECRET_KEY);

const timingSafeEqualHex = (expected, actual) => {
  if (!expected || !actual || typeof expected !== 'string' || typeof actual !== 'string') {
    return false;
  }
  const a = Buffer.from(expected.trim().toLowerCase(), 'utf8');
  const b = Buffer.from(actual.trim().toLowerCase(), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
};

const signOrderPayment = (orderId, paymentId, secret = getSandboxSecret()) =>
  crypto.createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest('hex');

const signSandboxConfirmToken = (orderId, userId) =>
  crypto
    .createHmac('sha256', getSandboxSecret())
    .update(`sandbox:${orderId}:${String(userId)}`)
    .digest('hex');

const verifySandboxConfirmToken = (orderId, userId, token) =>
  timingSafeEqualHex(signSandboxConfirmToken(orderId, userId), token);

const verifyOrderPaymentSignature = ({ provider, orderId, paymentId, signature, mode }) => {
  const secret =
    provider === 'razorpay' && mode === 'live'
      ? process.env.RAZORPAY_KEY_SECRET
      : getSandboxSecret();

  if (!secret) return false;
  return timingSafeEqualHex(signOrderPayment(orderId, paymentId, secret), signature);
};

const verifyRazorpayWebhookSignature = (rawBody, signatureHeader) => {
  const secret =
    process.env.RAZORPAY_WEBHOOK_SECRET ||
    (process.env.NODE_ENV !== 'production' ? getSandboxSecret() : '');
  if (!secret || !rawBody || !signatureHeader) return false;

  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  return timingSafeEqualHex(expected, signatureHeader);
};

const verifyStripeWebhookSignature = (rawBody, stripeSigHeader) => {
  const secret =
    process.env.STRIPE_WEBHOOK_SECRET ||
    (process.env.NODE_ENV !== 'production' ? getSandboxSecret() : '');
  if (!secret || !rawBody || !stripeSigHeader) return false;

  const parts = String(stripeSigHeader)
    .split(',')
    .reduce((acc, part) => {
      const [k, v] = part.split('=');
      if (k && v) acc[k.trim()] = v.trim();
      return acc;
    }, {});

  if (!parts.t || !parts.v1) return false;
  const ageSeconds = Math.abs(Math.floor(Date.now() / 1000) - Number(parts.t));
  if (Number.isNaN(ageSeconds) || ageSeconds > 300) return false;

  const payloadString = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody);
  const expected = crypto.createHmac('sha256', secret).update(`${parts.t}.${payloadString}`).digest('hex');
  return timingSafeEqualHex(expected, parts.v1);
};

const createGatewayOrder = async ({ provider, amount, currency, receipt, notes, successUrl, cancelUrl }) => {
  const cleanCurrency = (currency || 'INR').toUpperCase();
  const minorUnits = Math.round(Number(amount) * 100);

  if (provider === 'razorpay' && isLiveRazorpayConfigured()) {
    const auth = Buffer.from(
      `${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`
    ).toString('base64');

    const response = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        amount: minorUnits,
        currency: cleanCurrency,
        receipt,
        notes: notes || {}
      })
    });

    const data = await response.json();
    if (!response.ok) {
      throw new Error(data?.error?.description || 'Failed to create Razorpay order');
    }

    return {
      mode: 'live',
      orderId: data.id,
      keyId: process.env.RAZORPAY_KEY_ID,
      checkoutUrl: null
    };
  }

  if (provider === 'stripe' && isLiveStripeConfigured()) {
    const body = new URLSearchParams({
      mode: 'payment',
      success_url: successUrl || `${process.env.CLIENT_URL || 'http://localhost:3000'}?payment_status=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: cancelUrl || `${process.env.CLIENT_URL || 'http://localhost:3000'}?payment_status=canceled`,
      'line_items[0][quantity]': '1',
      'line_items[0][price_data][currency]': cleanCurrency.toLowerCase(),
      'line_items[0][price_data][unit_amount]': String(minorUnits),
      'line_items[0][price_data][product_data][name]': notes?.planName || 'Matrimony Membership Plan'
    });

    Object.entries(notes || {}).forEach(([k, v]) => {
      body.append(`metadata[${k}]`, String(v));
    });

    const response = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`,
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: body.toString()
    });

    const data = await response.json();
    if (!response.ok) {
      throw new Error(data?.error?.message || 'Failed to create Stripe Checkout session');
    }

    return {
      mode: 'live',
      orderId: data.id,
      keyId: process.env.STRIPE_PUBLISHABLE_KEY || '',
      checkoutUrl: data.url
    };
  }

  // Verifiable Sandbox Fallback (no live gateway keys configured in .env)
  const prefix = provider === 'stripe' ? 'cs_test_' : provider === 'razorpay' ? 'order_rzp_' : 'order_sbx_';
  const orderId = `${prefix}${crypto.randomBytes(6).toString('hex')}`;
  return {
    mode: 'sandbox',
    orderId,
    keyId: provider === 'razorpay' ? 'rzp_test_sandbox' : provider === 'stripe' ? 'pk_test_sandbox' : 'demo_sandbox',
    checkoutUrl: null
  };
};

const verifyLiveStripeSession = async (sessionId) => {
  if (!isLiveStripeConfigured()) return null;
  const response = await fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`, {
    headers: {
      Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`
    }
  });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data?.error?.message || 'Failed to verify Stripe Checkout session');
  }
  return data;
};

const verifyLiveRazorpayPayment = async (paymentId) => {
  if (!isLiveRazorpayConfigured()) return null;
  const auth = Buffer.from(
    `${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`
  ).toString('base64');

  const response = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`, {
    headers: {
      Authorization: `Basic ${auth}`
    }
  });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data?.error?.description || 'Failed to verify Razorpay payment');
  }
  return data;
};

/**
 * Shared cryptographic/session authorization validator for B2C and B2B checkouts
 */
const verifyGatewayAuthorization = async ({ payment, userId, paymentId, signature, sandboxConfirmToken }) => {
  const expectedMinorUnits = Math.round(Number(payment.amount) * 100);
  const expectedCurrency = (payment.currency || 'INR').toUpperCase();

  if (payment.provider === 'stripe' && payment.gatewayMode === 'live') {
    const session = await verifyLiveStripeSession(payment.gatewayOrderId);
    if (!session || session.payment_status !== 'paid') {
      return { valid: false, error: 'Stripe payment session has not completed yet.' };
    }
    if (Number(session.amount_total) !== expectedMinorUnits) {
      return { valid: false, error: 'Stripe paid amount does not match order amount.' };
    }
    if ((session.currency || '').toUpperCase() !== expectedCurrency) {
      return { valid: false, error: 'Stripe currency does not match order currency.' };
    }
    if (session.metadata?.tenantId && String(session.metadata.tenantId) !== String(payment.tenantId)) {
      return { valid: false, error: 'Stripe session tenant mismatch.' };
    }
    if (
      payment.billingScope !== 'b2b_saas' &&
      session.metadata?.userId &&
      String(session.metadata.userId) !== String(payment.userId)
    ) {
      return { valid: false, error: 'Stripe session user mismatch.' };
    }
    const resolvedPaymentId = session.payment_intent || payment.gatewayOrderId;
    return { valid: true, paymentId: resolvedPaymentId };
  }

  if (payment.provider === 'razorpay' && payment.gatewayMode === 'live') {
    if (!paymentId || !signature) {
      return { valid: false, error: 'Razorpay paymentId and signature are required.' };
    }
    const sigValid = verifyOrderPaymentSignature({
      provider: 'razorpay',
      orderId: payment.gatewayOrderId,
      paymentId,
      signature,
      mode: 'live'
    });
    if (!sigValid) {
      return { valid: false, error: 'Invalid Razorpay payment signature. Verification failed.' };
    }
    const rzpPayment = await verifyLiveRazorpayPayment(paymentId);
    if (
      !rzpPayment ||
      rzpPayment.order_id !== payment.gatewayOrderId ||
      !['captured', 'authorized'].includes(rzpPayment.status)
    ) {
      return { valid: false, error: 'Razorpay payment record does not match an authorized payment for this order.' };
    }
    if (Number(rzpPayment.amount) !== expectedMinorUnits) {
      return { valid: false, error: 'Razorpay paid amount does not match order amount.' };
    }
    if ((rzpPayment.currency || '').toUpperCase() !== expectedCurrency) {
      return { valid: false, error: 'Razorpay currency does not match order currency.' };
    }
    return { valid: true, paymentId };
  }

  // Sandbox mode
  const verifiedPaymentId = paymentId || `pay_${crypto.randomBytes(6).toString('hex')}`;

  if (signature) {
    if (!paymentId) {
      return { valid: false, error: 'paymentId is required when verifying with signature.' };
    }
    const sigValid = verifyOrderPaymentSignature({
      provider: payment.provider,
      orderId: payment.gatewayOrderId,
      paymentId: verifiedPaymentId,
      signature,
      mode: payment.gatewayMode
    });
    if (!sigValid) {
      return { valid: false, error: 'Invalid payment signature. Verification failed.' };
    }
    return { valid: true, paymentId: verifiedPaymentId };
  }

  if (
    payment.gatewayMode === 'sandbox' &&
    process.env.NODE_ENV !== 'production' &&
    sandboxConfirmToken
  ) {
    if (!verifySandboxConfirmToken(payment.gatewayOrderId, userId, sandboxConfirmToken)) {
      return { valid: false, error: 'Invalid sandbox authorization token.' };
    }
    return { valid: true, paymentId: verifiedPaymentId };
  }

  return { valid: false, error: 'Missing cryptographic payment verification signature.' };
};

module.exports = {
  getSandboxSecret,
  isLiveRazorpayConfigured,
  isLiveStripeConfigured,
  signOrderPayment,
  signSandboxConfirmToken,
  verifySandboxConfirmToken,
  verifyOrderPaymentSignature,
  verifyRazorpayWebhookSignature,
  verifyStripeWebhookSignature,
  createGatewayOrder,
  verifyLiveStripeSession,
  verifyLiveRazorpayPayment,
  verifyGatewayAuthorization
};
