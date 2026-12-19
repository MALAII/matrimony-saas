# MatrimonyCloud SaaS — Production Deployment & Operations Guide

This guide documents end-to-end production deployment, required secrets/environment variables, third-party integrations, health probes, and horizontal scaling architecture for **MatrimonyCloud SaaS**.

See also focused technical guides:
- [`server/PRODUCTION_CONFIG.md`](./server/PRODUCTION_CONFIG.md) (JWT fail-fast, CORS allowlists, reserved subdomains)
- [`server/STORAGE.md`](./server/STORAGE.md) (Cloudinary private authenticated media & local-to-cloud migration)
- [`server/EMAIL_DELIVERY.md`](./server/EMAIL_DELIVERY.md) (SMTP configuration, OTP rollback & idempotent alerts)
- [`server/JOBS.md`](./server/JOBS.md) (Background maintenance jobs, distributed locking & monitoring)

---

## 1. Deployment Architecture

| Component | Stack | Default Port | Build Command | Start Command |
| --- | --- | --- | --- | --- |
| **Backend API & Socket.io** | Node.js + Express + Mongoose + Socket.io | `5000` | `cd server && npm ci --omit=dev` | `cd server && npm start` |
| **Frontend Portal** | Next.js 14 App Router (`middleware.js`) | `3000` | `cd client && npm ci && npm run build` | `cd client && npm start` |
| **Primary Database** | MongoDB 7+ / MongoDB Atlas | `27017` | Managed Atlas / Docker `mongo:7` | — |
| **Reverse Proxy** | Nginx (or Cloud Load Balancer) | `80` / `443` | See [`nginx/default.conf.example`](./nginx/default.conf.example) | — |

> **Important (`client/` build-time env):** `NEXT_PUBLIC_API_URL` is inlined by Next.js during `npm run build`. Set `NEXT_PUBLIC_API_URL=https://api.yourdomain.com` (or same-origin reverse-proxy domain `https://yourdomain.com`) **before** running `npm run build` in `client/`.

---

## 2. MongoDB Atlas / Production Database Setup

1. Provision a MongoDB 7+ replica set cluster (MongoDB Atlas M10+ recommended for production).
2. Configure network IP allowlist / VPC peering and create a least-privilege database user.
3. Set `MONGODB_URI` in `server/.env` (URL-encoding any special password characters):
   ```env
   MONGODB_URI=mongodb+srv://<db_user>:<db_password>@cluster0.example.mongodb.net/matrimony_saas?retryWrites=true&w=majority
   ```
4. Never commit credentials or query parameters into git.

---

## 3. Required Backend Environment Variables & Secrets (`server/.env`)

Start from [`server/.env.example`](./server/.env.example) and [`client/.env.example`](./client/.env.example).

### Critical Security Rules (`NODE_ENV=production`)
- **`JWT_SECRET`**: **Mandatory in production.** Backend startup fails immediately if missing, blank, `< 32` characters, lacks character diversity, or uses any known weak placeholder. Generate via:
  ```bash
  node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
  ```
- **`SUPER_ADMIN_EMAIL` / `SUPER_ADMIN_PASSWORD`**: Set strong production credentials before seeding or running the server.
- **`CORS_ALLOWED_ORIGINS` & `CLIENT_URL`**:
  - Must explicitly list trusted HTTPS origins (`https://app.yourdomain.com,https://yourdomain.com`).
  - Wildcard `*` is rejected whenever `credentials: true` is active.
  - Set `CORS_ALLOW_TENANT_SUBDOMAINS=true` if agency portals access the API directly from browser origins on `https://<subdomain>.<ROOT_DOMAIN>`.
- **`SAAS_GRACE_PERIOD_DAYS` & `SUBSCRIPTION_REMINDER_DAYS`**: Defaults to `3` days each; configurable without code edits.

---

## 4. Wildcard Subdomain DNS, Custom Domains & HTTPS/SSL

1. **DNS Records**:
   - `A` / `CNAME` record for apex/root domain (`yourdomain.com`) -> Reverse proxy / Next.js ingress.
   - Wildcard record (`*.yourdomain.com`) -> Reverse proxy / Next.js ingress.
   - Set `ROOT_DOMAIN=yourdomain.com` on the backend (`server/.env`).
2. **Agency Custom Domains**:
   - Agencies configuring a `customDomain` must point a `CNAME` (e.g. `portal.agencydomain.com` -> `yourdomain.com`) and configure TLS termination (Certbot / Cloudflare SSL for SaaS / cloud ingress) for that hostname.
3. **HTTPS & Proxy Headers**:
   - Always terminate HTTPS/TLS at Nginx or your cloud ingress and forward `Host`, `X-Forwarded-Host`, `X-Real-IP`, `X-Forwarded-For`, and `X-Forwarded-Proto`.
   - Use [`nginx/default.conf.example`](./nginx/default.conf.example) as the baseline configuration.

---

## 5. Health & Readiness Probes

Use the dedicated probe routes in Kubernetes, ECS, Render, Railway, or Docker Compose:

