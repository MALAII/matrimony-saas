const os = require('os');
const crypto = require('crypto');
const mongoose = require('mongoose');
const JobExecution = require('../models/JobExecution');
const { runSubscriptionMaintenanceJob } = require('./subscriptionMaintenance');
const { runQuotaLeaseCleanupJob } = require('./quotaLeaseCleanup');

const inProcessRunning = new Set();
const activeTimers = [];
let schedulerActive = false;

const getInstanceOwnerId = () =>
  `${os.hostname()}-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;

const getJobConfig = () => {
  const explicit = process.env.JOBS_ENABLED;
  const enabled =
    explicit !== undefined && explicit !== ''
      ? explicit === 'true'
      : process.env.NODE_ENV !== 'test';

  return {
    enabled,
    runOnStartup: process.env.RUN_JOBS_ON_STARTUP !== 'false',
    subscriptionIntervalMs: Math.max(
      5000,
      Number(process.env.SUBSCRIPTION_MAINTENANCE_INTERVAL_MS) || 300000
    ),
    quotaCleanupIntervalMs: Math.max(
      5000,
      Number(process.env.QUOTA_LEASE_CLEANUP_INTERVAL_MS) || 120000
    ),
    lockTtlMs: Math.max(10000, Number(process.env.JOB_LOCK_TTL_MS) || 120000)
  };
};

/**
 * Acquire a multi-instance MongoDB distributed lock for a named background job.
 */
const acquireJobLock = async ({ jobName, ownerId, lockTtlMs }) => {
  const now = new Date();
  const lockUntil = new Date(now.getTime() + lockTtlMs);

  try {
    const doc = await JobExecution.findOneAndUpdate(
      {
        jobName,
        $or: [
          { lockedUntil: null },
          { lockedUntil: { $lte: now } },
          { lockedUntil: { $exists: false } }
        ]
      },
      {
        $set: {
          ownerId,
          status: 'running',
          lockedUntil: lockUntil,
          lastStartedAt: now
        },
        $inc: { runCount: 1 }
      },
      { upsert: true, new: true }
    );

    if (!doc || doc.ownerId !== ownerId) {
      return { acquired: false, reason: 'locked_by_another_instance' };
    }
    return { acquired: true, doc };
  } catch (err) {
    if (err?.code === 11000) {
      return { acquired: false, reason: 'locked_by_another_instance' };
    }
    throw err;
  }
};

/**
 * Execute a job safely with in-process single-flight protection, distributed lock,
 * structured lifecycle logging, affected counts, and crash-proof error handling.
 */
const runLockedJob = async ({
  jobName,
  handler,
  ownerId = getInstanceOwnerId(),
  lockTtlMs = getJobConfig().lockTtlMs,
  throwOnError = false
}) => {
  if (mongoose.connection.readyState !== 1) {
    return { skipped: true, reason: 'db_not_connected' };
  }

  if (inProcessRunning.has(jobName)) {
    console.warn(`[Job:${jobName}] Skipped overlapping in-process run.`);
    return { skipped: true, reason: 'already_running_in_process' };
  }

  inProcessRunning.add(jobName);
  const startTime = Date.now();
  let lockAcquired = false;

  try {
    const lockRes = await acquireJobLock({ jobName, ownerId, lockTtlMs });
    if (!lockRes.acquired) {
      console.info(`[Job:${jobName}] Skipped (${lockRes.reason}).`);
      return { skipped: true, reason: lockRes.reason };
    }
    lockAcquired = true;

    console.info(`[Job:${jobName}] Started (owner=${ownerId})`);
    const details = (await handler()) || {};

    const affectedCount =
      Number(details.markedExpired || 0) +
      Number(details.markedGracePeriod || 0) +
      Number(details.alertsExpiringSoon || 0) +
      Number(details.alertsGracePeriod || 0) +
      Number(details.alertsExpired || 0) +
      Number(details.expiredLeasesRemoved || 0);

    await JobExecution.updateOne(
      { jobName, ownerId },
      {
        $set: {
          status: 'idle',
          lockedUntil: null,
          ownerId: null,
          lastFinishedAt: new Date(),
          lastSucceededAt: new Date(),
          lastError: null,
          lastAffectedCount: affectedCount,
          lastDetails: details
        }
      }
    );

    console.info(
      `[Job:${jobName}] Completed in ${Date.now() - startTime}ms`,
      JSON.stringify({ affectedCount, ...details })
    );

    return { ok: true, affectedCount, details };
  } catch (err) {
    console.error(`[Job:${jobName}] Failed:`, err.message);
    if (lockAcquired) {
      await JobExecution.updateOne(
        { jobName, ownerId },
        {
          $set: {
            status: 'failed',
            lockedUntil: null,
            ownerId: null,
            lastFinishedAt: new Date(),
            lastError: err.message
          },
          $inc: { failureCount: 1 }
        }
      ).catch(() => {});
    }
    if (throwOnError) throw err;
    return { ok: false, error: err.message };
  } finally {
    inProcessRunning.delete(jobName);
  }
};

const createJobRunnerMap = ({ io = null } = {}) => ({
  subscription_maintenance: () =>
    runLockedJob({
      jobName: 'subscription_maintenance',
      handler: () => runSubscriptionMaintenanceJob({ io })
    }),
  quota_lease_cleanup: () =>
    runLockedJob({
      jobName: 'quota_lease_cleanup',
      handler: () => runQuotaLeaseCleanupJob()
    })
});

const startScheduler = ({ io = null } = {}) => {
  const config = getJobConfig();
  if (!config.enabled) {
    console.info('[Scheduler] Background jobs disabled via configuration.');
    return { started: false, config };
  }

  if (schedulerActive) {
    return { started: true, alreadyRunning: true, config };
  }

  schedulerActive = true;
  const runners = createJobRunnerMap({ io });

  const subTimer = setInterval(() => {
    runners.subscription_maintenance();
  }, config.subscriptionIntervalMs);
  if (typeof subTimer.unref === 'function') subTimer.unref();

  const quotaTimer = setInterval(() => {
    runners.quota_lease_cleanup();
  }, config.quotaCleanupIntervalMs);
  if (typeof quotaTimer.unref === 'function') quotaTimer.unref();

  activeTimers.push(subTimer, quotaTimer);

  if (config.runOnStartup) {
    const bootTimer = setTimeout(() => {
      runners.subscription_maintenance();
      runners.quota_lease_cleanup();
    }, 5000);
    if (typeof bootTimer.unref === 'function') bootTimer.unref();
    activeTimers.push(bootTimer);
  }

  console.info(
    `[Scheduler] Started (subscriptionInterval=${config.subscriptionIntervalMs}ms, quotaCleanupInterval=${config.quotaCleanupIntervalMs}ms, lockTtl=${config.lockTtlMs}ms)`
  );

  return { started: true, config };
};

const stopScheduler = () => {
  while (activeTimers.length > 0) {
    const timer = activeTimers.pop();
    clearInterval(timer);
    clearTimeout(timer);
  }
  schedulerActive = false;
  console.info('[Scheduler] Stopped background maintenance timers.');
};

const getSchedulerStatus = async () => {
  const config = getJobConfig();
  const jobs = await JobExecution.find().sort({ jobName: 1 }).lean();
  return {
    schedulerActive,
    inProcessRunning: Array.from(inProcessRunning),
    config,
    jobs
  };
};

module.exports = {
  getJobConfig,
  acquireJobLock,
  runLockedJob,
  startScheduler,
  stopScheduler,
  getSchedulerStatus
};
