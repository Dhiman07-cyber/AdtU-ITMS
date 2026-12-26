# ADTU ITMS — Complete API Security Route Matrix (All 193 Routes)

**Audit Phase:** Phase 1 Documentation Completion — Final Correction Pass (100% Read-Only)  
**Counting Methodology:** Automated static scan of every `src/app/api/**/route.ts` file (**193 routes exact**; each route listed **exactly once**). Excludes `src/app/manifest-icon/route.tsx` (dynamic icon route).  
**Companion Docs:** [DATA_FLOW_AND_API_INVENTORY.md](../DATA_FLOW_AND_API_INVENTORY.md), [SECURITY_DOCUMENTATION_COMPLETION.md](./SECURITY_DOCUMENTATION_COMPLETION.md).

---

## 1. Summary Breakdown (193 / 193 Accounted For)

| Primary Auth Wrapper / Pattern | Count | Built-in Rate Limit? | Built-in CSRF? | Notes |
|---|---:|---|---|---|
| `withSecurity` | **92** | Yes | Yes | Firebase ID token, PG role, active-status, CSRF, 256 KB cap, RL, Zod, `X-Request-Id`, safe error handler (includes 8 generic `withSecurity<T>()` routes) |
| `verifyApiAuth` | **49** | **No** (some manual) | **No** | Token + role + active-status gate |
| `verifyIdToken` (direct) | **19** | **No** | **No** | Manual token check; **0** pass `checkRevoked: true` |
| `PUBLIC (read)` / `PUBLIC (health)` | **8** | **No** | **No** | Intentionally public endpoints — individually listed in Section 2 below |
| `verifyCronAuth` | **11** | Manual/None | N/A | Timing-safe `CRON_SECRET` Bearer check |
| `verifyTokenOnly` | **4** | Manual/None | **No** | Authenticated identity without role restriction |
| `HMAC/Secret` | **3** | Partial | N/A | Razorpay webhook, Alertmanager webhook, `create-first-admin` bootstrap |
| `410 Gone` | **3** | N/A | N/A | Static tombstones (`driver/end-trip`, `waiting-flag/create`, `waiting-flag/acknowledge`) |
| `requireAdmin` | **2** | Manual/None | **No** | `admin/migrations/run-calendar`, `admin/migrations/run-route` |
| `RE-EXPORT` | **1** | See target | N/A | `/api/payment/razorpay/webhook` → canonical `/api/payment/webhook/razorpay` |
| `verifyToken` | **1** | Manual/None | **No** | `/api/payments/[paymentId]` |
| **TOTAL** | **193** | — | — | **0 routes pass `checkRevoked: true`** |

---

## 2. Individual Breakdown of Intentionally Public Endpoints (8 Routes)

| Route | Methods | Classification | Evidence Snippet |
|---|---|---|---|
| `/api/academic-policy` | `GET` | `PUBLIC_READ` | `import { listAvailableAcademicPolicyCycles, resolveAcademicPolicyRevision, resolveCurrentAcademicPolicyRevision } from '@/domains/calendar/services/academic-policy.service'; / impo` |
| `/api/buses/[id]/view` | `GET` | `PUBLIC_READ` | `import { getBusById } from '@/domains/fleet/services/fleet.service'; / import { NextResponse } from 'next/server'; / export async function GET(request: Request, { params }: { param` |
| `/api/check-first-user` | `GET` | `PUBLIC_READ` | `import { getSupabaseServer } from '@/lib/supabase-server'; / export const dynamic = 'force-dynamic'; / export async function GET() { /         status: 500, /         headers: { 'Co` |
| `/api/faculties` | `GET` | `PUBLIC_READ` | `import facultiesData from '@/data/faculties_departments.json'; / import { NextResponse } from 'next/server'; / export async function GET() { /     // SECURITY: Use static import to` |
| `/api/health/db` | `GET` | `PUBLIC_HEALTH` | `import { getSupabaseServer } from '@/lib/supabase-server'; / import { NextResponse } from 'next/server'; /  * Returns: { status, supabase, firebase } / export async function GET() ` |
| `/api/health` | `GET` | `PUBLIC_HEALTH` | `import { healthRegistry } from '@/lib/observability/health'; / import { adminAuth } from '@/lib/firebase-admin'; / import { getSupabaseServer } from '@/lib/supabase-server'; / impo` |
| `/api/landing-video` | `GET` | `PUBLIC_READ` | `import { getLandingConfig } from '@/domains/admin'; / import { NextResponse } from 'next/server'; / export const dynamic = 'force-dynamic'; / export async function GET() {` |
| `/api/routes/[id]/view` | `GET` | `PUBLIC_READ` | `import { getById as getRouteById } from '@/domains/route'; / import { NextResponse } from 'next/server'; / export async function GET(request: Request, { params }: { params: Promise` |

---