| Endpoint | Purpose | Ready Response | Unready Response |
| --- | --- | --- | --- |
| `GET /health/live` | Process liveness (process responsive) | `200 OK` (`status: "live"`) | *(process unreachable)* |
| `GET /health/ready` | Readiness (verifies MongoDB state + `db.admin().ping()`) | `200 OK` (`checks.database: "connected"`) | `503 Service Unavailable` (`checks.database: "disconnected" \| "unavailable"`) |
| `GET /health` | Backward-compatible readiness probe | `200 OK` (`status: "online"`) | `503 Service Unavailable` (`status: "not_ready"`) |

None of these endpoints return connection strings, credentials, or internal stack traces.

---

## 6. Cloud File Storage (`STORAGE_PROVIDER`) & Persistent Disk Fallback

- **Multi-instance Production (Recommended)**:
  - Set `STORAGE_PROVIDER=cloudinary` and configure `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and `CLOUDINARY_API_SECRET` strictly in `server/.env` (never in `client/`).
  - Photos and KYC documents upload as `type: 'authenticated'` assets and are streamed only after backend RBAC/privacy checks via `/uploads/...` or `/api/files/...`.
  - If upgrading an existing deployment from local disk to Cloudinary, run `npm run migrate:storage --dry-run` first, then `npm run migrate:storage` inside `server/` (see [`server/STORAGE.md`](./server/STORAGE.md)).
- **Single-Instance Local Disk Fallback (`STORAGE_PROVIDER=local`)**:
  - Mount a durable persistent volume to `UPLOAD_DIR` (e.g., `/app/uploads` in [`docker-compose.yml`](./docker-compose.yml)).
  - **Warning:** Ephemeral container filesystems will lose member photos and KYC files on container restart or redeploy, and local disk does **not** share uploads across horizontally scaled backend replicas.

---

## 7. Production SMTP Email Configuration

- In `NODE_ENV=production`, development JSON preview transport is **disabled**.
- Configure `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, and `SMTP_FROM` in `server/.env`.
- Startup runs `verifyEmailConnection()`; OTP and password-reset endpoints roll back generated tokens cleanly and return `503 EMAIL_DELIVERY_FAILED` / `EMAIL_NOT_CONFIGURED` if SMTP is unreachable or unconfigured. See [`server/EMAIL_DELIVERY.md`](./server/EMAIL_DELIVERY.md).

---

## 8. Payment Gateways (Razorpay & Stripe) & Webhooks

When gateway credentials are omitted, sandbox HMAC fallback is active only for non-production/testing workflows. Before accepting real payments in production:

1. **Razorpay**:
   - Set `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, and `RAZORPAY_WEBHOOK_SECRET`.
   - Register Webhook URL: `https://<your-api-or-app-domain>/api/webhooks/payments`
   - Subscribe events: `payment.captured`, `order.paid`, `payment.failed`, `order.payment_failed`, `refund.processed`, `payment.refunded`.
2. **Stripe**:
   - Set `STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY`, and `STRIPE_WEBHOOK_SECRET`.
   - Register Webhook Endpoint: `https://<your-api-or-app-domain>/api/webhooks/payments`
   - Subscribe events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.expired`, `payment_intent.payment_failed`, `charge.refunded`.
3. **Never share sandbox confirm tokens in production**: `allowSandboxConfirm` is disabled when `NODE_ENV=production`.

---

## 9. Background Jobs & Horizontal Scaling Limitations

### Multi-Instance Safe Components Today
- **Stateless REST Auth & RBAC**: JWT verification + MongoDB live status/tenant checks (`auth.js`, `tenantResolver.js`).
- **Member Quotas**: Atomic MongoDB lease reservations (`quotaLeases` + `quotaVersion`).
- **OTP Lockouts & Cooldowns**: Stored in MongoDB (`User.otpState`).
- **Media Storage**: Cloudinary (`STORAGE_PROVIDER=cloudinary`).
- **Background Jobs (`subscription_maintenance`, `quota_lease_cleanup`)**: Coordinated across backend instances via MongoDB distributed locks (`JobExecution.lockedUntil`). Verify `JOBS_ENABLED=true` and `JOB_LOCK_TTL_MS`.

### Known Scaling Limitations (Single-Instance Socket.io & In-Memory Route Limiters)
1. **Socket.io Real-Time Messaging / Eviction**:
   - `server/src/server.js` currently uses Socket.io's default **in-memory adapter** (`@socket.io/redis-adapter` and Redis are **not** bundled).
   - If you run multiple backend replicas behind a load balancer without adding Redis:
     - Cross-instance emits (`new_message`, `new_notification`, `partner_typing`, `session_revoked`) will only reach sockets connected to the emitting replica.
   - **To scale backend horizontally with WebSockets:** Provision Redis, install `@socket.io/redis-adapter` + `redis` cleanly, attach the adapter in `server.js`, and enable sticky sessions (`ip_hash` or session-affinity cookie) on Nginx/load balancer.
2. **HTTP Rate Limiting (`express-rate-limit`)**:
   - Auth/API route rate limiters (`authRoutes.js`, `otpSecurity.js` IP limiters) currently use `express-rate-limit`'s default per-process `MemoryStore`. For strict global rate counting across multiple replicas, attach a shared Redis store (e.g. `rate-limit-redis`).
