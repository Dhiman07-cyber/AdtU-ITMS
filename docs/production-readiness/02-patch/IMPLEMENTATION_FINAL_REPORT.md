# ADTU ITMS — Final Production Optimization, Security & Reliability Implementation Report

**Date:** 2026-12-26  
**Branch / Baseline Commit:** `main` @ `c75519edb756655c8f687362c4427057f3984063`  
**Execution Mode:** Repository-first, evidence-driven, minimal safe changes (zero architectural churn, zero new packages, zero new Redis caching layers, zero schema mutations).

---

## 1. Executive Summary

- **What was actually fixed & verified:**
  1. **Critical Razorpay order-notes mismatch (`WS1`):** Created typed normalizer `src/lib/payment/razorpay-order-notes.ts` (+ 4 unit tests) accepting canonical `snake_case` with backward-compatible legacy `camelCase` fallback, without fabricating missing values. Wired into `verify-payment/route.ts`, `payment/recover/route.ts`, and `payment.service.ts`.
  2. **Payment recovery timeout & memory leak (`WS1`/`WS5`):** Added `AbortSignal.timeout(1500)` to Upstash `fetch()` and bounded/TTL-pruned `localCache` (`MAX_LOCAL_CACHE_SIZE = 2000`) in `src/app/api/payment/recover/route.ts`.
  3. **Metrics secret decoupling (`WS1`):** Removed `AM_WEBHOOK_SECRET` fallback in `src/app/api/metrics/route.ts:102` (fails closed unless `METRICS_SECRET` is configured or caller authenticates as `admin`).
  4. **Alertmanager inhibition label fix (`WS2`):** Aligned `alertmanager/alertmanager.yml` `inhibit_rules` from `'P0'`/`'P1'` to `'critical'`/`'warning'` to match active routes and Prometheus rules.
  5. **Silent `sonner` toast delivery (`WS4`):** Mounted `<Toaster position="top-right" richColors closeButton />` once in `src/app/layout.tsx`, preserving `ToastProvider` and all existing UI foundations untouched.
  6. **Existing Redis correctness defects (`WS5`):**
     - Stopped duplicate publishing on `itms:roles:invalidate` in `src/lib/security/role-cache-redis.ts` (subscribers retain both channels for backward compatibility).
     - Converted `memFlagsHydrated` in `src/domains/gps/services/gps-redis-guard.ts` from unbounded `Set<string>` to expiring `Map<string, number>` (1800s TTL matching Redis `EX 1800`).
     - Added `redis.call('EXPIRE', KEYS[1], 7200)` in `updateRedisActiveFlag` inside `src/domains/gps/services/gps-redis-guard.ts`.
- **What was deliberately skipped/deferred:** No new Redis caching layer, no new npm packages, no schema/index changes, no deployment-file edits for unconfirmed hosting paths (`cd.yml`, `rollback-compose.ts`), no speculative code splitting or DB query rewrites without live runtime measurements.

---

## 2. Current-State Verification (`WS0`)

