<div align="center">
  <img src="./public/adtu-itms-logo.png" alt="AdtU ITMS Logo" width="112" height="112" />

  <h1>AdtU ITMS</h1>
  <p><strong>Assam down town University — Intelligent Transport Management System</strong></p>
  <p>Real-time campus bus tracking, digital QR boarding passes, fleet dispatch, payments, and an Android app built automatically with Capacitor &amp; GitHub Releases.</p>

  <p>
    <a href="https://nextjs.org/"><img src="https://img.shields.io/badge/Next.js-16.5.1-000000?style=flat&logo=nextdotjs" alt="Next.js 16" /></a>
    <a href="https://react.dev/"><img src="https://img.shields.io/badge/React-19.2.8-61DAFB?style=flat&logo=react&logoColor=black" alt="React 19" /></a>
    <a href="https://www.typescriptlang.org/"><img src="https://img.shields.io/badge/TypeScript-6.0-3178C6?style=flat&logo=typescript&logoColor=white" alt="TypeScript" /></a>
    <a href="https://tailwindcss.com/"><img src="https://img.shields.io/badge/Tailwind_CSS-4.3.3-06B6D4?style=flat&logo=tailwindcss&logoColor=white" alt="Tailwind CSS 4" /></a>
    <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-22_LTS-339933?style=flat&logo=nodedotjs&logoColor=white" alt="Node.js 22" /></a>
    <a href="https://capacitorjs.com/"><img src="https://img.shields.io/badge/Capacitor-8_(Android)-119EFF?style=flat&logo=capacitor&logoColor=white" alt="Capacitor 8 Android" /></a>
  </p>
  <p>
    <a href="https://www.postgresql.org/"><img src="https://img.shields.io/badge/PostgreSQL-16_(Supabase_RLS)-336791?style=flat&logo=postgresql&logoColor=white" alt="PostgreSQL Supabase" /></a>
    <a href="https://redis.io/"><img src="https://img.shields.io/badge/Redis-7_(Pub%2FSub)-DC382D?style=flat&logo=redis&logoColor=white" alt="Redis 7" /></a>
    <a href="https://firebase.google.com/"><img src="https://img.shields.io/badge/Firebase-Auth_%26_FCM-FFCA28?style=flat&logo=firebase&logoColor=black" alt="Firebase Auth & FCM" /></a>
    <a href="https://sentry.io/"><img src="https://img.shields.io/badge/Sentry-Monitoring-362D59?style=flat&logo=sentry&logoColor=white" alt="Sentry" /></a>
    <a href="https://vitest.dev/"><img src="https://img.shields.io/badge/Tests-846%2F846_Passing-16A34A?style=flat&logo=vitest&logoColor=white" alt="Vitest 846 Passing" /></a>
    <a href="https://github.com/Dhiman07-cyber/AdtU_ITMS/actions"><img src="https://img.shields.io/badge/Pages_Built-233-6366F1?style=flat" alt="233 Routes Built" /></a>
  </p>
  <p>
    <a href="https://adtu-itms.vercel.app"><strong>Live Web App</strong></a> ·
    <a href="https://github.com/Dhiman07-cyber/AdtU_ITMS/releases/latest"><strong>Download Android APK (COOL ITMS)</strong></a> ·
    <a href="./docs/README.md"><strong>Documentation Hub</strong></a>
  </p>
</div>

---

## Overview

**AdtU ITMS** is a full-stack university transit management and live bus tracking platform built for **Assam down town University (Panikhaiti, Guwahati)**. It connects **students**, **drivers**, **moderators**, and **administrators** in a single platform covering live GPS tracking, waiting-flag pickup coordination, digital QR boarding passes, fee payments, seat allocation, and fleet monitoring.

- **Web App**: Next.js 16 (App Router + Turbopack) + React 19 + Tailwind CSS 4 deployed on Vercel.
- **Mobile App (`COOL ITMS`)**: Capacitor 8 Android shell built automatically via GitHub Actions and published to **GitHub Releases**.
- **Realtime Engine**: Dedicated Node.js WebSocket server (`server/`, port `3001`) backed by Redis 7 Pub/Sub.
- **Database & Security**: PostgreSQL 16 (Supabase with Row-Level Security & atomic RPCs), Firebase Auth/FCM, Razorpay, Sentry, Prometheus & Grafana.

---

## Role-Based Portals

