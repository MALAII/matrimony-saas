# MatrimonyCloud SaaS — Background Jobs & Maintenance Guide

## Overview

The backend runs lightweight, database-locked background maintenance jobs using native Node timers (`server/src/jobs/scheduler.js`) coordinated across instances via MongoDB (`JobExecution` locks).

### Jobs Included

1. **`subscription_maintenance`** (`server/src/jobs/subscriptionMaintenance.js`)
   - Keeps stored `Tenant.saasSubscription.status` synchronized with `resolveSubscriptionState`:
     - Expired trials (`trialing`) -> `expired`
     - Paid active plans inside `SAAS_GRACE_PERIOD_DAYS` -> `past_due` (resolved as `grace_period`)
     - Paid plans past the grace window -> `expired`
   - Never reactivates or alters `isActive: false` (suspended) or `canceled` agencies.
   - Immediately disconnects open Socket.io sessions when a tenant transitions to `expired`.
   - Delivers idempotent in-app notifications (`Notification`) and emails (`mailer.js`) to active agency administrators for:
     - Upcoming expiry (`subscription_expiring`, within `SUBSCRIPTION_REMINDER_DAYS`)
     - Grace period active (`subscription_grace_period`)
     - Subscription expired (`subscription_expired`)
   - Deduplicates per billing cycle using `Tenant.maintenanceAlerts.*ForExpiry` keyed on the exact `expiresAt` timestamp so repeated runs never duplicate alerts and renewals automatically re-arm notifications for the next period.

2. **`quota_lease_cleanup`** (`server/src/jobs/quotaLeaseCleanup.js`)
   - Removes expired in-flight quota reservation leases (`quotaLeases.expiresAt <= now`) atomically while preserving active reservations (`expiresAt > now`) and bumping `quotaVersion`.

---

## Environment Configuration

Configure in `server/.env`:

```env
# Master switch ('false' disables background scheduling; auto-disabled when NODE_ENV=test unless 'true')
JOBS_ENABLED=true

# Run one non-blocking startup pass 5s after boot ('true' | 'false')
RUN_JOBS_ON_STARTUP=true

# Interval in milliseconds (minimum 5000ms)
SUBSCRIPTION_MAINTENANCE_INTERVAL_MS=300000
QUOTA_LEASE_CLEANUP_INTERVAL_MS=120000

# Distributed MongoDB lease lock TTL in milliseconds (minimum 10000ms)
JOB_LOCK_TTL_MS=120000

# Days before expiresAt to send upcoming renewal warning ('0' disables advance reminders)
SUBSCRIPTION_REMINDER_DAYS=3
```

---

## Multi-Instance & Reliability Guarantees

- **In-Process Single-Flight Guard**: Overlapping timer ticks for the same job inside a process are skipped cleanly.
- **Distributed MongoDB Lock**: `JobExecution` enforces atomic `findOneAndUpdate` locking (`lockedUntil`) so multiple API replicas do not execute the same maintenance pass simultaneously. If an instance crashes mid-run, the lock expires cleanly after `JOB_LOCK_TTL_MS`.
- **Graceful Lifecycle**: `startScheduler({ io })` starts only after MongoDB connects, and `stopScheduler()` clears all timers on `SIGINT` / `SIGTERM`.
- **Crash Isolation**: Errors inside individual tenant iterations or job runs are logged and recorded on `JobExecution` (`status: 'failed'`, `lastError`, `failureCount`) without crashing the API server.

---

## Monitoring

- **Super Admin API**: `GET /api/super-admin/jobs` (requires Super Admin JWT) returns:
  - `schedulerActive`, active `config`, and `inProcessRunning`
  - Live `JobExecution` status records (`status`, `lastStartedAt`, `lastFinishedAt`, `lastSucceededAt`, `lastAffectedCount`, `lastDetails`, `lastError`, `runCount`, `failureCount`)
- **Logs**: Lifecycle logs follow `[Job:<jobName>] Started | Completed | Skipped | Failed`.