| Audit Finding | Live Check Result | Action |
|---|---|---|
| Razorpay `snake_case` vs `camelCase` | **Still present** in `verify-payment`, `payment/recover:328,368`, and 25+ lines of `payment.service.ts` | **FIXED (`WS1`)** |
| `AM_WEBHOOK_SECRET` reused as `METRICS_SECRET` | **Still present** at `src/app/api/metrics/route.ts:105` | **FIXED (`WS1`)** |
| `payment/recover` Upstash no timeout / unbounded Map | **Still present** | **FIXED (`WS1`/`WS5`)** |
| `alertmanager.yml` `P0`/`P1` mismatch | **Still present** | **FIXED (`WS2`)** |
| `sonner` imported in 23 files w/ no `<Toaster />` | **Still present** | **FIXED (`WS4`)** |
| `role_invalidate` double-publish | **Still present** | **FIXED (`WS5`)** |
| `memFlagsHydrated` no in-memory TTL | **Still present** | **FIXED (`WS5`)** |
| `updateRedisActiveFlag` missing `EXPIRE` | **Still present** | **FIXED (`WS5`)** |
| `reassign-students:313` "N+1 insert loop" | **Reconciled — NOT an N+1!** It is a 3-attempt retry loop around one bulk `reassignment_logs` insert | **KEEP** (no change) |
| `admin/dashboard-counts` "policy → fee waterfall" | **Reconciled — true data dependency** (`getCurrentBusFee` needs `academicPolicy.academic_cycle_start_year`) | **KEEP** (no change) |
| `realtime_driver_locations` in `/api/health/db` | **Only reference in entire repo** (`COMPLETE_SCHEMA.sql`: 0 hits) | **DEFERRED** (verify live DB first) |
| `waiting_flags` duplicate unique partial indexes | Both exist in `COMPLETE_SCHEMA.sql` (L5996, L6002) | **SKIP** (never drop index without live plans) |
| `/e2e-signin` production guard | Already calls `notFound()` when `NODE_ENV === 'production' && NEXT_PUBLIC_E2E_STAGING !== 'true'` | **KEEP** |
| Baseline `tsc --noEmit` (app) | **1 pre-existing error:** `src/app/(auth)/apply/form/page.tsx(2051,28): error TS2552: Cannot find name 'Clock'.` | Preserved untouched & documented |
| Baseline `tsc -p server/tsconfig.json --noEmit` | **0 errors** | Clean |
| Baseline `npm audit --omit=dev` | **31 vulnerabilities** (11 moderate, 18 high, 2 critical; includes transitive `zod` via `puppeteer`/`chromium-bidi`) | Reported; no blind `--force` upgrade |

---

## 3. Decision Register Summary (48 Recommendations)

- **FIX (implemented in this pass):** #19 (Toast delivery — mounted `<Toaster />`), #22 (`METRICS_SECRET` decoupling), #36 (Idempotency/Razorpay notes mismatch), #40 (`payment/recover` timeout), #43 (`alertmanager.yml` inhibition labels), existing Redis defects under #1 (`role_invalidate` dedup, `memFlagsHydrated` TTL, `updateRedisActiveFlag` TTL refresh).
- **KEEP (already working / preserved intact):** #11 (Supabase PostgREST), #12 (42 `loading.tsx` + skeletons), #15 (responsive layout), #17 (page transitions + reduced-motion), #18 (`ThemeProvider` + anti-FOUC), #20 (RHF + Zod), #21 (smart-allocation undo), #23 (RBAC + active status), #24 (Supabase parameterized SQL/RPCs), #28 (RLS 32/32 tables), #29 (HMAC `timingSafeEqual` webhooks), #32 (10 crons + WS timers), #38 (structured logging), #45 (`system_settings`/env flags).
- **NOT APPLICABLE:** #26 (Secure cookies — Firebase Bearer token model), #48 (Argon2id — Firebase Auth manages passwords).
- **CONDITIONAL / DEFERRED (awaiting live measurements or operator confirmation):** #2 (debouncing audit), #3/#4 (raw `<img>` & asset WebP conversion), #5 (keyset pagination), #6 (remaining batch RPCs), #7 (Nginx Brotli), #8 (versioned PMTiles cache headers), #9 (live `EXPLAIN` & indexes), #10 (bundle analysis/code splitting), #13 (optimistic updates), #14 (live CLS), #16 (empty states), #25 (selective RL on remaining routes), #27 (Firebase-native MFA), #30 (targeted CVE upgrades after compatibility testing), #31/#33/#34 (horizontal WS scaling/statelessness/LB), #35 (circuit breakers), #37 (verify live Supabase backup tier + restore drill), #39 (OTel), #41 (CI smoke subset), #42 (`rollback-compose.ts` pending confirmation of active host), #44 (error tracking sink), #46 (`/api/health/db` pending live DB check), #47 (`cd.yml` pending active topology confirmation).

---

## 4. Files Changed by This Implementation

