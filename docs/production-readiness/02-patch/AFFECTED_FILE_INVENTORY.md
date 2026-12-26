# ADTU ITMS — Affected File Inventory

**Purpose:** File-level companion to [CONCEPT_TO_FILE_IMPACT_MATRIX.md](./CONCEPT_TO_FILE_IMPACT_MATRIX.md). Lists every high-impact primary implementation file, shared dependency, and complete enumerated lists for cross-cutting concerns (`sonner`, `select('*')`, `verifyIdToken`, `adminDb`).  
**Evidence Status:** `[SOURCE VERIFIED]` from live repository scan (`2026-12-26`).

---

## 1. Core Shared Infrastructure & Security Files

| Exact Path | Type | Responsibility | Role | Used By / Blast Radius | Key Tests |
|---|---|---|---|---|---|
| `src/proxy.ts` | Edge Proxy | IP RL (600/6000 req/60s), scanner block, CSRF origin validation, method allowlist | Shared | **All HTTP traffic** (pages + APIs) | E2E + manual |
| `next.config.ts` | Build Config | `standalone`, `reactCompiler`, image optimization, CSP, headers, `splitChunks` | Shared | **Entire Next.js build & headers** | Build check |
| `src/lib/supabase-server.ts` | DB Client | Singleton service-role client (10s timeout, **bypasses RLS**) | Shared | 84+ API routes & all `*.repository.pg.ts` | All live-integration |
| `src/lib/supabase-client.ts` | DB Client | Browser anon/publishable client | Shared | Client components using direct reads (`DynamicStudentMap`) | E2E |
| `src/lib/firebase.ts` | Auth Client | Firebase Auth init (IndexedDB persistence; `db`/`storage`/`messaging` are `null`) | Shared | Auth context, login, `/e2e-signin` | `firebase-emulator-config.test.ts` |
| `src/lib/firebase-admin.ts` | Auth/Admin | `firebase-admin` init, `adminAuth`, `messaging`, lazy `adminDb` Proxy | Shared | All API auth, FCM, 19 legacy `adminDb` files | `privileged-guard.test.ts` |
| `src/lib/security/api-security.ts` | Middleware | `withSecurity`, `withCronSecurity`, `withWebhookSecurity` (auth, CSRF, RL, Zod, `X-Request-Id`, headers) | Shared | **84 API routes** | Unit + live |
| `src/lib/security/api-auth.ts` | Middleware | `verifyApiAuth`, `verifyTokenOnly`, `verifyCronSecret` (no built-in RL/CSRF) | Shared | **49+ API routes** | Unit |
| `src/lib/security/rate-limiter.ts` | Security | In-memory LRU (10k) + optional Upstash REST `/pipeline` (1.5s timeout) | Shared | API rate limiting | Unit |
| `src/lib/security/role-cache.ts` | Auth Cache | PG `users.role` 5m LRU (max 2000) + invalidation hook | Shared | All API RBAC checks | Unit |
| `src/lib/security/role-cache-redis.ts` | Redis Pub/Sub | Custom RESP2 pub/sub bridge (`role_invalidate`, `itms:roles:invalidate`) | Shared | Cross-node role cache eviction | `relay-redis-subscriptions.mjs` |
| `src/lib/security/moderator-permissions.ts` | RBAC | 60s LRU (max 1000) moderator permission flags | Shared | Admin/Moderator APIs | Unit |
| `src/lib/security/cron-auth.ts` | Security | Timing-safe `CRON_SECRET` Bearer validator | Shared | 11 cron routes | Unit |
| `src/lib/security/document-crypto.service.ts` | Crypto | RSA-2048 (`RSA-SHA256`) receipt payload signer | Primary | Receipt generation & verification | `receipt/[paymentId]/route.test.ts` |

---

## 2. Payments & Critical Bug Files

| Exact Path | Lines | Responsibility | Blast Radius |
|---|---|---|---|
| `src/app/api/payment/razorpay/create-order/route.ts` | L155–185 | Creates Razorpay order, writes **only `snake_case`** `orderNotes`, persists `Pending` row | **CRITICAL** — pairs w/ `verify-payment` & webhook |
| `src/app/api/payment/razorpay/verify-payment/route.ts` | L85–120 | Verifies checkout payment; reads **only `camelCase`** notes → HTTP **403** | **CRITICAL** — blocks newly created orders |
| `src/lib/payment/payment.service.ts` | L160–230 | `processCapturedPayment()` self-healing branch reads `camelCase` (`notes.userId`, `notes.type`) | **CRITICAL** — affects recovery of captured renewals |
| `src/app/api/payment/webhook/razorpay/route.ts` | Full | HMAC-SHA256 + `timingSafeEqual` + order fetch + paise/INR bind | High (payment ledger) |
| `src/app/api/payment/razorpay/webhook/route.ts` | Alias | Re-exports canonical webhook handler | High |
| `src/app/api/payment/recover/route.ts` | L24–28+ | Upstash `SET NX` throttle (**no timeout**, fail-open, unbounded `localCache` Map) | Medium (payment recovery) |
| `src/lib/payment/razorpay.service.ts` | Full | Singleton Razorpay SDK client, `orders.create` retry (2x on 502/503/504) | High |

