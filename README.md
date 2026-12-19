# Multi-Tenant White-Label Matrimony SaaS Platform

A full-stack, multi-tenant B2B2C Matrimony SaaS platform built on the **Modern MERN stack** (Next.js 14 App Router, Node.js, Express, MongoDB, Socket.io, Nodemailer, and Tailwind CSS).

---

## Architecture Overview

```text
                                 [ Inbound Request ]
                                          │
                                          ▼
                       [ Next.js Edge Middleware: middleware.js ]
                 - Resolves subdomain or mapped customDomain from Host header
                 - Rewrites tenant requests to dynamic route: /tenant/[subdomain]
                                          │
               ┌──────────────────────────┴──────────────────────────┐
               ▼                                                     ▼
      [ Platform Root ]                                     [ Branded Tenant Portal ]
  http://localhost:3000                                 http://localhost:3000/tenant/royal
  - Agency / Company Onboarding                         - White-label colors, tagline & domain
  - B2B SaaS Tiers & Platform Super Admin               - Member Search, Compatibility % & Shortlist
                                                        - KYC Uploads, Privacy, B2C Plans & Chat
               │                                                     │
               └──────────────────────────┬──────────────────────────┘
                                          │
                                          ▼
                          [ Express.js Multi-Tenant API ]
                                http://localhost:5000
                 - `tenantResolver` Middleware (subdomain + customDomain)
                 - Strict MongoDB isolation scoped by `tenantId`
                 - Helmet security, Rate Limiting, JWT RBAC, SMTP & Socket.io
```

---

## Key Features Implemented

1. **Multi-Tenant White-Label Architecture**:
   - Subdomain routing (`royal.localhost:3000` or `/tenant/royal`) and custom domain mapping.
   - Live Theme Customizer (`primaryColor`, `secondaryColor`, tagline, contact info, custom domain) persisted per tenant.
2. **Agency Admin & Platform Super Admin Portals**:
   - **Agency Admin** (`/tenant/[subdomain]/admin`): Overview KPIs, Member Roster, KYC Verification Approval/Rejection, **Safety Reports Moderation Queue**, configurable B2C Plans & Payment Gateway settings, Live Theme Customizer, and **Self-Service B2B SaaS Subscription Upgrades** (`Starter`, `Growth`, `Enterprise`).
   - **Platform Super Admin** (`/super-admin`): Manage all onboarded agencies, inspect platform revenue/counts, and activate or suspend tenants.
3. **Member Experience, Privacy & Matchmaking**:
   - Member sign-up/login isolated per agency with **Forgot / Reset Password OTP**, **Email OTP verification** (`/profile/edit`), and authenticated Password Change (`PUT /api/auth/password`).
   - Complete profile & preference editor (`/tenant/[subdomain]/profile/edit`) and multipart photo & KYC uploads (`/uploads`, configurable via `UPLOAD_DIR`).
   - Advanced filterable search (`/tenant/[subdomain]/search`) with **Compatibility Match %** scoring, Shortlist bookmarking, mutual Block exclusion with unblock manager (`/tenant/[subdomain]/dashboard`), and server-enforced **Photo & Contact Privacy** (`public`, `blurred`, `request_only`, `all_members`, `premium_only`, `accepted_interests_only`).
   - Dedicated **Plans & Billing Center** (`/tenant/[subdomain]/plans`) supporting Razorpay/Stripe order creation, HMAC signature & webhook verification, idempotent contact credits, and printable payment receipts.
   - Real-time **Socket.io 1-on-1 Chat** (`/tenant/[subdomain]/chat`), live Notification Bell alerts, and **Nodemailer Transactional Emails** (welcome, password reset, email OTP, interest alerts, KYC decisions, payment & SaaS receipts).
4. **Security & Production Readiness**:
   - Auth rate limiting (`express-rate-limit`) on member auth & recovery and Super Admin login endpoints.
   - Docker Compose (`docker-compose.yml`), backend/frontend `Dockerfile`s, Nginx wildcard subdomain + WebSocket proxy config (`nginx/default.conf.example`), and complete `.env.example` templates.

---

## Directory Structure