### Newly Created Source & Test Files (2)
- `src/lib/payment/razorpay-order-notes.ts` — typed `snake_case` + legacy `camelCase` Razorpay order-notes reader/expander (never invents missing values).
- `src/lib/payment/__tests__/razorpay-order-notes.test.ts` — 4 unit tests covering canonical `snake_case`, legacy `camelCase`, missing-field non-fabrication, and expansion compatibility.

### Modified Existing Files (8)
*(Note: 5 of these already had pre-existing working-tree modifications in the WS0 baseline; only 3 — `alertmanager/alertmanager.yml`, `src/app/api/payment/recover/route.ts`, `src/lib/security/role-cache-redis.ts` — were newly dirtied by this task.)*
1. `src/app/api/payment/razorpay/verify-payment/route.ts` — switched to `normalizeRazorpayOrderNotes(orderDetails.notes)`, removed unused `noteString`.
2. `src/app/api/payment/recover/route.ts` — switched ownership/purpose checks to `normalizeRazorpayOrderNotes`, added `AbortSignal.timeout(1500)` on Upstash `fetch`, bounded/pruned `localCache` (`MAX_LOCAL_CACHE_SIZE = 2000`).
3. `src/lib/payment/payment.service.ts` — normalized incoming `notes` via `expandRazorpayOrderNotes(rawNotes)` at `executeProcessCapturedPayment` entry.
4. `src/app/api/metrics/route.ts` — removed `AM_WEBHOOK_SECRET` fallback from `METRICS_SECRET`.
5. `alertmanager/alertmanager.yml` — changed `inhibit_rules` from `'P0'`/`'P1'` to `'critical'`/`'warning'`.
6. `src/app/layout.tsx` — mounted `<Toaster position="top-right" richColors closeButton />` from `sonner` once.
7. `src/lib/security/role-cache-redis.ts` — removed duplicate `PUBLISH` on `itms:roles:invalidate` (subscribers remain subscribed to both channels).
8. `src/domains/gps/services/gps-redis-guard.ts` — converted `memFlagsHydrated` to TTL-bounded `Map<string, number>` (1800s) and added `EXPIRE 7200` inside `updateRedisActiveFlag`.

---

## 5. Shared Impact Checked

- **Razorpay flow:** `create-order` (canonical writer unchanged), `verify-payment`, `payment/recover`, `payment.service.ts`, `webhook/razorpay` (HMAC + paise/INR binding unchanged), `razorpay-order-notes.ts`.
- **Role invalidation:** `role-cache-redis.ts` publisher + both `role-cache-redis.ts` and `server/redis-broadcast.ts` subscribers (both retain dual-channel subscribe).
- **GPS / waiting flags:** `gps-redis-guard.ts` fast-path hydration and `updateRedisActiveFlag` TTL refresh (all pickup eligibility, corridor projection, PT429, one-active-request, no PT430, no per-trip quota, and `PICKUP_REDIS_URL` privacy invariants preserved 100%).
- **Root UI layout:** `ToastProvider` untouched; `<Toaster />` added alongside without replacing theme, skeletons, error boundaries, or `SmoothScrollProvider`.

---

## 6. Database Impact

- **NONE.** Zero SQL migrations, zero index creations/drops, zero RLS changes, zero table edits, zero live DB mutations.

---

## 7. Redis Impact

- **Explicit confirmation:** **NO new Redis caching layer, NO student/driver dashboard caching, NO route/bus L2 caching, and NO new Redis client library were introduced.**
- Only 3 verified correctness defects in existing Redis paths were fixed:
  1. `role-cache-redis.ts`: eliminated duplicate publish on `itms:roles:invalidate`.
  2. `gps-redis-guard.ts`: `memFlagsHydrated` now expires after `1800s` matching Redis TTL; `updateRedisActiveFlag` refreshes `EXPIRE 7200`.
  3. `payment/recover/route.ts`: Upstash REST `fetch` now has `AbortSignal.timeout(1500)` and bounded/pruned fallback `localCache`.