---

## 3. Redis, Real-Time & WebSocket Files

| Exact Path | Responsibility | Role |
|---|---|---|
| `src/domains/gps/services/gps-redis-guard.ts` | Singleton RESP2 client (`globalThis.__gpsRedis`), Lua GPS guard, trip lock, dwell, waiting flags (`memFlagsHydrated` no-TTL bug) | Shared / Critical |
| `src/domains/gps/services/pickup-runtime.ts` | Dedicated non-persistent `PICKUP_REDIS_URL` client (`CONFIG GET save appendonly` gate) | Primary / Privacy-critical |
| `src/domains/student/services/student-assignment-cache.ts` | L1 (2500/5m) + Redis L2 `student:assign:<uid>` (5m) + invalidation pub/sub | Shared |
| `server/index.ts`, `server/websocket-server.ts` | Standalone WS runtime (Path B auth, 64 KB payload, 16 KB backpressure, 15s notification recovery) | Primary |
| `server/authenticator.ts` | `WS_PRIVILEGED_TOKEN` timing-safe check, Firebase token verify, PG role/status check (90s cache) | Primary / Security |
| `server/socket-router.ts` | Role/route/shift channel isolation (`4403`), PG `readCurrentTripLocation` re-verification | Primary / Security |
| `server/redis-client.ts`, `server/redis-broadcast.ts` | WS RESP2 Pub/Sub (`role_invalidate`, `itms:roles:invalidate`, `student_assign_invalidate`); GPS broadcast `bypassed_single_node` | Shared |
| `server/metrics-service.ts` | Prometheus scrape endpoint + raw non-TLS TCP Redis `INFO` poll (**TLS/ACL bug**) | Primary / Ops |
| `server/health-service.ts` | `/health`, `/health/live`, `/health/ready`, `/health/startup` (`503` if Redis unset) | Primary / Ops |
| `server/heartbeat-service.ts` | 30s WS ping + 15s bounded PG entitlement revalidation (`4401`) | Primary / Security |
| `server/trip-maintenance.ts` | Optional 60s HTTP POST trigger to `/api/cron/cleanup-stale-locks?scope=trip` | Primary / Ops |
| `src/domains/realtime/transport/websocket.ts`, `ws-client.ts` | Server-side WS bridge (`MAX_QUEUE=500`, GPS coalescing) + browser reconnect client | Shared |

---

## 4. Complete Enumerated Cross-Cutting File Lists (`[SOURCE VERIFIED]`)

### A. All 23 Files Importing `sonner` (Zero `<Toaster />` Mounted in `src/`)
1. `src/app/(auth)/apply/form/steps/Step5Review.tsx`
2. `src/app/admin/renewal-service/page.tsx`
3. `src/app/admin/verification/page.tsx`
4. `src/app/driver/scan-pass/page.tsx`
5. `src/app/moderator/driver-assignment/page.tsx`
6. `src/app/moderator/route-allocation/page.tsx`
7. `src/app/moderator/verification/page.tsx`
8. `src/app/student/renew/page.tsx`
9. `src/components/admin/StopDwellAuditProof.tsx`
10. `src/components/assignment/ReassignmentHistoryModal.tsx`
11. `src/components/bus-pass/InlineQRDisplay.tsx`
12. `src/components/bus-pass/StudentQRDisplay.tsx`
13. `src/components/enhanced-date-picker.tsx`
14. `src/components/Footer.tsx`
15. `src/components/payment/PaymentDetailModal.tsx`
16. `src/components/PaymentModeSelector.tsx`
17. `src/components/ReceiptVerificationModal.tsx`
18. `src/components/smart-allocation/AlternativeBusPicker.tsx`
19. `src/components/smart-allocation/BusRouteAllocationTab.tsx`
20. `src/components/smart-allocation/DriverReassignmentTab.tsx`
21. `src/components/smart-allocation/ReassignmentPanel.tsx`
22. `src/components/smart-allocation/StudentReassignmentTab.tsx`
23. `src/hooks/useRazorpay.ts`

