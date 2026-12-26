# ADTU ITMS — Security and Access Control Audit

**Audit Phase:** Phase 1 (100% Read-Only Discovery)  
**Baseline:** OWASP ASVS 5.0.0 + Live Source Code Inspection  
**Status:** `[VERIFIED]` from live repository files unless marked `[UNVERIFIED]`.

---

## 1. Critical & High Findings Summary

| Severity | ID | Finding | Verified Source Location |
|---|---|---|---|
| **CRITICAL** | `SEC-BUG-01` | **Razorpay `create-order` vs `verify-payment` / self-healing notes key mismatch.** `create-order` writes **only `snake_case`** (`user_id`, `order_type`, etc.). `verify-payment` reads **only `camelCase`** (`userId`, `type`/`purpose`) and rejects with HTTP **403**. `payment.service.ts` self-healing branch also reads `camelCase` (`notes.userId`, `notes.type`). | `src/app/api/payment/razorpay/create-order/route.ts:169-178`, `src/app/api/payment/razorpay/verify-payment/route.ts:95-107`, `src/lib/payment/payment.service.ts:183,202-203` |
| **HIGH** | `SEC-AUTH-01` | **No Firebase ID token revocation check anywhere.** Every `adminAuth.verifyIdToken(token)` call omits `checkRevoked: true`, so revoked tokens remain valid until natural expiry. | `src/lib/security/api-auth.ts:103,199`, `src/lib/security/api-security.ts:342`, ~18 direct API routes |
| **HIGH** | `SEC-EXP-01` | **Public route exposes `firestore.rules`.** `/rules-content` reads `firestore.rules` from disk on the server and renders it publicly (listed in `PUBLIC_ROUTES`). | `src/app/(marketing)/rules-content/page.tsx:15-16`, `src/proxy.ts:84` |
| **MEDIUM** | `SEC-SEC-01` | **`/api/metrics` secret fallback.** Falls back to `AM_WEBHOOK_SECRET` if `METRICS_SECRET` is unset, coupling two unrelated credentials. | `src/app/api/metrics/route.ts:105` |
| **MEDIUM** | `SEC-MFA-01` | **Zero MFA/2FA support** for privileged accounts (Admin/Moderator). No occurrences of `multiFactor`, `mfa`, `totp`, `2fa`, or `secondFactor` in `src/`. | Codebase-wide search |
| **MEDIUM** | `SEC-RL-01` | **77 of 193 API routes lack rate limiting**, including many `verifyApiAuth`/`verifyIdToken` routes, `/api/payment/webhook/razorpay`, `/api/admin/alerts`, and public read routes. | `src/app/api/**/route.ts` |
| **MEDIUM** | `SEC-CSP-01` | **Overly permissive CSP & header mismatch.** `next.config.ts` allows `'unsafe-inline' 'unsafe-eval'` in `script-src` and `ws://* wss://* ws: wss:` in `connect-src` even in production. `nginx/nginx.conf` sets `X-Frame-Options: DENY` vs Next.js `SAMEORIGIN`. | `next.config.ts:210-313`, `nginx/nginx.conf` |
| **MEDIUM** | `SEC-OBS-01` | **Security-by-obscurity route path.** `/admin/sys-renewal-config-x9k2p` relies on an obscure slug (note: real RBAC is still required; do not rely on URL secrecy). | `src/app/admin/sys-renewal-config-x9k2p/page.tsx` |
| **LOW** | `SEC-E2E-01` | **`/e2e-signin` route present in App Router.** Verify build/runtime guard prevents production abuse. | `src/app/e2e-signin/page.tsx` (`[UNVERIFIED]` prod guard) |
| **LOW** | `SEC-WS-01` | **WS Path A dead/mismatched branch.** `server/websocket-server.ts:127-143` branches on `?token=` in dev, though `server/authenticator.ts:163-176` always rejects query-param tokens. | `server/websocket-server.ts`, `server/authenticator.ts` |

---

## 2. Authentication & Session Architecture

- **Identity Provider:** Firebase Auth (`firebase@^12.19.0`, `firebase-admin@^14.5.0`). **Do NOT introduce Argon2id or custom password storage** — passwords are managed by Firebase Auth.
- **Session Model:** Client uses **IndexedDB persistence** (`browserLocalPersistence` fallback) and transmits `Authorization: Bearer <idToken>` headers. **No cookie-based sessions** (dead `__session`/`firebase-auth-token` probes were removed in `src/proxy.ts`).
- **Token Revocation Gap:** `checkRevoked: true` is omitted on all `verifyIdToken()` calls. Note: enabling it adds a network/Firebase lookup or local revocation-time check — evaluate latency tradeoff before applying globally (prioritize privileged/sensitive mutations first).
- **Proxy Perimeter (`src/proxy.ts`):**
  - Scanner path blocker (`.php`, `/wp-admin`, `/.env`, `/.git`, `/actuator` → `404`).
  - Method allowlist (`GET, POST, PUT, PATCH, DELETE, OPTIONS, HEAD`).
  - **CSRF Origin Validation:** Validates `Origin` / `Referer` against allowlist; skips webhooks/cron; allows missing Origin only when `Authorization: Bearer ` is present.
  - **In-memory IP rate limit:** 600 req/60s anon, 6000 req/60s auth (max 50k entries).