---

## 8. UI Preservation

- Preserved **all** 42 route-level `loading.tsx` files, `skeleton.tsx`, `ThemeProvider`, dark mode, anti-FOUC inline script, `PageTransition`, reduced-motion rules, responsive layouts, and error boundaries.
- Added only `<Toaster position="top-right" richColors closeButton />` in `src/app/layout.tsx` so the 23 existing `sonner` toast call sites deliver visible feedback.

---

## 9. Security Changes

- Payment ownership/purpose checks now work against canonical `snake_case` Razorpay orders while keeping legacy `camelCase` support, strict fail-closed `400`/`403`/`502`, paise/INR binding, and `timingSafeEqual` HMAC verification intact.
- `/api/metrics` bearer auth no longer falls back to `AM_WEBHOOK_SECRET`.
- `/api/payment/recover` Upstash call bounded to `1500ms` with bounded in-memory throttle fallback.

---

## 10. Test & Verification Results (Exact Executed Commands)

| Command | Result | Details |
|---|---|---|
| `npx vitest run src/lib/payment/__tests__/razorpay-order-notes.test.ts src/app/api/metrics/route.test.ts src/domains/payment/__tests__/payment-verification.test.ts src/lib/payment/__tests__/fee-snapshot.test.ts server/privileged-guard.test.ts server/websocket-server.test.ts` | **PASS (exit 0)** | **6/6 files, 47/47 tests passed** (16.80s) |
| `npx vitest run src/lib/payment/__tests__/razorpay-order-notes.test.ts src/lib/payment/__tests__/duplicate-payment-lifecycle.test.ts src/lib/services/__tests__/payments-adversarial-verification.test.ts src/domains/gps/__tests__/reconcile-pickup-cleanup.test.ts src/domains/gps/__tests__/recover-pickup-point.test.ts` | **PASS (exit 0)** | **5/5 files, 37/37 tests passed** (1.83s) |
| `npx tsc -p server/tsconfig.json --noEmit` | **PASS (exit 0)** | **0 errors** |
| `npx tsc --noEmit` (app, post-fix) | **1 pre-existing error** | Only `src/app/(auth)/apply/form/page.tsx(2051,28): error TS2552: Cannot find name 'Clock'.` (**0 new errors introduced**) |
| `npm audit --omit=dev` | **Reported** | 31 vulnerabilities (11 moderate, 18 high, 2 critical) |

*(Note: Live-integration scripts, Playwright E2E, and `next build` were NOT executed in this pass.)*

---

## 11. Performance Results

- Runtime metrics (LCP, INP, CLS, API p50/p95/p99, DB `EXPLAIN ANALYZE`, Redis RTT, JS bundle size): **`NOT MEASURED`** (no live/staging environment available).
- Source-code improvements made: eliminated duplicate role-invalidation Redis publishes (50% fewer Redis Pub/Sub invalidations per role change), bounded `payment/recover` `localCache` memory growth, prevented indefinite hangs on Upstash REST calls.

---

## 12. Deployment, Recovery & Known Limitations

- **Active production topology:** `[UNVERIFIED]` (repo contains Vercel, Docker Compose, Render, and AWS Terraform configs). Operator must confirm active path before editing `.github/workflows/cd.yml` or `scripts/rollback-compose.ts`.
- **Supabase live checks still required:** Verify `SELECT to_regclass('public.realtime_driver_locations')` before touching `/api/health/db`; verify Supabase backup/PITR tier and run a restore drill in non-production.
- **Dependencies:** Review `npm audit --omit=dev` output (31 vulnerabilities) and perform targeted compatible upgrades in a dedicated PR.
- **Pre-existing TS error:** Fix missing `Clock` import in `src/app/(auth)/apply/form/page.tsx:2051` when working on the application form.

---

## 13. Git Safety Verification