| Portal | Route | Core Capabilities |
|---|---|---|
| **Student** | `/student` | Live bus map & ETA, raise waiting flags, digital QR bus pass, trip-start push alerts (FCM), online/offline renewals |
| **Driver** | `/driver` | Single-device trip start/end, live GPS broadcasting, waiting queue with accept/reject/block (TTL), QR pass scanner |
| **Moderator** | `/moderator` | Granular 6-category RBAC permissions (including `canManagePickupBlocks`), application review, offline payment verification, fleet map |
| **Admin** | `/admin` | Smart seat/bus/route allocation with rollback, live fleet map with active trips & blocks tab, academic calendar, pricing, audit logs |

---

## High-Level Architecture

```text
  Web Browsers & COOL ITMS Android App (Capacitor 8)
                         │
                   HTTPS / WSS
                         ▼
        ┌────────────────────────────────┐
        │   Next.js 16 + React 19 App    │   Vercel / Docker (:3000)
        │   API Routes · Proxy · SSR     │
        └────────┬──────────────┬────────┘
                 │              │
                 ▼              ▼
    ┌──────────────────┐   ┌────────────────────┐
    │  WebSocket (ws1) │   │  PostgreSQL 16 DB  │
    │  Node.js (:3001) │   │  Supabase + RLS    │
    └────────┬─────────┘   └────────────────────┘
             │
             ▼
    ┌──────────────────┐
    │  Redis 7 (RAM)   │   Pub/Sub · Live GPS · Ephemeral Pickup Pins
    └──────────────────┘
```

- **Privacy by design**: Student waiting-flag coordinates stay strictly in non-persistent Redis memory (`save=""`, `appendonly="no"`) and are never written to PostgreSQL.
- **Core stack highlights**: Next.js 16 App Router, React 19, TypeScript, Tailwind CSS 4, MapLibre GL + PMTiles, Supabase PostgreSQL, Redis 7, Firebase Auth & FCM, Razorpay, Cloudinary, Sentry, Prometheus + Grafana.

---

## Documentation Hub

The `README` is the entry point; deep architecture, security, database, and operational guides live in [`docs/`](./docs/README.md):

| Section | Guide | What You'll Find |
|---|---|---|
| **Start Here** | [`docs/00 - Master Index & Reading Roadmap/`](./docs/00%20-%20Master%20Index%20%26%20Reading%20Roadmap/README.md) | Problem statement, capacity math, VPS cost engineering, full component justification |
| **Trip & Live GPS** | [`docs/01-trip-lifecycle/`](./docs/01-trip-lifecycle/README.md) | Trip state machine, WebSocket cluster, GPS ingress, Redis guard, waiting flags |
| **Payments & Passes** | [`docs/02-payments-and-subscriptions/`](./docs/02-payments-and-subscriptions/README.md) | Razorpay webhooks, ledger integrity, offline challans, QR boarding passes |
| **Identity & RBAC** | [`docs/03-identity-and-access/`](./docs/03-identity-and-access/README.md) | Firebase Auth + PostgreSQL roles, moderator permissions matrix, device sessions |
| **Students & Allocation** | [`docs/04-students-and-allocation/`](./docs/04-students-and-allocation/README.md) | Applications, smart seat allocation, reassignments, academic calendar & crons |
| **Operations & Monitoring** | [`docs/05-operations-and-observability/`](./docs/05-operations-and-observability/README.md) | Prometheus metrics, Grafana dashboards, incident runbooks, fleet operations |
| **Verification & Evidence** | [`docs/06-evidence-and-verification/`](./docs/06-evidence-and-verification/README.md) | System invariants ledger, test matrices, security decisions, reliability review |
| **Admin Configuration** | [`docs/07-admin-system-configuration/`](./docs/07-admin-system-configuration/README.md) | Academic deadlines, fee revisions, system settings, maintenance mode |
| **Performance & Security** | [`docs/08-performance-and-security/`](./docs/08-performance-and-security/README.md) | Route rendering audit, caching tiers, fail-closed security boundaries |
| **Production Readiness** | [`docs/production-readiness/`](./docs/production-readiness/SYSTEM_ARCHITECTURE.md) | Executive summary, DB/Redis/security audits, API & route inventories |

---

## Android App (`COOL ITMS` — Capacitor 8)

No Android Studio is required. Every push to `main` runs [`.github/workflows/android-apk.yml`](./.github/workflows/android-apk.yml) to build and publish an installable APK to **GitHub Releases**:

1. Open [**Releases**](https://github.com/Dhiman07-cyber/AdtU_ITMS/releases/latest).
2. Download **`COOL-ITMS-2026-latest.apk`** onto your Android phone.
3. Open the file, allow *"Install from this source"*, launch **COOL ITMS**, and grant Location / Camera / Notification permissions when prompted.

> Optional: Add `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, and `ANDROID_KEY_PASSWORD` as GitHub repository secrets to automatically publish signed release APKs instead of debug-signed APKs.

---

## Quick Start & Commands

```bash
# Install dependencies
npm install

# Start local Redis + WebSocket server (Docker)
npm run docker:infra

# Start Next.js dev server
npm run dev:next

# Verify types, lint, tests, and production build
npx tsc --noEmit
npx tsc --noEmit --project server/tsconfig.json
npm run lint
npm run test:run
npm run build

# Sync Capacitor Android shell after config changes
npm run cap:sync
```

---

## Environment Configuration

Create a `.env` file in the project root (never commit `.env` or private keys):

```env
# App & WebSocket
NEXT_PUBLIC_APP_URL=http://localhost:3000
NEXT_PUBLIC_WS_URL=ws://localhost:3001
WS_PORT=3001
WS_PRIVILEGED_TOKEN=replace-with-strong-random-secret

# Redis (non-persistent RAM-only instance shared by WS Pub/Sub & pickup pins)
REDIS_URL=redis://127.0.0.1:6379
PICKUP_REDIS_URL=redis://127.0.0.1:6379

# Supabase (PostgreSQL 16)
NEXT_PUBLIC_SUPABASE_URL=https://your-project.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=your-anon-key
SUPABASE_SERVICE_ROLE_KEY=your-service-role-key
SUPABASE_DB_URL=postgresql://postgres:password@host:5432/postgres

# Firebase Auth & FCM
NEXT_PUBLIC_FIREBASE_API_KEY=your-api-key
NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN=your-project.firebaseapp.com
NEXT_PUBLIC_FIREBASE_PROJECT_ID=your-project-id
NEXT_PUBLIC_FIREBASE_APP_ID=your-app-id
NEXT_PUBLIC_FIREBASE_VAPID_KEY=your-vapid-key
FIREBASE_CLIENT_EMAIL=firebase-adminsdk@your-project.iam.gserviceaccount.com
FIREBASE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"

# Razorpay & Cloudinary
RAZORPAY_KEY_ID=rzp_test_...
RAZORPAY_KEY_SECRET=...
RAZORPAY_WEBHOOK_SECRET=...
NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME=...
CLOUDINARY_API_KEY=...
CLOUDINARY_API_SECRET=...

# Sentry Monitoring (optional locally, recommended in production)
NEXT_PUBLIC_SENTRY_DSN=
SENTRY_DSN=
SENTRY_AUTH_TOKEN=

# Capacitor (optional override; defaults to https://adtu-itms.vercel.app)
CAPACITOR_SERVER_URL=https://adtu-itms.vercel.app

# Security, Email & Crons
ADMIN_EMAIL=transport-admin@adtu.edu.in
CRON_SECRET=replace-with-strong-random-secret
ENCRYPTION_SECRET_KEY=replace-with-32-byte-secret
SIGNING_SECRET_KEY=replace-with-32-byte-secret
RECEIPT_SIGNING_SECRET=replace-with-32-byte-secret
```

---

## Maintainers & Contributors

Built together by:

| Contributor | GitHub |
|---|---|
| **Dhiman Saikia** | [@Dhiman07-cyber](https://github.com/Dhiman07-cyber) |
| **Nayandeep Goswami** | [@NayandG07](https://github.com/NayandG07) |

Support the project via [PayPal](https://paypal.me/ndg8876).

---

## Contributing

1. Create a feature branch from `main` (`git switch -c feat/your-change`).
2. Keep changes focused and preserve existing RLS, auth, and trip-lock invariants.
3. Run `npx tsc --noEmit`, `npm run lint`, and `npm run test:run` before opening a pull request.
4. All PRs to `main` are automatically validated by [CI](./.github/workflows/ci.yml) (TypeScript, ESLint, Vitest, Gitleaks secret scan, and npm audit).

---

<div align="center">
  Built for <strong>Assam down town University (Panikhaiti, Guwahati)</strong> · Institutional Proprietary
</div>
