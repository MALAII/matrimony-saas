const Tenant = require('../models/Tenant');
const User = require('../models/User');
const Notification = require('../models/Notification');
const { resolveSubscriptionState } = require('../utils/usageLedger');
const { sendEmail, isValidEmailAddress } = require('../utils/mailer');
const { buildSubscriptionAlertEmail } = require('../utils/emailTemplates');
const { disconnectTenantSockets } = require('../utils/socketSession');

const DEFAULT_SUBSCRIPTION_REMINDER_DAYS = 3;

const getSubscriptionReminderDays = () => {
  const raw = process.env.SUBSCRIPTION_REMINDER_DAYS;
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return DEFAULT_SUBSCRIPTION_REMINDER_DAYS;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return DEFAULT_SUBSCRIPTION_REMINDER_DAYS;
  }
  return Math.floor(parsed);
};

const notifyTenantAdmins = async ({
  tenant,
  notificationType,
  milestoneKey,
  subject,
  title,
  message,
  planName = '',
  expiresAt = null,
  graceEndsAt = null,
  io = null,
  onBeforeNotify = null
}) => {
  if (typeof onBeforeNotify === 'function') {
    await onBeforeNotify({ tenantId: tenant._id, notificationType });
  }

  // Query ONLY active, non-deleted tenant_admins strictly scoped to this tenant._id
  const admins = await User.find({
    tenantId: tenant._id,
    role: 'tenant_admin',
    status: 'active',
    isDeleted: { $ne: true },
    deletedAt: null
  }).select('_id email personal.firstName');

  const emailSet = new Set();
  if (isValidEmailAddress(tenant.contact?.email)) {
    emailSet.add(String(tenant.contact.email).toLowerCase().trim());
  }
  for (const admin of admins) {
    if (isValidEmailAddress(admin.email)) {
      emailSet.add(String(admin.email).toLowerCase().trim());
    }
  }

  // Persist tenant-isolated, deduped in-app notifications FIRST so transient email failures never lose in-app alerts
  const dedupeKey = milestoneKey || `${notificationType}:${expiresAt ? new Date(expiresAt).toISOString() : 'none'}`;
  for (const admin of admins) {
    const existing = await Notification.findOne({
      tenantId: tenant._id,
      userId: admin._id,
      dedupeKey
    }).select('_id').lean();

    if (existing) continue;

    try {
      const doc = await Notification.create({
        tenantId: tenant._id,
        userId: admin._id,
        type: notificationType,
        title,
        message,
        link: '/admin',
        dedupeKey
      });
      if (io && doc) {
        io.to(`tenant_${tenant._id}_user_${doc.userId}`).emit('notification', doc);
      }
    } catch (insertErr) {
      if (insertErr?.code !== 11000) throw insertErr;
    }
  }

  const deliveredSet = new Set(tenant.maintenanceAlerts?.deliveredEmailKeys || []);
  const emailTemplate = buildSubscriptionAlertEmail({
    portalName: tenant.name || 'MatrimonyCloud SaaS',
    primaryColor: tenant.branding?.colors?.primary,
    subdomain: tenant.subdomain || '',
    alertKind: notificationType,
    subject,
    title,
    planName: planName || tenant.saasSubscription?.plan || '',
    message,
    expiresAt,
    graceEndsAt
  });

  const emailErrors = [];
  for (const recipientEmail of emailSet) {
    const recipientKey = `${dedupeKey}:${recipientEmail}`;
    if (deliveredSet.has(recipientKey)) {
      continue;
    }

    try {
      await sendEmail({
        to: recipientEmail,
        brandName: tenant.name || 'MatrimonyCloud SaaS',
        subject: emailTemplate.subject,
        text: emailTemplate.text,
        html: emailTemplate.html
      });
      await Tenant.updateOne(
        { _id: tenant._id },
        { $addToSet: { 'maintenanceAlerts.deliveredEmailKeys': recipientKey } }
      ).catch(() => {});
    } catch (sendErr) {
      emailErrors.push(sendErr?.code || sendErr?.message || 'EMAIL_DELIVERY_FAILED');
    }
  }

  if (emailErrors.length > 0) {
    throw new Error(`Email delivery failed for ${emailErrors.length} tenant recipient(s) (${emailErrors[0]}).`);
  }
};

/**
 * Periodically synchronize subscription lifecycle states (trialing -> expired, paid -> past_due/grace_period -> expired),
 * disconnect newly expired sockets, and deliver idempotent milestone alerts without touching suspended/canceled portals.
 */