- **WS0 baseline:** `main` @ `c75519edb756655c8f687362c4427057f3984063`, `350` pre-existing modified/deleted tracked files (`439` `git status --short` lines).
- **Zero** destructive Git commands run; **all** pre-existing user changes preserved untouched.
- **Newly dirtied tracked files (compared against WS0 baseline):** `alertmanager/alertmanager.yml`, `src/app/api/payment/recover/route.ts`, `src/lib/security/role-cache-redis.ts`.
- **Pre-existing dirty tracked files with surgical edits by this task:** `src/app/api/metrics/route.ts`, `src/app/api/payment/razorpay/verify-payment/route.ts`, `src/app/layout.tsx`, `src/domains/gps/services/gps-redis-guard.ts`, `src/lib/payment/payment.service.ts`.
- **New untracked files added by this task:** `src/lib/payment/razorpay-order-notes.ts`, `src/lib/payment/__tests__/razorpay-order-notes.test.ts`, `docs/production-readiness/02-patch/IMPLEMENTATION_FINAL_REPORT.md` (alongside Phase 1 docs under `docs/production-readiness/`).

---

## 14. Workstream Final Status

| Workstream | Status |
|---|---|
| `WS0` — Current-state verification & baseline | **Completed** (live runtime metrics marked `NOT MEASURED`) |
| `WS1` — Critical payment correctness & security | **Completed** (Razorpay notes, `payment/recover` timeout/prune, `METRICS_SECRET` fix; CVE upgrades & selective `checkRevoked` deferred/operator-gated) |
| `WS2` — Reliability & deployment correctness | **Partially Completed** (`alertmanager.yml` fixed; `/api/health/db`, `cd.yml`, `rollback-compose.ts`, backups/restore gated on live topology/DB verification) |
| `WS3` — Backend & DB efficiency | **Deferred** (reconciled `reassign-students` & `dashboard-counts` as non-bugs; schema/projection/index changes await live `EXPLAIN ANALYZE`) |
| `WS4` — Frontend UX & assets | **Completed (Toast fix)** (`<Toaster />` mounted; UI foundations preserved; image conversion & bundle splitting await live metrics) |
| `WS5` — Existing Redis/real-time reliability | **Completed** (duplicate publish fixed, `memFlagsHydrated` TTL fixed, `updateRedisActiveFlag` `EXPIRE` added; zero new Redis caches) |
| `WS6` — Conditional/deferred architecture | **Skipped by design** (no demonstrated unmet requirement) |

---

## 15. WS1/WS2 Closure Verification Addendum (2026-12-26)

### 15.1 Priority 1 — Clean TypeScript Verification
- Fixed missing `Clock` import from `lucide-react` in `src/app/(auth)/apply/form/page.tsx:51-58`.
- **`npx tsc --noEmit` (app):** **`APP_TSC_EXIT=0`** (0 errors).
- **`npx tsc -p server/tsconfig.json --noEmit` (server):** **`SRV_TSC_EXIT=0`** (0 errors).

### 15.2 Priority 2 — Production Build & Full Vitest Regression Suite
- **`npm run build` (Next.js 16.5.1 Turbopack):** **`BUILD_EXIT=0`** — compiled in 105s, TypeScript passed in 105s, `233/233` static pages generated in 6.1s.
- **`npm run test:run` (full Vitest suite):** **`101/104` test files passed, `813/823` tests passed** (59.42s). All **3 failing files are pre-existing** (none caused by our edits):
  1. `src/domains/application/__tests__/cross-pillar-lifecycle-integration.test.ts:258` — old assertion expects `camelCase` (`durationYears`, `userId`) from `create-order`, while live `create-order` emits canonical `snake_case` (`duration_years`, `user_id`, `order_type`, etc.). *(Independently confirms our Razorpay notes finding!)*
  2. `src/app/api/payment/receipt/[paymentId]/route.test.ts` — `vi.mock('@/lib/services/receipt.service')` omits `formatReceiptCode`.
  3. `src/lib/__tests__/forensic-waves-remediation.test.ts:50` — asserts older SQL `REVOKE EXECUTE` text in `COMPLETE_SCHEMA.sql`.