## 3. Complete Route-by-Route Security Matrix (1–193)

| # | Route | Methods | Auth | Ownership / AuthZ | Active-User | RL | Zod | CSRF | Body Limit | Security Headers | Error Handling | Revoked | External Deps | Tests |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `/api/academic-policy` | `GET` | `PUBLIC (read)` | - | - | **N** | - | - | N/A (GET) | Custom+next.config | try/catch | N | - | - |
| 2 | `/api/ack-waiting` | `POST` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | - | waiting-flag-lifecycle.spec.ts |
| 3 | `/api/admin/academic-policy-revisions` | `GET,POST` | `verifyApiAuth` | UID/Owner check | Y | **N** | Y | - | Default/None | next.config/proxy | try/catch | N | Supabase(SR) | - |
| 4 | `/api/admin/alerts` | `POST` | `HMAC/Secret` | UID/Owner check | - | **N** | - | - | Default/None | next.config/proxy | try/catch | N | - | - |
| 5 | `/api/admin/analytics/payments` | `GET` | `withSecurity` | Role-scoped | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR) | - |
| 6 | `/api/admin/audit-logs` | `GET` | `verifyIdToken` | UID/Owner check | - | **N** | - | - | N/A (GET) | next.config/proxy | try/catch | N | FB-Auth | - |
| 7 | `/api/admin/create-user` | `POST` | `withSecurity` | Role+Owner/ModPerm | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR), FB-Auth, SMTP/Email | - |
| 8 | `/api/admin/dashboard-counts` | `GET` | `withSecurity` | UID/Owner check | Y | Y | - | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR), Firestore | changeset1-financial-remediation.test.ts |
| 9 | `/api/admin/deadline-config` | `GET` | `withSecurity` | Role-scoped | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | - | - |
| 10 | `/api/admin/delete-student` | `POST` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | - | - |
| 11 | `/api/admin/export-firestore` | `GET` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Firestore | - |
| 12 | `/api/admin/fcm/invalidTokens` | `GET` | `withSecurity` | Role-scoped | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR), FCM | - |
| 13 | `/api/admin/firestore-cleanup` | `GET,POST` | `withSecurity` | Role-scoped | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR), Firestore | - |
| 14 | `/api/admin/firestore-health` | `GET` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Firestore | - |
| 15 | `/api/admin/integrity-scan` | `GET` | `withSecurity` | Role-scoped | Y | Y | - | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | - | - |
| 16 | `/api/admin/migrations/run-calendar` | `POST` | `requireAdmin` | Role-scoped | - | **N** | - | - | Default/None | next.config/proxy | try/catch | N | FB-Auth | - |
| 17 | `/api/admin/migrations/run-route` | `POST` | `requireAdmin` | Role-scoped | - | **N** | - | - | Default/None | next.config/proxy | try/catch | N | Supabase(SR), FB-Auth | - |
| 18 | `/api/admin/payments/reconcile` | `POST` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Razorpay | - |
| 19 | `/api/admin/reassign-students` | `POST` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR) | - |
| 20 | `/api/admin/reconcile-bus-loads` | `POST` | `withSecurity` | Role-scoped | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | - | - |
| 21 | `/api/admin/rollback-reassignment` | `POST` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR) | admin-driver-reassignment.spec.ts |
| 22 | `/api/admin/run-session-activation` | `POST` | `verifyIdToken` | - | - | **N** | - | - | Default/None | next.config/proxy | try/catch | N | FB-Auth | - |
| 23 | `/api/admin/set-driver-reserved` | `POST` | `verifyApiAuth` | Role+Owner/ModPerm | Y | **N** | - | - | Default/None | next.config/proxy | try/catch | N | Supabase(SR) | final-prepush-behavioral-regression.test.ts |
| 24 | `/api/admin/simulate-deadlines` | `POST` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR) | - |
| 25 | `/api/admin/sync-bus-counts` | `POST` | `withSecurity` | Role-scoped | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | - | - |
| 26 | `/api/admin/trip-dwell-logs` | `GET` | `withSecurity` | UID/Owner check | Y | Y | - | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR) | - |
| 27 | `/api/admin/update-user` | `POST` | `withSecurity` | Role+Owner/ModPerm | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | - | - |
| 28 | `/api/analytics` | `GET` | `withSecurity` | Role-scoped | Y | Y | - | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | - | - |
| 29 | `/api/applications/[id]` | `GET,PATCH` | `withSecurity` | Role+Owner/ModPerm | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR) | security-boundaries-master.test.ts |
| 30 | `/api/applications/all` | `GET` | `verifyApiAuth` | Role+Owner/ModPerm | Y | Y | - | - | N/A (GET) | next.config/proxy | try/catch | N | Supabase(SR) | - |
| 31 | `/api/applications/approve-unauth` | `POST` | `verifyApiAuth` | Role+Owner/ModPerm | Y | Y | - | - | Default/None | next.config/proxy | try/catch | N | - | - |
| 32 | `/api/applications/approve` | `POST` | `withSecurity` | Role+Owner/ModPerm | Y | Y | - | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | - | - |
| 33 | `/api/applications/check` | `GET` | `verifyIdToken` | UID/Owner check | Y | **N** | - | - | N/A (GET) | next.config/proxy | try/catch | N | Supabase(SR), FB-Auth | - |
| 34 | `/api/applications/get-unauth/[id]` | `GET` | `verifyIdToken` | Role+Owner/ModPerm | - | **N** | - | - | N/A (GET) | next.config/proxy | try/catch | N | FB-Auth | - |
| 35 | `/api/applications/my-application` | `GET` | `verifyIdToken` | UID/Owner check | - | **N** | - | - | N/A (GET) | next.config/proxy | try/catch | N | FB-Auth | - |
| 36 | `/api/applications/my-status` | `GET` | `verifyIdToken` | UID/Owner check | - | **N** | - | - | N/A (GET) | next.config/proxy | try/catch | N | FB-Auth | - |
| 37 | `/api/applications/reject-unauth` | `POST` | `withSecurity` | Role+Owner/ModPerm | Y | Y | - | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | - | - |
| 38 | `/api/applications/reject` | `POST` | `withSecurity` | Role+Owner/ModPerm | Y | Y | - | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | - | - |
| 39 | `/api/applications/save-draft` | `POST` | `verifyTokenOnly` | - | - | Y | - | - | Default/None | next.config/proxy | try/catch | N | - | - |
| 40 | `/api/applications/submit-final` | `POST` | `withSecurity` | UID/Owner check | Y | Y | - | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | - | - |
| 41 | `/api/applications/submit` | `POST` | `withSecurity` | UID/Owner check | Y | Y | - | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | - | security-boundaries-master.test.ts |
| 42 | `/api/applications/verify-upcoming` | `POST` | `withSecurity` | Role+Owner/ModPerm | Y | Y | - | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | - | - |
| 43 | `/api/auth/user` | `GET` | `withSecurity` | UID/Owner check | Y | Y | - | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | - | - |
| 44 | `/api/bus-pass/generate-secure-qr` | `POST` | `verifyApiAuth` | Role+Owner/ModPerm | Y | Y | - | - | Default/None | next.config/proxy | try/catch | N | - | - |
| 45 | `/api/bus-pass/verify-secure-qr` | `POST` | `verifyApiAuth` | UID/Owner check | Y | Y | - | - | Default/None | next.config/proxy | try/catch | N | Supabase(SR) | - |
| 46 | `/api/bus-pass/verify-student` | `POST` | `verifyApiAuth` | UID/Owner check | Y | Y | - | - | Default/None | next.config/proxy | try/catch | N | Supabase(SR) | - |
| 47 | `/api/buses/[id]` | `GET,PUT,DELETE` | `verifyApiAuth` | Role+Owner/ModPerm | Y | **N** | - | - | Default/None | next.config/proxy | try/catch | N | Supabase(SR) | admin-bus-inventory.spec.ts |
| 48 | `/api/buses/[id]/view` | `GET` | `PUBLIC (read)` | UID/Owner check | - | **N** | - | - | N/A (GET) | next.config/proxy | try/catch | N | - | - |
| 49 | `/api/buses/capacity` | `GET,POST` | `verifyApiAuth` | UID/Owner check | Y | Y | - | - | Default/None | next.config/proxy | try/catch | N | - | - |
| 50 | `/api/buses/create` | `POST` | `verifyIdToken` | Role+Owner/ModPerm | - | **N** | - | - | Default/None | next.config/proxy | try/catch | N | FB-Auth | - |
| 51 | `/api/buses` | `GET,POST` | `verifyApiAuth` | Role+Owner/ModPerm | Y | Y | - | - | Default/None | next.config/proxy | try/catch | N | Supabase(SR) | admin-bus-inventory.spec.ts |
| 52 | `/api/buses/update` | `PUT` | `verifyIdToken` | Role+Owner/ModPerm | - | **N** | - | - | Default/None | next.config/proxy | try/catch | N | Supabase(SR), FB-Auth | - |
| 53 | `/api/check-first-user` | `GET` | `PUBLIC (read)` | - | - | **N** | - | - | N/A (GET) | next.config/proxy | try/catch | N | Supabase(SR) | - |
| 54 | `/api/cloudinary/delete` | `DELETE` | `verifyApiAuth` | Role-scoped | Y | **N** | - | - | Default/None | next.config/proxy | Minimal/None | N | - | - |
| 55 | `/api/create-first-admin` | `POST` | `HMAC/Secret` | - | - | Y | - | - | Default/None | next.config/proxy | try/catch | N | Supabase(SR) | preprod-final-10-fixes.test.ts |
| 56 | `/api/cron/cleanup-expired-students` | `GET` | `verifyCronAuth` | UID/Owner check | Y | **N** | - | - | N/A (GET) | next.config/proxy | try/catch | N | Supabase(SR), Cloudinary | - |
| 57 | `/api/cron/cleanup-notifications` | `GET,POST` | `verifyCronAuth` | UID/Owner check | - | **N** | - | - | Default/None | next.config/proxy | try/catch | N | FB-Auth | - |
| 58 | `/api/cron/cleanup-stale-locks` | `GET,POST` | `verifyCronAuth` | UID/Owner check | - | **N** | - | - | Default/None | next.config/proxy | try/catch | N | Supabase(SR) | - |
| 59 | `/api/cron/cleanup-trip-history` | `GET` | `verifyCronAuth` | - | - | **N** | - | - | N/A (GET) | next.config/proxy | try/catch | N | Supabase(SR) | - |
| 60 | `/api/cron/config-activation` | `GET` | `verifyCronAuth` | - | - | **N** | - | - | N/A (GET) | next.config/proxy | try/catch | N | - | - |
| 61 | `/api/cron/expiry-check` | `GET,POST` | `verifyCronAuth` | UID/Owner check | - | **N** | - | - | Default/None | next.config/proxy | try/catch | N | FB-Auth | - |
| 62 | `/api/cron/integrity-sweep` | `GET` | `verifyCronAuth` | UID/Owner check | - | **N** | - | - | N/A (GET) | next.config/proxy | try/catch | N | - | - |
| 63 | `/api/cron/payment-reconciliation` | `GET,POST` | `verifyCronAuth` | UID/Owner check | - | **N** | - | - | Default/None | next.config/proxy | try/catch | N | Supabase(SR), Razorpay | changeset1-financial-remediation.test.ts, reconciliation-sweep-and-entitlement-durability.test.ts |
| 64 | `/api/cron/retention-cleanup` | `GET` | `verifyCronAuth` | - | - | **N** | - | - | N/A (GET) | next.config/proxy | try/catch | N | Supabase(SR) | - |
| 65 | `/api/cron/session-activation` | `GET` | `verifyCronAuth` | - | - | **N** | - | - | N/A (GET) | next.config/proxy | try/catch | N | - | - |
| 66 | `/api/delete-image` | `POST` | `verifyTokenOnly` | UID/Owner check | - | Y | - | - | Default/None | next.config/proxy | try/catch | N | Cloudinary | - |
| 67 | `/api/delete-user` | `DELETE` | `withSecurity` | Role+Owner/ModPerm | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR) | - |
| 68 | `/api/dispatch/pickup-review` | `GET,POST` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR) | dispatch-pickup-review.spec.ts, four-role-acceptance.spec.ts |
| 69 | `/api/download` | `GET` | `withSecurity` | Role-scoped | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR), Cloudinary | - |
| 70 | `/api/driver/ack-flag` | `POST` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | - | ack-flag-auth.test.ts, bus-isolation.spec.ts (+3) |
| 71 | `/api/driver/available-buses` | `GET` | `withSecurity` | UID/Owner check | Y | Y | - | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR) | - |
| 72 | `/api/driver/can-operate` | `POST` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR) | - |
| 73 | `/api/driver/check-active-trip` | `POST` | `withSecurity` | UID/Owner check | Y | Y | - | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR) | - |
| 74 | `/api/driver/dashboard-data` | `GET` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR), Redis-TCP | - |
| 75 | `/api/driver/device-session` | `POST` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR) | device-session.test.ts |
| 76 | `/api/driver/dismiss-flag` | `POST` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | - | - |
| 77 | `/api/driver/end-journey-v2` | `POST` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | - | driver-authorization.spec.ts, driver-trip-browser.spec.ts (+1) |
| 78 | `/api/driver/end-trip` | `POST` | `410 Gone` | - | - | **N** | - | - | Default/None | next.config/proxy | Minimal/None | N | - | - |
| 79 | `/api/driver/get-pending-profile-requests` | `POST` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR) | - |
| 80 | `/api/driver/handle-profile-update` | `POST` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR), Cloudinary | - |
| 81 | `/api/driver/heartbeat` | `POST` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | - | trip-resilience.spec.ts |
| 82 | `/api/driver/initiate-trip` | `POST` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | FCM | driver-authorization.spec.ts, driver-trip-browser.spec.ts (+1) |
| 83 | `/api/driver/mark-boarded` | `POST` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | - | mark-boarded-expiry.test.ts, dispatch-pickup-review.spec.ts |
| 84 | `/api/driver/pickup-blocks` | `GET,POST,DELETE` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR) | dispatch-pickup-review.spec.ts, four-role-acceptance.spec.ts |
| 85 | `/api/driver/pickup-point` | `GET` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR), Redis-TCP | - |
| 86 | `/api/driver/request-wait` | `POST` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR) | - |
| 87 | `/api/driver/resolve-bus-qr` | `POST` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR) | - |
| 88 | `/api/driver/respond-wait` | `POST` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR) | waiting-flag-lifecycle.spec.ts |
| 89 | `/api/driver/students` | `GET` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR) | - |
| 90 | `/api/drivers/[id]/delete` | `DELETE` | `verifyApiAuth` | ModPerm | Y | **N** | - | - | Default/None | next.config/proxy | try/catch | N | - | - |
| 91 | `/api/drivers/[id]` | `GET,PUT,DELETE` | `verifyApiAuth` | Role+Owner/ModPerm | Y | **N** | - | - | Default/None | next.config/proxy | try/catch | N | - | - |
| 92 | `/api/drivers/[id]/status` | `PATCH` | `withSecurity` | Role+Owner/ModPerm | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR), FB-Auth | - |
| 93 | `/api/drivers/[id]/update` | `PUT` | `verifyApiAuth` | ModPerm | Y | **N** | - | - | Default/None | next.config/proxy | try/catch | N | - | - |
| 94 | `/api/drivers/get-all` | `GET` | `withSecurity` | ModPerm | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | - | - |
| 95 | `/api/drivers` | `GET` | `verifyApiAuth` | Role+Owner/ModPerm | Y | Y | - | - | N/A (GET) | next.config/proxy | try/catch | N | Supabase(SR) | - |
| 96 | `/api/faculties` | `GET` | `PUBLIC (read)` | - | - | **N** | - | - | N/A (GET) | Custom+next.config | try/catch | N | - | route.test.ts |
| 97 | `/api/feedback/[id]/mark-forwarded` | `PATCH` | `verifyIdToken` | UID/Owner check | - | **N** | - | - | Default/None | next.config/proxy | try/catch | N | - | - |
| 98 | `/api/feedback/[id]/mark-read` | `PATCH` | `verifyIdToken` | UID/Owner check | - | **N** | - | - | Default/None | next.config/proxy | try/catch | N | - | - |
| 99 | `/api/feedback/[id]` | `DELETE` | `verifyIdToken` | UID/Owner check | - | **N** | - | - | Default/None | next.config/proxy | try/catch | N | - | final-prepush-behavioral-regression.test.ts |
| 100 | `/api/feedback` | `GET,POST` | `verifyIdToken` | UID/Owner check | - | Y | - | - | Default/None | next.config/proxy | try/catch | N | - | final-prepush-behavioral-regression.test.ts |
| 101 | `/api/fleet/assign-drivers` | `POST` | `verifyApiAuth` | Role+Owner/ModPerm | Y | **N** | - | - | Default/None | next.config/proxy | try/catch | N | Supabase(SR) | admin-driver-reassignment.spec.ts |
| 102 | `/api/fleet/assign-routes` | `POST` | `verifyApiAuth` | Role+Owner/ModPerm | Y | **N** | - | - | Default/None | next.config/proxy | try/catch | N | Supabase(SR) | - |
| 103 | `/api/fleet/force-end-trip` | `POST` | `withSecurity` | Role-scoped | Y | Y | - | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | - | - |
| 104 | `/api/fleet/live-status` | `GET` | `verifyApiAuth` | UID/Owner check | Y | Y | Y | - | Custom | next.config/proxy | try/catch | N | Supabase(SR) | cross-pillar-lifecycle-integration.test.ts |
| 105 | `/api/get-bus-data` | `GET` | `verifyApiAuth` | UID/Owner check | Y | Y | - | - | N/A (GET) | next.config/proxy | try/catch | N | - | - |
| 106 | `/api/get-rules-content` | `GET` | `withSecurity` | Role-scoped | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Firestore | - |
| 107 | `/api/health/db` | `GET` | `PUBLIC (health)` | - | - | **N** | - | - | N/A (GET) | next.config/proxy | try/catch | N | Supabase(SR) | - |
| 108 | `/api/health` | `GET` | `PUBLIC (health)` | - | - | **N** | - | - | N/A (GET) | next.config/proxy | try/catch | N | Supabase(SR), FB-Auth | - |
| 109 | `/api/landing-video` | `GET` | `PUBLIC (read)` | - | - | **N** | - | - | N/A (GET) | Custom+next.config | try/catch | N | Supabase(SR) | - |
| 110 | `/api/location/update` | `POST` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR) | security-boundaries-master.test.ts, driver-authorization.spec.ts (+6) |
| 111 | `/api/metrics/json` | `GET` | `verifyApiAuth` | Role-scoped | Y | **N** | - | - | N/A (GET) | next.config/proxy | try/catch | N | - | - |
| 112 | `/api/metrics` | `GET` | `verifyApiAuth` | Role-scoped | Y | **N** | - | - | N/A (GET) | Custom+next.config | try/catch | N | Supabase(SR) | route.test.ts |
| 113 | `/api/moderator/handle-profile-update` | `POST` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | - | - |
| 114 | `/api/moderators-list` | `GET` | `verifyTokenOnly` | - | - | **N** | - | - | N/A (GET) | next.config/proxy | try/catch | N | - | - |
| 115 | `/api/moderators/[id]/delete` | `DELETE` | `verifyApiAuth` | Role-scoped | Y | **N** | - | - | Default/None | next.config/proxy | try/catch | N | - | - |
| 116 | `/api/moderators/[id]/permissions` | `GET,PUT` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | - | - |
| 117 | `/api/moderators/[id]` | `GET` | `verifyApiAuth` | UID/Owner check | Y | **N** | - | - | N/A (GET) | next.config/proxy | try/catch | N | - | - |
| 118 | `/api/moderators/[id]/status` | `PATCH` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | - | - |
| 119 | `/api/moderators/[id]/update` | `PUT` | `verifyApiAuth` | Role-scoped | Y | **N** | - | - | Default/None | next.config/proxy | try/catch | N | - | - |
| 120 | `/api/moderators/add` | `POST` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | - | - |
| 121 | `/api/moderators/get-all` | `GET` | `verifyApiAuth` | Role-scoped | Y | **N** | - | - | N/A (GET) | next.config/proxy | try/catch | N | - | - |
| 122 | `/api/moderators` | `GET` | `verifyApiAuth` | UID/Owner check | Y | Y | - | - | N/A (GET) | next.config/proxy | try/catch | N | Supabase(SR) | - |
| 123 | `/api/notifications/[id]/read` | `POST` | `withSecurity` | UID/Owner check | Y | Y | - | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | - | forensic-waves-remediation.test.ts |
| 124 | `/api/notifications/[id]` | `GET,PUT,DELETE` | `withSecurity` | UID/Owner check | Y | Y | - | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | - | zero-wait-handover-and-search-rewire.test.ts, forensic-waves-remediation.test.ts |
| 125 | `/api/notifications/create` | `POST` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR), FCM | - |
| 126 | `/api/notifications/mark-all-read` | `POST` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | - | zero-wait-handover-and-search-rewire.test.ts |
| 127 | `/api/notifications` | `GET` | `withSecurity` | UID/Owner check | Y | Y | - | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | - | zero-wait-handover-and-search-rewire.test.ts, forensic-waves-remediation.test.ts (+1) |
| 128 | `/api/payment/analytics` | `GET` | `withSecurity` | Role-scoped | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR) | - |
| 129 | `/api/payment/export` | `GET` | `withSecurity` | ModPerm | Y | Y | - | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR), Razorpay | - |
| 130 | `/api/payment/razorpay/create-order` | `POST,OPTIONS` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR), Razorpay | cross-pillar-lifecycle-integration.test.ts, reconciliation-sweep-and-entitlement-durability.test.ts |
| 131 | `/api/payment/razorpay/verify-payment` | `POST,OPTIONS` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Razorpay | reconciliation-sweep-and-entitlement-durability.test.ts, refund-lifecycle-and-currency-invariants.test.ts |
| 132 | `/api/payment/razorpay/webhook` | `RE-EXPORT` | `RE-EXPORT` | - | - | **N** | - | - | Default/None | next.config/proxy | Minimal/None | N | Razorpay | - |
| 133 | `/api/payment/receipt/[paymentId]` | `GET` | `verifyApiAuth` | UID/Owner check | Y | Y | - | - | N/A (GET) | Custom+next.config | Minimal/None | N | Supabase(SR) | route.test.ts |
| 134 | `/api/payment/recover` | `GET,OPTIONS` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR), Upstash, Razorpay | changeset1-financial-remediation.test.ts |
| 135 | `/api/payment/transactions` | `GET` | `withSecurity` | UID/Owner check | Y | Y | - | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | - | route.test.ts |
| 136 | `/api/payment/webhook/razorpay` | `POST` | `HMAC/Secret` | UID/Owner check | - | **N** | Y | - | Default/None | next.config/proxy | try/catch | N | Supabase(SR), Razorpay | changeset1-financial-remediation.test.ts, reconciliation-sweep-and-entitlement-durability.test.ts (+1) |
| 137 | `/api/payments/[paymentId]` | `GET` | `verifyToken` | UID/Owner check | - | **N** | - | - | N/A (GET) | next.config/proxy | try/catch | N | - | route.test.ts |
| 138 | `/api/payments/approve` | `POST` | `withSecurity` | Role+Owner/ModPerm | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | - | - |
| 139 | `/api/payments/reject` | `POST` | `withSecurity` | Role+Owner/ModPerm | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | - | - |
| 140 | `/api/reassignment-logs/rollback` | `GET,POST` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR) | admin-driver-reassignment.spec.ts |
| 141 | `/api/reassignment-logs` | `GET,POST` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR) | admin-driver-reassignment.spec.ts |
| 142 | `/api/reassignment-logs/write` | `POST` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR) | - |
| 143 | `/api/receipt/verify` | `POST` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR), Razorpay | - |
| 144 | `/api/renew-services` | `POST` | `verifyIdToken` | Role+Owner/ModPerm | - | **N** | - | - | Default/None | next.config/proxy | try/catch | N | FB-Auth | forensic-waves-remediation.test.ts |
| 145 | `/api/renewal-requests/approve-v2` | `POST` | `verifyApiAuth` | Role+Owner/ModPerm | Y | Y | - | - | Default/None | next.config/proxy | try/catch | N | Cloudinary, SMTP/Email | - |
| 146 | `/api/renewal-requests/reject` | `POST` | `verifyApiAuth` | Role+Owner/ModPerm | Y | Y | - | - | Default/None | next.config/proxy | try/catch | N | Cloudinary | - |
| 147 | `/api/report-bus-issue` | `POST` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR), Firestore, FCM | - |
| 148 | `/api/routes/[id]/delete` | `DELETE` | `verifyApiAuth` | ModPerm | Y | **N** | - | - | Default/None | next.config/proxy | try/catch | N | - | - |
| 149 | `/api/routes/[id]/geometry` | `GET` | `verifyApiAuth` | UID/Owner check | Y | Y | - | - | N/A (GET) | Custom+next.config | try/catch | N | - | - |
| 150 | `/api/routes/[id]` | `GET` | `verifyApiAuth` | ModPerm | Y | **N** | - | - | N/A (GET) | next.config/proxy | try/catch | N | - | forensic-waves-remediation.test.ts, admin-route-management.spec.ts |
| 151 | `/api/routes/[id]/stops` | `GET` | `withSecurity` | Role-scoped | Y | Y | - | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR) | - |
| 152 | `/api/routes/[id]/update` | `PUT` | `verifyApiAuth` | ModPerm | Y | **N** | - | - | Default/None | next.config/proxy | try/catch | N | - | forensic-waves-remediation.test.ts |
| 153 | `/api/routes/[id]/view` | `GET` | `PUBLIC (read)` | - | - | **N** | - | - | N/A (GET) | next.config/proxy | try/catch | N | - | - |
| 154 | `/api/routes` | `GET,POST` | `verifyApiAuth` | Role+Owner/ModPerm | Y | Y | - | - | Default/None | next.config/proxy | try/catch | N | Supabase(SR) | forensic-waves-remediation.test.ts, admin-route-management.spec.ts |
| 155 | `/api/save-fcm-token` | `POST` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | FCM | - |
| 156 | `/api/settings/bus-fees` | `GET,POST,DELETE` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | - | admin-fee-configuration.spec.ts |
| 157 | `/api/settings/deadline-config` | `GET,POST` | `verifyApiAuth` | UID/Owner check | Y | Y | - | - | Default/None | next.config/proxy | try/catch | N | Supabase(SR) | route.test.ts |
| 158 | `/api/settings/deadline-preview` | `GET,POST` | `verifyIdToken` | UID/Owner check | - | **N** | - | - | Default/None | next.config/proxy | try/catch | N | FB-Auth | - |
| 159 | `/api/settings/landing-config` | `GET,POST` | `verifyIdToken` | UID/Owner check | - | **N** | - | - | Default/None | Custom+next.config | try/catch | N | FB-Auth | - |
| 160 | `/api/settings/privacy-config` | `GET,POST` | `verifyApiAuth` | UID/Owner check | Y | **N** | Y | - | Default/None | next.config/proxy | try/catch | N | Firestore | - |
| 161 | `/api/settings/simulation-config` | `GET,POST` | `verifyApiAuth` | Role-scoped | Y | **N** | Y | - | Default/None | next.config/proxy | try/catch | N | - | - |
| 162 | `/api/settings/system-config` | `GET,POST` | `verifyIdToken` | UID/Owner check | - | **N** | - | - | Default/None | Custom+next.config | try/catch | N | FB-Auth | - |
| 163 | `/api/settings/terms-config` | `GET,POST` | `verifyApiAuth` | UID/Owner check | Y | **N** | Y | - | Default/None | next.config/proxy | try/catch | N | Firestore | - |
| 164 | `/api/settings/ui-config` | `GET,POST` | `verifyIdToken` | UID/Owner check | - | **N** | - | - | Default/None | Custom+next.config | try/catch | N | FB-Auth | - |
| 165 | `/api/setup-admin-document` | `GET,POST` | `verifyIdToken` | UID/Owner check | - | **N** | - | - | Default/None | next.config/proxy | try/catch | N | - | - |
| 166 | `/api/sre/incidents` | `GET` | `verifyApiAuth` | Role-scoped | Y | **N** | - | - | N/A (GET) | next.config/proxy | Minimal/None | N | - | - |
| 167 | `/api/sre/maintenance` | `GET,POST` | `verifyApiAuth` | UID/Owner check | Y | **N** | - | - | Default/None | next.config/proxy | try/catch | N | - | - |
| 168 | `/api/sre/slo` | `GET` | `verifyApiAuth` | Role-scoped | Y | **N** | - | - | N/A (GET) | next.config/proxy | Minimal/None | N | - | - |
| 169 | `/api/student/check-active-trip` | `POST` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR) | - |
| 170 | `/api/student/check-pending-status` | `POST` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR) | - |
| 171 | `/api/student/dashboard-data` | `GET` | `withSecurity` | UID/Owner check | Y | Y | - | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR) | preprod-final-10-fixes.test.ts |
| 172 | `/api/student/notify-driver` | `POST` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | FCM | - |
| 173 | `/api/student/payment-history` | `GET` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR), Razorpay | - |
| 174 | `/api/student/renew-service-v2` | `POST` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR), Razorpay | - |
| 175 | `/api/student/request-profile-update` | `POST` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | - | - |
| 176 | `/api/student/trip-status` | `GET` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR) | preprod-final-10-fixes.test.ts, bus-isolation.spec.ts (+2) |
| 177 | `/api/student/waiting-flag` | `GET,POST,DELETE` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR), Redis-TCP | concurrency.test.ts, geofence-validation.test.ts (+7) |
| 178 | `/api/students/[id]/delete` | `DELETE` | `verifyApiAuth` | ModPerm | Y | **N** | - | - | Default/None | next.config/proxy | try/catch | N | - | - |
| 179 | `/api/students/[id]` | `GET` | `verifyApiAuth` | Role+Owner/ModPerm | Y | **N** | - | - | N/A (GET) | next.config/proxy | try/catch | N | Supabase(SR) | - |
| 180 | `/api/students/[id]/status` | `PATCH` | `withSecurity` | Role+Owner/ModPerm | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Supabase(SR) | - |
| 181 | `/api/students/[id]/update` | `PUT` | `verifyApiAuth` | ModPerm | Y | **N** | - | - | Default/None | next.config/proxy | try/catch | N | - | - |
| 182 | `/api/students/add` | `POST` | `verifyApiAuth` | Role+Owner/ModPerm | Y | Y | - | - | Default/None | next.config/proxy | Minimal/None | N | - | - |
| 183 | `/api/students` | `GET` | `verifyApiAuth` | Role+Owner/ModPerm | Y | Y | - | - | N/A (GET) | next.config/proxy | try/catch | N | Supabase(SR) | pagination.test.ts |
| 184 | `/api/tokenRefresh` | `POST` | `verifyIdToken` | UID/Owner check | - | **N** | - | - | Default/None | next.config/proxy | try/catch | N | FB-Auth, FCM | - |
| 185 | `/api/tracing/diagnostics/[traceId]` | `GET` | `verifyApiAuth` | Role-scoped | Y | **N** | - | - | N/A (GET) | next.config/proxy | Minimal/None | N | - | - |
| 186 | `/api/tracing/search` | `GET` | `verifyApiAuth` | Role-scoped | Y | **N** | - | - | N/A (GET) | next.config/proxy | Minimal/None | N | - | - |
| 187 | `/api/tracing/servicemap` | `GET` | `verifyApiAuth` | Role-scoped | Y | **N** | - | - | N/A (GET) | next.config/proxy | Minimal/None | N | - | - |
| 188 | `/api/unauth-users/cleanup` | `GET,POST` | `verifyCronAuth` | UID/Owner check | Y | **N** | - | - | Default/None | next.config/proxy | try/catch | N | Supabase(SR), FB-Auth | - |
| 189 | `/api/unauth-users/create` | `POST` | `withSecurity` | UID/Owner check | Y | Y | - | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | - | - |
| 190 | `/api/update-profile-photo` | `POST` | `withSecurity` | UID/Owner check | Y | Y | Y | Y | 256KB (wrapper) | Wrapper headers+X-Request-Id | Safe wrapper | N | Cloudinary | - |
| 191 | `/api/upload` | `POST` | `verifyTokenOnly` | - | - | Y | - | - | Custom | next.config/proxy | try/catch | N | Cloudinary | - |
| 192 | `/api/waiting-flag/acknowledge` | `POST` | `410 Gone` | - | - | **N** | - | - | Default/None | next.config/proxy | Minimal/None | N | - | - |
| 193 | `/api/waiting-flag/create` | `POST` | `410 Gone` | - | - | **N** | - | - | Default/None | next.config/proxy | Minimal/None | N | - | - |
