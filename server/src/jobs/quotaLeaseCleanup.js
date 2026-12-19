const Tenant = require('../models/Tenant');

/**
 * Safely prune expired quota reservation leases without touching active reservations
 * or breaking optimistic CAS concurrency on Tenant.quotaVersion.
 */
const runQuotaLeaseCleanupJob = async ({ now = new Date() } = {}) => {
  const agg = await Tenant.aggregate([
    { $match: { 'quotaLeases.expiresAt': { $lte: now } } },
    {
      $project: {
        expiredCount: {
          $size: {
            $filter: {
              input: '$quotaLeases',
              as: 'lease',
              cond: { $lte: ['$$lease.expiresAt', now] }
            }
          }
        }
      }
    },
    { $group: { _id: null, totalExpired: { $sum: '$expiredCount' } } }
  ]);

  const expiredLeasesFound = agg[0]?.totalExpired || 0;
  if (expiredLeasesFound === 0) {
    return { tenantsCleaned: 0, expiredLeasesRemoved: 0 };
  }

  const updateRes = await Tenant.updateMany(
    { 'quotaLeases.expiresAt': { $lte: now } },
    {
      $pull: { quotaLeases: { expiresAt: { $lte: now } } },
      $inc: { quotaVersion: 1 }
    }
  );

  return {
    tenantsCleaned: updateRes.modifiedCount || 0,
    expiredLeasesRemoved: expiredLeasesFound
  };
};

module.exports = {
  runQuotaLeaseCleanupJob
};