- **Not run in this environment:** Playwright E2E and `tests/live-integration/*` (require running app/WS servers, staging DB, and credentials).

### 15.3 Priority 3 — Toast Architecture Verification
- Verified across `src/` (excluding tests): **`0` application components import both `useToast`/`ToastProvider` and `sonner`**. Only `src/app/layout.tsx` imports both to mount them.
- Mounting `<Toaster />` alongside `ToastProvider` serves distinct, non-competing call sites (`customOnly`: `61` files, `sonnerOnly`: `23` callers). No rewrite needed.

### 15.4 Priority 4 — Critical & High `npm audit --omit=dev` Analysis
- Exact JSON audit totals: **`33` total** (`2` critical, `18` high, `12` moderate, `1` low).
- **Smallest compatible non-breaking upgrades (recommended dedicated PR, NO `--force`):**
  - **CRITICAL (direct):** `maplibre-gl` (`<5.24.1` → `>=5.24.1`, XSS sanitizer bypass in `DOM.sanitize()`).
  - **CRITICAL (transitive):** `websocket-driver` (`<=0.8.2`, DoS/message corruption).
  - **HIGH (direct):** `ws` (`8.0.0 - 8.22.2`, pong memory-exhaustion DoS — high relevance for WS relay), `zod` (`<4.6.6`, memory exhaustion on oversized collections; also resolves transitive `chromium-bidi` → `puppeteer` → `puppeteer-core`).
  - **HIGH (transitive, non-breaking):** `@fastify/busboy`, `axios`, `brace-expansion`, `dompurify`, `es-toolkit`, `follow-redirects`, `re2js`, `sharp` (currently overridden at `^0.35.0`), `source-map-js`.
- **HIGH requiring SemVer-major (defer to dedicated compatibility test PR):** `firebase` `12.x` → `13.5.1` (`@grpc/grpc-js` inside `@firebase/firestore`; low immediate browser impact since `0` client Firestore imports exist across `src/`).

### 15.5 Priorities 5–6 — Remaining Operator Gates (Unchanged)
- **Active deployment topology & DB/backups:** Confirm Vercel vs Docker Compose vs Render vs AWS; run `SELECT to_regclass('public.realtime_driver_locations')` before editing `/api/health/db`; verify Supabase backup/PITR tier and run a non-production restore drill.
- **Selective `checkRevoked: true`:** Recommended only for privileged/high-risk mutations (admin permission/role changes, account deletions, payments) after measuring added Firebase lookup latency — do not apply globally blindly.

---

## 16. Dependency Security Pass, Test Reconciliation & Docker Status (2026-12-26)

### 16.1 Targeted Non-Breaking Dependency Security Updates (`NPM_INSTALL_EXIT=0`, NO `--force`)
Updated `package.json` + `package-lock.json` (`removed 1 package, changed 23 packages`; `firebase` intentionally kept on `^12.19.0`):

| Package | Before | After | Type | Status |
|---|---|---|---|---|
| `maplibre-gl` | `5.24.0` | **`5.24.2`** | Direct (`5.x`) | **CRITICAL** sanitizer XSS fixed |
| `websocket-driver` | `0.7.5` | **`0.8.3`** | Transitive via `firebase -> faye-websocket` (`overrides`) | **CRITICAL** & `<0.8.3` advisories fixed |
| `ws` | `8.21.1` | **`8.23.4`** | Direct (`8.x`, deduped into `puppeteer-core`) | **HIGH** pong DoS fixed |
| `zod` | `4.4.3` | **`4.6.7`** | Direct (`4.x`, deduped into `chromium-bidi` & `eslint-plugin-react-hooks`) | **HIGH** memory exhaustion fixed |
| `puppeteer` | `25.4.0` | **`25.19.0`** | Direct (`25.x`) | **HIGH** transitive `chromium-bidi` cleared |
| `sharp` | `0.35.3` | **`0.35.6`** | Transitive (`overrides`) | **HIGH** `libheif`/`librsvg` advisories fixed |

