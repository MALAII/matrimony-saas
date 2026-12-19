# Production Email, OTP & Notification Delivery Guide

MatrimonyCloud SaaS hardens Nodemailer SMTP transport, OTP delivery state machines, HTML email templates, and tenant-isolated subscription alert delivery for multi-instance production environments.

## Production Fail-Closed Behavior

- **Non-production (`development` / `test`)**: When `SMTP_*` variables are omitted, [`mailer.js`](./src/utils/mailer.js) falls back to Nodemailer's `jsonTransport` and logs only recipient address + subject (never OTP payloads or credentials).
- **Production (`NODE_ENV=production`)**:
  - Development JSON preview fallback is **disabled**.
  - Missing or partial `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS`, or invalid `SMTP_PORT` fails closed with `EMAIL_NOT_CONFIGURED` / `EMAIL_MISCONFIGURED` (`503`).
  - `verifyEmailConnection()` runs cleanly at startup in production / when SMTP is enabled.

---

## Required Environment Variables (`server/.env`)

```env
NODE_ENV=production

SMTP_HOST=smtp.yourprovider.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=apikey_or_smtp_username
SMTP_PASS=your_secret_smtp_password
SMTP_FROM="MatrimonyCloud SaaS <no-reply@yourdomain.com>"

# Optional reliability tuning
SMTP_CONNECTION_TIMEOUT_MS=5000
SMTP_GREETING_TIMEOUT_MS=5000
SMTP_SOCKET_TIMEOUT_MS=10000
SMTP_MAX_RETRIES=2
SMTP_RETRY_DELAY_MS=250
```

Never hardcode credentials or expose `SMTP_PASS`, `SMTP_USER`, or OTP codes in client code, API responses, or logs.

---

## Key Reliability & Security Controls

1. **Transient Retries & Timeouts**:
   - Bounded socket, greeting, and connection timeouts prevent hung HTTP workers.
   - Only transient errors (`ETIMEDOUT`, `ESOCKET`, `ECONNRESET`, `ECONNREFUSED`, `4xx` SMTP responses) retry with exponential backoff. Permanent failures (`535`, `550`, invalid recipient, missing config) fail immediately.
2. **Atomic OTP Rollback on Delivery Failure**:
   - In [`otpController.js`](./src/controllers/otpController.js), if transactional email delivery fails on `POST /api/auth/send-email-otp` or `POST /api/auth/forgot-password`, newly generated undelivered OTP hashes/expiries and send cooldown timestamps are rolled back, returning HTTP `503` (`EMAIL_DELIVERY_FAILED`) instead of falsely reporting delivery success.
   - Email `subject` lines never contain OTP digits.
3. **Tenant-Isolated Idempotent Subscription Alerts**:
   - In [`subscriptionMaintenance.js`](./src/jobs/subscriptionMaintenance.js), in-app notifications are persisted idempotently via unique sparse index `(tenantId, userId, dedupeKey)` **before** sending email.
   - If SMTP delivery fails temporarily, in-app notifications remain preserved, already-delivered recipient emails are tracked via `maintenanceAlerts.deliveredEmailKeys`, and job retries resend only pending failed recipients without duplicate in-app or email alerts.
4. **Escaped Mobile-Responsive HTML Templates**:
   - All emails rendered via [`emailTemplates.js`](./src/utils/emailTemplates.js) escape user-supplied and tenant-supplied inputs (`escapeHtml`) and preserve tenant branding safely.