### B. All 30 Non-Test Files Containing `.select('*')` (50 Total Occurrences)
| File | Hits | File | Hits |
|---|---|---|---|
| `src/domains/identity/repositories/identity.repository.pg.ts` | **9** | `src/domains/analytics/repositories/analytics.repository.ts` | 1 |
| `src/app/api/admin/firestore-cleanup/route.ts` | **4** | `src/domains/application/repositories/application.repository.pg.ts` | 1 |
| `src/app/api/student/dashboard-data/route.ts` | **4** | `src/domains/audit/repositories/audit.repository.pg.ts` | 1 |
| `src/app/api/students/route.ts` | **4** | `src/domains/fleet/repositories/fleet.repository.pg.ts` | 1 |
| `src/app/api/admin/fcm/invalidTokens/route.ts` | **2** | `src/domains/identity/migrations/d1-identity.migration.ts` | 1 |
| `src/domains/driver/services/profile-update-review.service.ts` | **2** | `src/domains/identity/migrations/d1b-identity-student-profiles.migration.ts` | 1 |
| `src/domains/student/repositories/student.repository.pg.ts` | **2** | `src/domains/identity/migrations/d1c-identity-driver-profiles.migration.ts` | 1 |
| `src/app/api/admin/dashboard-counts/route.ts` | 1 | `src/domains/identity/migrations/d1d-identity-moderator-profiles.migration.ts` | 1 |
| `src/app/api/applications/all/route.ts` | 1 | `src/domains/identity/migrations/d1e-identity-admin-profiles.migration.ts` | 1 |
| `src/app/api/buses/route.ts` | 1 | `src/domains/identity/migrations/d1f-identity-unauth-users.migration.ts` | 1 |
| `src/app/api/check-first-user/route.ts` | 1 | `src/domains/route/repositories/route.repository.pg.ts` | 1 |
| `src/app/api/drivers/route.ts` | 1 | `src/domains/student/services/student-assignment-cache.ts` | 1 |
| `src/app/api/moderators/route.ts` | 1 | `src/lib/services/session-activation.service.ts` | 1 |
| `src/app/api/reassignment-logs/route.ts` | 1 | `src/lib/services/trip-lock-service.ts` | 1 |
| `src/app/api/routes/route.ts` | 1 | `src/app/api/routes/[id]/stops/route.ts` | 1 |

### C. All 26 Non-Test Files Calling `.verifyIdToken(...)` (0 use `checkRevoked: true`)
`src/lib/firebase-admin.ts`, `src/lib/security/api-auth.ts`, `src/lib/security/api-security.ts`, `src/app/api/admin/audit-logs/route.ts`, `src/app/api/admin/migrations/run-calendar/route.ts`, `src/app/api/admin/migrations/run-route/route.ts`, `src/app/api/admin/run-session-activation/route.ts`, `src/app/api/applications/check/route.ts`, `src/app/api/applications/get-unauth/[id]/route.ts`, `src/app/api/applications/my-application/route.ts`, `src/app/api/applications/my-status/route.ts`, `src/app/api/buses/create/route.ts`, `src/app/api/buses/update/route.ts`, `src/app/api/cron/cleanup-notifications/route.ts`, `src/app/api/cron/expiry-check/route.ts`, `src/app/api/feedback/route.ts`, `src/app/api/feedback/[id]/mark-forwarded/route.ts`, `src/app/api/feedback/[id]/mark-read/route.ts`, `src/app/api/feedback/[id]/route.ts`, `src/app/api/renew-services/route.ts`, `src/app/api/settings/deadline-preview/route.ts`, `src/app/api/settings/landing-config/route.ts`, `src/app/api/settings/system-config/route.ts`, `src/app/api/settings/ui-config/route.ts`, `src/app/api/setup-admin-document/route.ts`, `src/app/api/tokenRefresh/route.ts`.

### D. All 19 Non-Test Files Referencing Legacy Firestore `adminDb`
`src/lib/firebase-admin.ts`, `src/lib/deadline-config-service.ts`, `src/app/api/admin/dashboard-counts/route.ts`, `src/app/api/admin/export-firestore/route.ts`, `src/app/api/admin/firestore-cleanup/route.ts`, `src/app/api/admin/firestore-health/route.ts`, `src/app/api/report-bus-issue/route.ts`, `src/domains/analytics/repositories/analytics.repository.ts`, `src/domains/notification/repositories/notification.repository.pg.ts`, `src/domains/application/migrations/d4-application.migration.ts`, `src/domains/fleet/migrations/d6-fleet.migration.ts`, `src/domains/identity/migrations/d1-identity.migration.ts`, `d1b-identity-student-profiles`, `d1c-identity-driver-profiles`, `d1d-identity-moderator-profiles`, `d1e-identity-admin-profiles`, `d1f-identity-unauth-users`, `src/domains/route/migrations/d7-route.migration.ts`, `src/domains/student/migrations/d3-student.migration.ts`.

---

## 5. Key Ops, Reliability & Deployment Files

- `src/app/(marketing)/rules-content/page.tsx:15-16` — publicly serves `firestore.rules` from disk.
- `src/app/e2e-signin/page.tsx:41-45` — `notFound()` in prod unless `NEXT_PUBLIC_E2E_STAGING === 'true'`.
- `src/app/api/health/db/route.ts:34` — queries missing `realtime_driver_locations`.
- `src/app/api/metrics/route.ts:105` — `METRICS_SECRET || AM_WEBHOOK_SECRET` fallback.
- `scripts/rollback-compose.ts:1-37` — restarts compose without reverting image tag/digest.
- `scripts/export-data.ts` — manual SQL export (only backup mechanism found in repo).
- `scripts/maintenance-mode.ts` & `src/lib/observability/sre/maintenance-mode.ts` — `.maintenance-active` not checked in `src/proxy.ts`.
- `alertmanager/alertmanager.yml:1-43` — `inhibit_rules` checks `P0`/`P1` instead of `critical`/`warning`; internal webhook only.
- `.github/workflows/cd.yml:88-99` — missing 6 required `NEXT_PUBLIC_*` build-args (`Dockerfile:62`).