---

## 3. Authorization, RBAC & Data Isolation

- **Role Source of Truth:** PostgreSQL `users` table (no Firestore fallback). Resolved via `src/lib/security/role-cache.ts` (5m LRU, max 2000) with Redis Pub/Sub invalidation (`role_invalidate` / `itms:roles:invalidate`).
- **Active-Status Gates:** Both `withSecurity` and `verifyApiAuth` verify `isModeratorActive(uid)` and `isDriverActive(uid)`, blocking suspended accounts with `403`.
- **Moderator Permissions:** `src/lib/security/moderator-permissions.ts` (60s LRU, max 1000). Suspended moderators receive `ZERO_MODERATOR_PERMISSIONS`. Because 17 `/moderator/*` pages directly re-export `/admin/*` components, server-side `requireModeratorPermission` enforcement on every API endpoint is critical.
- **Supabase RLS Reality:**
  - All **32 / 32** tables in `COMPLETE_SCHEMA.sql` have `ENABLE ROW LEVEL SECURITY` (10 default-deny / `service_role`-only, 44 policies total).
  - **However**, Next.js API routes use a **service-role singleton** (`getSupabaseServer()`) which **bypasses RLS entirely**. Therefore API-layer authZ and ownership checks are the primary runtime isolation boundary.
- **WebSocket Isolation (`server/socket-router.ts`):**
  - Strong default-deny channel allowlist per role (`student`, `driver`, `admin`/`moderator`, `server`).
  - Student presence validation against PG + shift compatibility (`4403 SHIFT_MISMATCH`).
  - Bounded **15s PG entitlement revalidation** (`heartbeat-service.ts`) independent of Redis — closes revoked/expired/reassigned sockets with `4401`.
  - `WS_PRIVILEGED_TOKEN` verified with `crypto.timingSafeEqual`; startup fails if missing/`__server__` in production.

---

## 4. Secrets, SQL Injection & Dependencies

- **Secrets:** Zero `NEXT_PUBLIC_*` matches for `SECRET|PRIVATE|PASSWORD|SERVICE_ROLE|WEBHOOK|SIGNING|ADMIN_KEY|ENCRYPTION` in `src/` or `server/`. `src/lib/env-validator.ts` classifies secrets cleanly.
- **SQL Injection:** Zero raw `pg` / `new Pool` / `executeRaw` / `queryRaw` imports in `src/` or `server/`. All DB queries use Supabase JS parameterized builder or RPCs.
- **Cron Auth:** `verifyCronAuth` / `withCronSecurity` are fail-closed with `crypto.timingSafeEqual` on `Authorization: Bearer <CRON_SECRET>`.
- **Firestore Rules (`firestore.rules`):** Blocks client read/write on all migrated domain collections with a catch-all deny. Only `settings`/`config` (auth read) and `feedbacks` (owner read/create) are accessible.
- **Dependency Vulnerabilities:** `[UNVERIFIED]` — `npm audit` was not run during this strictly read-only phase.

---

## 5. Payment Security & Consistency

- **Signature Verification:** `verifyRazorpaySignature` and `/api/payment/webhook/razorpay` use HMAC-SHA256 + `crypto.timingSafeEqual`.
- **Amount & Currency Binding:** Webhook fetches authoritative order from Razorpay (`502` on failure for retry), binds integer paise amount & `INR` currency (`400` fail-closed).
- **Pre-Checkout Persistence:** `create-order` writes `Pending` row to `public.payments` before returning order ID.
- **Concurrency & Idempotency:** In-process `inFlightPayments` Map deduplication + durable Supabase checks (`isPaymentProcessed`, `Duplicate_Pending_Refund`, `Captured_Pending_Review`, `idx_payments_one_completed_per_session`, `idx_payments_unique_razorpay_payment_id`, `protect_completed_payments_trigger`).
- **Receipt Crypto:** RSA-2048 (`RSA-SHA256`) signed canonical JSON + `ADTU-R2-` QR code; HTML-escaped prior to Puppeteer PDF rendering; ownership/permission enforced on `GET /api/payment/receipt/[paymentId]`.
- **Note on Ledger / Challan:** No double-entry journal table or `challan` workflow exists; payments use an immutable append-only `payments` table with `Offline` method approval.
- **Note on `payment/recover` Throttle:** `src/app/api/payment/recover/route.ts` Upstash `fetch()` has no timeout, fails open on HTTP errors, and its fallback `localCache` Map has no TTL pruning.