### 16.2 `npm audit --omit=dev --json` Comparison (Exact Raw JSON Timestamps)
- **Before** (scratch `npm_audit.json`): `33` total (`2` critical, `18` high, `12` moderate, `1` low). *(The earlier plain-text `31` figure omitted `1` low + `1` moderate grouping difference; JSON is authoritative.)*
- **After** (`2026-12-26T15:22:55.546Z`, scratch `npm_audit_after.json`): **`25` total (`0` critical, `12` high, `12` moderate, `1` low)**.
  - Remaining 12 high = 4 `firebase`/`@firebase/firestore*`/`@grpc/grpc-js` (deferred SemVer-major `13.5.1`; `0` client Firestore imports in `src/`) + 8 transitive packages (`@fastify/busboy`, `axios`, `brace-expansion`, `dompurify`, `es-toolkit`, `follow-redirects`, `re2js`, `source-map-js`).

### 16.3 Test Reconciliation (Existing Failures Observed After Implementation)
*(Note: Full `npm run test:run` was not executed on the untouched baseline commit, so these 3 failures are accurately classified as **existing failures observed after implementation**, not proven pre-existing at HEAD.)*
1. **`src/domains/application/__tests__/cross-pillar-lifecycle-integration.test.ts:262-266`** — **Reconciled & PASSING:** Updated assertion to canonical `snake_case` notes (`duration_years`, `user_id`, `order_type`, `session_start_year`, `session_end_year`). Legacy `camelCase` reading remains explicitly covered in `src/lib/payment/__tests__/razorpay-order-notes.test.ts`.
2. **`src/app/api/payment/receipt/[paymentId]/route.test.ts:17-20`** — **Reconciled & PASSING:** Added `formatReceiptCode` to the `receipt.service` mock while preserving all ownership/admin/PDF assertions.
3. **`src/lib/__tests__/forensic-waves-remediation.test.ts`** — **Intentionally NOT weakened (7 failures remain):** Direct check of `COMPLETE_SCHEMA.sql` confirmed real SQL drift — notably `get_payment_analytics_aggregates()` (`L2844`, `SECURITY DEFINER`) lacks `REVOKE EXECUTE ... FROM authenticated`, while `mark_notification_read` (`L3418`, `L6159`) grants `EXECUTE` to `authenticated` (with an internal `auth.uid()` self-check). Address via a dedicated schema hardening review rather than relaxing security assertions.

### 16.4 Verification After Dependency Updates & Test Reconciliation
- **`npx tsc --noEmit` (app):** **`APP_TSC_EXIT=0`** (`0` errors).
- **`npx tsc -p server/tsconfig.json --noEmit` (server):** **`SRV_TSC_EXIT=0`** (`0` errors).
- **`npm run test:run`:** **`103/104` test files passed, `816/823` tests passed** (29.03s). Only `forensic-waves-remediation.test.ts` (7 SQL-contract checks) remains red.
- **Note:** `npm run build` passed prior to dependency bumps (`BUILD_EXIT=0`, 233/233 pages); re-run after these bumps before release tagging.

### 16.5 Local Docker Compose Status (`docker compose up -d`)
- **`itms-redis`** (`127.0.0.1:6379`) — **Up (healthy)**
- **`itms-nextjs`** (`127.0.0.1:3000`) — **Up (healthy)**
- **`itms-ws1`** (`127.0.0.1:3001`) — **Up (healthy)**
- **`itms-prometheus`** (`127.0.0.1:9090`) — **Up**
- **`itms-alertmanager`** (`127.0.0.1:9093`) — **Up**
- **`itms-grafana`** (`127.0.0.1:3002`) — **Up**
- **`itms-nginx`** — **Failed to bind host TCP port `80`** (Windows socket access permission / port reservation conflict). All other 6 services run cleanly on `127.0.0.1`.
