const SAAS_PLAN_CONFIG = {
  trial: {
    plan: 'trial',
    name: 'Free Trial',
    priceMonthlyUsd: 0,
    priceYearlyUsd: 0,
    defaultMaxMembers: 500,
    features: ['Up to 500 Members', 'Custom Subdomain', 'White-Label Theme Customizer']
  },
  starter: {
    plan: 'starter',
    name: 'Starter Agency',
    priceMonthlyUsd: 49,
    priceYearlyUsd: 470,
    defaultMaxMembers: 500,
    features: ['Up to 500 Members', 'Custom Domain Mapping', 'B2C Plans & Razorpay/Stripe']
  },
  growth: {
    plan: 'growth',
    name: 'Growth Agency',
    priceMonthlyUsd: 149,
    priceYearlyUsd: 1430,
    defaultMaxMembers: 3000,
    features: ['Up to 3,000 Members', 'Priority KYC & Safety Queue', 'Real-time Chat & Webhooks']
  },
  enterprise: {
    plan: 'enterprise',
    name: 'Enterprise Network',
    priceMonthlyUsd: 399,
    priceYearlyUsd: 3830,
    defaultMaxMembers: 50000,
    features: ['Up to 50,000 Members', 'Dedicated Custom Domains', 'Unlimited Matchmaking Volume']
  }
};

const DEFAULT_SAAS_GRACE_PERIOD_DAYS = 3;

const getSaasGracePeriodDays = () => {
  const raw = process.env.SAAS_GRACE_PERIOD_DAYS;
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return DEFAULT_SAAS_GRACE_PERIOD_DAYS;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return DEFAULT_SAAS_GRACE_PERIOD_DAYS;
  }
  return Math.floor(parsed);
};

module.exports = {
  SAAS_PLAN_CONFIG,
  DEFAULT_SAAS_GRACE_PERIOD_DAYS,
  getSaasGracePeriodDays
};