const runSubscriptionMaintenanceJob = async ({
  now = new Date(),
  io = null,
  reminderDays = getSubscriptionReminderDays(),
  onBeforeNotify = null
} = {}) => {
  const stats = {
    checkedTenants: 0,
    markedGracePeriod: 0,
    markedExpired: 0,
    alertsExpiringSoon: 0,
    alertsGracePeriod: 0,
    alertsExpired: 0,
    failedTenants: 0
  };

  // Strict guard: never modify or reactivate suspended (isActive: false) or explicitly canceled agencies
  const candidates = await Tenant.find({
    isActive: true,
    'saasSubscription.status': { $ne: 'canceled' }
  }).select('+maintenanceAlerts name subdomain contact saasSubscription isActive createdAt');

  stats.checkedTenants = candidates.length;

  for (const tenant of candidates) {
    try {
      const subState = resolveSubscriptionState(tenant, now);
      const rawStatus = tenant.saasSubscription?.status || 'trialing';
      const currentExpiry = subState.expiresAt ? new Date(subState.expiresAt) : null;

      // 1) Keep stored saasSubscription.status synchronized with date-driven lifecycle state
      if (subState.isExpired && rawStatus !== 'expired') {
        const updated = await Tenant.updateOne(
          {
            _id: tenant._id,
            isActive: true,
            'saasSubscription.status': { $in: ['trialing', 'active', 'past_due'] }
          },
          { $set: { 'saasSubscription.status': 'expired' } }
        );
        if (updated.modifiedCount > 0) {
          stats.markedExpired++;
          if (io) {
            await disconnectTenantSockets(
              io,
              tenant._id,
              "This agency's SaaS subscription has expired. Please contact the agency administrator to renew the plan."
            );
          }
        }
      } else if (subState.inGracePeriod && rawStatus === 'active') {
        const updated = await Tenant.updateOne(
          {
            _id: tenant._id,
            isActive: true,
            'saasSubscription.status': 'active'
          },
          { $set: { 'saasSubscription.status': 'past_due' } }
        );
        if (updated.modifiedCount > 0) {
          stats.markedGracePeriod++;
        }
      }

      if (!currentExpiry || Number.isNaN(currentExpiry.getTime())) {
        continue;
      }

      // 2) Determine milestone notification strictly for the current expiry timestamp
      let milestone = null;
      if (subState.isExpired) {
        milestone = {
          alertField: 'maintenanceAlerts.expiredNoticeForExpiry',
          notificationType: 'subscription_expired',
          statKey: 'alertsExpired',
          subject: `[Action Required] ${tenant.name} Subscription Expired`,
          title: 'Agency Subscription Expired',
          message: `Your agency's ${subState.plan} subscription expired on ${currentExpiry.toISOString().slice(0, 10)}. Portal access is paused until an administrator renews the plan.`
        };
      } else if (subState.inGracePeriod) {
        milestone = {
          alertField: 'maintenanceAlerts.graceNoticeForExpiry',
          notificationType: 'subscription_grace_period',
          statKey: 'alertsGracePeriod',
          subject: `[Grace Period Active] Renew ${tenant.name} Before ${subState.graceEndsAt ? new Date(subState.graceEndsAt).toISOString().slice(0, 10) : 'Shutdown'}`,
          title: 'Subscription Grace Period Active',
          message: `Your agency's ${subState.plan} plan ended on ${currentExpiry.toISOString().slice(0, 10)}. Grace access remains active until ${subState.graceEndsAt ? new Date(subState.graceEndsAt).toISOString().slice(0, 10) : 'soon'}, while new registrations and upgrades are paused.`
        };
      } else {
        const msRemaining = currentExpiry.getTime() - now.getTime();
        const reminderWindowMs = Math.max(0, reminderDays) * 86400000;
        if (reminderDays > 0 && msRemaining > 0 && msRemaining <= reminderWindowMs) {
          const daysLeft = Math.max(1, Math.ceil(msRemaining / 86400000));
          milestone = {
            alertField: 'maintenanceAlerts.expiringWarningForExpiry',
            notificationType: 'subscription_expiring',
            statKey: 'alertsExpiringSoon',
            subject: `[Reminder] ${tenant.name} Subscription Ends in ${daysLeft} Day(s)`,
            title: 'Subscription Expiring Soon',
            message: `Your agency's ${subState.plan} subscription ends on ${currentExpiry.toISOString().slice(0, 10)} (in ${daysLeft} day(s)). Renew ahead of time to avoid portal interruption.`
          };
        }
      }

      if (!milestone) {
        continue;
      }

      // Atomic idempotency claim keyed on exact expiresAt timestamp (re-arms automatically after renewal)
      const claimed = await Tenant.findOneAndUpdate(
        {
          _id: tenant._id,
          isActive: true,
          'saasSubscription.status': { $ne: 'canceled' },
          'saasSubscription.expiresAt': currentExpiry,
          [milestone.alertField]: { $ne: currentExpiry }
        },
        { $set: { [milestone.alertField]: currentExpiry } },
        { new: true }
      ).select('_id name subdomain contact branding saasSubscription maintenanceAlerts');

      if (!claimed) {
        continue;
      }

      try {
        await notifyTenantAdmins({
          tenant: claimed,
          notificationType: milestone.notificationType,
          milestoneKey: `${milestone.notificationType}:${currentExpiry.toISOString()}`,
          subject: milestone.subject,
          title: milestone.title,
          message: milestone.message,
          planName: subState.plan,
          expiresAt: currentExpiry,
          graceEndsAt: subState.graceEndsAt || null,
          io,
          onBeforeNotify
        });
        stats[milestone.statKey]++;
      } catch (notifyErr) {
        // Roll back claim marker if email delivery failed so retry can finish any remaining emails without duplicating in-app alerts
        await Tenant.updateOne(
          { _id: tenant._id, [milestone.alertField]: currentExpiry },
          { $set: { [milestone.alertField]: null } }
        );
        throw notifyErr;
      }
    } catch (tenantErr) {
      stats.failedTenants++;
      console.error(`[SubscriptionMaintenance Tenant ${tenant._id} Error]:`, tenantErr.message);
    }
  }

  return stats;
};

module.exports = {
  DEFAULT_SUBSCRIPTION_REMINDER_DAYS,
  getSubscriptionReminderDays,
  runSubscriptionMaintenanceJob
};
