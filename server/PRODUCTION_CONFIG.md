# Production Configuration & Onboarding Security Guide

This document describes the environment configuration, JWT secret validation, CORS origin enforcement, and agency subdomain validation rules for **MatrimonyCloud SaaS**.

---

## 1. Environment Variables (`server/.env`)

### Required in Production (`NODE_ENV=production`)

| Variable | Description | Example (Production) | Example (Local Dev) |
| --- | --- | --- | --- |
| `NODE_ENV` | Controls strict security enforcement (`production`, `development`, `test`) | `production` | `development` |
| `JWT_SECRET` | High-entropy signing secret (>= 32 chars, never a placeholder or repeated pattern) | *(64-char random secret stored only in runtime secret manager)* | *(leave blank or set local dev secret)* |
| `CLIENT_URL` | Primary trusted frontend origin | `https://app.yourdomain.com` | `http://localhost:3000` |
| `CORS_ALLOWED_ORIGINS` | Comma-separated allowlist of trusted browser origins | `https://app.yourdomain.com,https://admin.yourdomain.com` | `http://localhost:3000` |
| `CORS_ALLOW_TENANT_SUBDOMAINS` | Allows `https://<valid-subdomain>.<ROOT_DOMAIN>` dynamically (`true`/`false`) | `true` *(optional if white-label subdomains serve UI)* | `false` |
| `ROOT_DOMAIN` | Base SaaS domain used for tenant subdomain resolution | `yourdomain.com` | `matrimonysaas.com` |
| `JWT_EXPIRES_IN` | Token validity duration | `7d` | `7d` |

> **Never commit real credentials or `JWT_SECRET` values into `.env.example`, documentation, or git.** Generate production secrets using a CSPRNG (e.g. `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`).

---

## 2. Production Startup Enforcement (`securityConfig.js`)

At startup, [`src/server.js`](./src/server.js) invokes `assertProductionSecurityConfig()`:

1. **JWT Secret Fail-Fast**:
   - In `NODE_ENV=production`, backend startup fails immediately (non-zero exit, without logging the secret) if `JWT_SECRET` is missing, blank, shorter than 32 characters, lacks character diversity, or matches a known placeholder (such as `super_secret_jwt_key_for_matrimony_saas_2026`, `replace_with_a_strong_random_secret`, `changeme`, etc.).
   - Non-production `development` and `test` modes retain their fallback cleanly for local DX.

2. **CORS Allowlist & Socket.io Protection**:
   - In `NODE_ENV=production`:
     - Only explicit origins listed in `CORS_ALLOWED_ORIGINS` / `CORS_ORIGINS` / `CLIENT_URL` (plus valid `https://<subdomain>.<ROOT_DOMAIN>` when `CORS_ALLOW_TENANT_SUBDOMAINS=true`) are permitted.
     - Wildcard `*` origins are **rejected** whenever credentialed CORS (`credentials: true`) is active.
     - Startup fails cleanly if no explicit trusted origins are configured.
     - Unknown origins are rejected with HTTP `403` (`CORS_ORIGIN_DENIED`) without `Access-Control-Allow-Origin`.
   - Both Express HTTP APIs and Socket.io share the same verified CORS origin policy.

---

## 3. Reserved & Validated Agency Subdomains (`subdomain.js`)

During `POST /api/tenants/onboard` and in the `Tenant` Mongoose schema validator:

- Subdomains are normalized (`trim().toLowerCase()`) and strictly validated **without silently stripping invalid symbols**:
  - Length: **3 to 40** characters.
  - Allowed characters: ASCII letters, numbers, and single internal hyphens (`[a-z0-9-]`).
  - Forbidden: leading/trailing hyphens (`-abc`, `abc-`), consecutive hyphens (`a--b`), spaces, underscores, symbols, or non-string payloads.
- **Reserved Subdomain Blocklist** (`400`, `RESERVED_SUBDOMAIN`), including at minimum:
  `www`, `api`, `admin`, `super-admin`, `superadmin`, `app`, `mail`, `email`, `smtp`, `webmail`, `support`, `help`, `status`, `docs`, `blog`, `static`, `assets`, `cdn`, `media`, `uploads`, `files`, `dashboard`, `portal`, `auth`, `login`, `register`, `billing`, `webhooks`, `webhook`, `root`, `localhost`, `ns1`, `ns2`, `ftp`, `cpanel`, `test`, `dev`, `staging`, `prod`, `production`, `internal`, `system`.
- Server-controlled fields (`tenantId`, `_id`, `isActive`, `saasSubscription`, `quotaVersion`, `role`, `maintenanceAlerts`) are rejected (`400`, `FORBIDDEN_ONBOARDING_FIELDS`) if injected in onboarding requests.