```text
D:\matrimony saas\
├── docker-compose.yml                # Multi-container Mongo + API + Next.js stack
├── nginx\default.conf.example        # Wildcard subdomain + /socket.io reverse proxy
├── server\                           # Express.js Backend API & Socket.io Server
│   ├── Dockerfile
│   ├── .env.example
│   ├── tests\runAll.js               # Node built-in test runner (`npm test`)
│   ├── src\
│   │   ├── config\db.js              # MongoDB connection
│   │   ├── models\                   # Tenant, User, Interest, Message, Notification, Payment, Report
│   │   ├── middlewares\              # tenantResolver.js, auth.js, upload.js (UPLOAD_DIR aware)
│   │   ├── controllers\              # REST business logic & fulfillment
│   │   ├── routes\                   # /api/* + /api/webhooks/payments
│   │   ├── utils\
│   │   │   ├── compatibility.js      # Match percentage calculator
│   │   │   ├── mailer.js             # Nodemailer SMTP / local JSON fallback
│   │   │   ├── paymentGateway.js     # Razorpay/Stripe order & HMAC webhook helpers
│   │   │   ├── privacy.js            # Shared photo & contact privacy filter
│   │   │   └── saasPlans.js          # Agency SaaS plan tiers
│   │   ├── seed.js                   # Sample Royal Matchmakers agency & members seeder
│   │   └── server.js                 # Express + Socket.io server entry point
│   └── package.json
│
└── client\                           # Next.js 14 App Router Frontend
    ├── Dockerfile
    ├── .env.example
    ├── app\
    │   ├── page.js                   # SaaS platform landing & agency onboarding
    │   ├── super-admin\page.js       # Platform Super Admin management portal
    │   └── tenant\[subdomain]\
    │       ├── page.js               # White-label agency homepage
    │       ├── search\page.js        # Match search, filters, compatibility % & privacy UI
    │       ├── dashboard\page.js     # Interests, unlocked contacts, shortlisted & blocked tabs
    │       ├── plans\page.js         # Membership plans, Razorpay/Stripe checkout & receipts
    │       ├── chat\page.js          # Real-time Socket.io messaging
    │       ├── profile\[id]\page.js  # Profile view, privacy gates, unlock, shortlist, block & report
    │       ├── profile\edit\page.js  # Profile editor, uploads, email OTP & change password
    │       └── admin\page.js         # Agency Admin (Overview, Members/KYC, Reports, Plans, Theme, SaaS Billing)
    ├── components\
    │   ├── AuthModal.js              # Sign In, Registration & Forgot/Reset Password OTP modal
    │   └── TenantHeader.js           # White-label header & real-time Notification Bell
    ├── lib\api.js                    # API request, upload, session & media URL helpers
    ├── middleware.js                 # Subdomain & custom domain Next.js edge routing
    └── package.json
```

---

## Core API Endpoints

* **Tenants, Agency Admin & B2B SaaS Billing (`/api/tenants`)**
  * `POST /api/tenants/onboard`, `GET /api/tenants/config/:subdomain`, `PUT /api/tenants/plans`, `PUT /api/tenants/branding`.
  * Admin oversight: `/api/tenants/admin/stats`, `/api/tenants/admin/members`, `PUT /api/tenants/admin/members/:id/status`, `/api/tenants/admin/reports`, `PUT /api/tenants/admin/reports/:id`.
  * Agency SaaS subscription upgrades: `GET /api/tenants/admin/subscription`, `POST /api/tenants/admin/subscription/create-order`, `POST /api/tenants/admin/subscription/verify-payment`.
* **Authentication & Recovery (`/api/auth`)**
  * `POST /api/auth/register` (rate-limited), `POST /api/auth/login` (rate-limited), `POST /api/auth/forgot-password` (rate-limited), `POST /api/auth/reset-password` (rate-limited), `POST /api/auth/send-email-otp`, `POST /api/auth/verify-email-otp`, `GET /api/auth/me`, `PUT /api/auth/password`.
* **Members, Privacy, Safety & Billing (`/api/users`)**
  * `GET /api/users/search`, `GET/PUT /api/users/profile` / `/:id`, photo & KYC uploads, contact unlock (`POST /api/users/:id/unlock-contact`).
  * `POST /api/users/membership/create-order`, `POST /api/users/membership/verify-payment`, `GET /api/users/membership/payments`, `POST /api/users/membership/checkout`.
  * `GET /api/users/shortlisted`, `POST /api/users/:id/shortlist`, `GET /api/users/blocked`, `POST /api/users/:id/block`, `POST /api/users/:id/report`.
* **Gateway Webhooks (`/api/webhooks`)**
  * `POST /api/webhooks/payments` — Razorpay (`x-razorpay-signature`) and Stripe (`stripe-signature`) idempotent receiver for both B2C plans and B2B SaaS upgrades.
* **Interests, Messaging & Notifications**
  * `/api/interests`, `/api/messages`, `/api/notifications`.
* **Platform Super Admin (`/api/super-admin`)**
  * `POST /api/super-admin/login` (rate-limited) and platform-wide agency oversight endpoints.

---

## Quick Start Guide

### 1. Start the Backend API Server
Ensure MongoDB is running locally at `mongodb://127.0.0.1:27017` (or configure `MONGODB_URI` in `server/.env`).

```powershell
cd "D:\matrimony saas\server"
npm run dev
```
* Backend API & Socket.io server: **http://localhost:5000**
* Health check: **http://localhost:5000/health**

### 2. Optional: Seed Sample Agency Data
```powershell
cd "D:\matrimony saas\server"
node src/seed.js
```

### 3. Start the Frontend Client
```powershell
cd "D:\matrimony saas\client"
npm run dev
```
* Platform landing & onboarding: **http://localhost:3000**
* Platform Super Admin: **http://localhost:3000/super-admin**

### 4. Run Automated Tests
```powershell
cd "D:\matrimony saas\server"
npm test
```

### 5. Docker Compose Production Stack
```powershell
cd "D:\matrimony saas"
docker compose up --build -d
```

---

## Local Demo Accounts & Portals

* **Platform Super Admin**: `superadmin@matrimonysaas.com` / `superadmin123` (configured in `server/.env`)
* **Royal Matchmakers Portal**: **http://localhost:3000/tenant/royal**
  * **Sample Members (seeded via `server/src/seed.js`)**: `ananya.sharma@sample.com` / `password123` and `arjun.nair@sample.com` / `password123`
