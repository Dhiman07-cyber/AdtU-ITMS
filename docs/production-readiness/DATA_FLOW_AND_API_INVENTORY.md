# ADTU ITMS — Data Flow and API Inventory

**Audit Phase:** Phase 1 (100% Read-Only Discovery)  
**Total API Routes:** **193** (`src/app/api/**/route.ts`)  
**Total Bounded Domains:** **16** (`src/domains/*`)

---

## 1. API Route Security & Dependency Coverage Summary

| Metric (across 193 `route.ts` files) | Count | Notes |
|---|---|---|
| `withSecurity` wrapper (`src/lib/security/api-security.ts`) | **92** | Full wrapper: Firebase ID token, PG `resolveUserRole()`, active-status gate, CSRF origin check, 256 KB body cap, rate limit, Zod, safe error handling, security headers, `X-Request-Id`. |
| `verifyApiAuth` (`src/lib/security/api-auth.ts`) | **50** | Token + role + active-status gate; **no built-in rate limiting or CSRF check**. |
| Direct `verifyIdToken` calls | **23** | Often omit `checkRevoked: true` (system-wide). |
| `verifyCronAuth` (`src/app/api/cron/*`) | **11** | Timing-safe `CRON_SECRET` Bearer check. |
| `verifyTokenOnly` / `verifyToken` | **5** | Authenticated identity without role restriction. |
| `requireTransportEntitlement` | **3** | `student/check-active-trip`, `student/notify-driver`, `student/trip-status`. |
| `requireAdmin` | **2** | `admin/migrations/run-calendar`, `admin/migrations/run-route`. |
| **Routes WITHOUT rate limiting** | **77** | Many `verifyApiAuth`, `verifyIdToken`, and public read routes. |
| Routes using Zod validation schemas | **77** | `validation-schemas` / `*Schema`. |
| Routes touching Supabase | **84** | Via service-role singleton `getSupabaseServer()`. |
| Routes referencing Firebase (`adminAuth`/`adminDb`/`fcm`) | **63** | Auth token check, FCM push, plus legacy Firestore (`feedback`, config/health/export). |
| Routes touching Redis | **6** | `driver/pickup-point`, `fleet/force-end-trip`, `health`, `metrics`, `payment/recover`, `student/waiting-flag`. |
| Routes touching Razorpay / Cloudinary / Email | **11 / 8 / 2** | Payments / media uploads / Resend+Nodemailer. |

---

## 2. Routes Without Standard Auth Helpers (15 Verified)

| Route | Method | Auth / Status | Finding |
|---|---|---|---|
| `/api/admin/alerts` | `POST` | HMAC-SHA256 `AM_WEBHOOK_SECRET` (`timingSafeEqual`) | Fails closed in prod; dev mode warns; **no rate limit**. |
| `/api/create-first-admin` | `POST` | `x-bootstrap-secret` HMAC + IP RL (5/10m) + empty DB check | Safe fail-closed bootstrap. |
| `/api/payment/webhook/razorpay` | `POST` | Razorpay HMAC-SHA256 + `timingSafeEqual` + server order fetch + paise/INR bind | **No rate limit** on webhook endpoint. |
| `/api/payment/razorpay/webhook` | `POST` | Re-export alias of canonical webhook | Identical. |
| `/api/driver/end-trip` | `POST` | `410 Gone` tombstone | Successor: `/api/driver/end-journey-v2`. |
| `/api/waiting-flag/create` | `POST` | `410 Gone` tombstone | Successor: `/api/student/waiting-flag`. |
| `/api/waiting-flag/acknowledge` | `POST` | `410 Gone` tombstone | Successor: `/api/driver/ack-flag`. |
| `/api/buses/[id]/view` | `GET` | **Public unauthenticated read** | Calls `getBusById(id)`; **no rate limit**. |
| `/api/routes/[id]/view` | `GET` | **Public unauthenticated read** | Calls `getRouteById(id)`; **no rate limit**. |
| `/api/check-first-user` | `GET` | **Public unauthenticated read** | `users` exact head count; **no rate limit**. |
| `/api/academic-policy` | `GET` | Public read | **No rate limit**. |
| `/api/faculties` | `GET` | Public static/reference read | **No rate limit**. |
| `/api/landing-video` | `GET` | Public landing config read | **No rate limit**. |
| `/api/health` | `GET` | Public health check (`?liveness=1` fast path) | Checks Supabase, Redis, Firebase, heap. |
| `/api/health/db` | `GET` | Public DB health check | **[BUG RISK]** Queries `realtime_driver_locations`, which is **not in `COMPLETE_SCHEMA.sql`**. |

---

## 3. Layered Backend Architecture

- **No `src/services/` or `src/repositories/` top-level directories.** Code is organized into:
  - **`src/domains/` (16 bounded domains):** `admin`, `analytics`, `application`, `audit`, `calendar`, `driver`, `fleet`, `gps`, `identity`, `notification`, `payment`, `realtime`, `route`, `seat`, `student`, `trip`.
  - **Repository naming:** `*.repository.pg.ts` files are **Supabase PostgREST** repositories (not direct `pg` pools), named `.pg.ts` to distinguish them from legacy Firestore repositories.
  - **`src/lib/services/`:** Cross-cutting services (`payments-supabase.ts`, `reassignment-logs-supabase.ts`, `reassignment-service.ts`, `session-activation.service.ts`, `trip-lock-service.ts`, `trip-snapshot-cache.ts`, `driver-display-cache.ts`, `fcm-notification-service.ts`, `receipt.service.ts`, `receipt-pdf.ts`).
  - **`src/lib/payment/`:** Razorpay client/service, state machine, fee snapshot.
  - **`src/lib/security/`:** `api-security.ts`, `api-auth.ts`, `rate-limiter.ts`, `role-cache.ts`, `role-cache-redis.ts`, `moderator-permissions.ts`, `driver-status.ts`, `validation-schemas.ts`, `cron-auth.ts`, `document-crypto.service.ts`.
  - **`src/lib/observability/`:** `logger.ts`, `health.ts`, domain metrics, SRE SLO/incident/maintenance.
  - **`src/infrastructure/migration/`:** Migration runner, contracts, rollback manager.
  - **`src/data/`:** Static JSON datasets (`All_stops.json`, `faculties_departments.json`, `footer/*.json`, `notification_templates.ts`).

---

## 4. End-to-End Data Flow Traces (Key Workflows)

### A. Admin Dashboard (`/admin` → `GET /api/admin/dashboard-counts`)
```text
src/app/admin/page.tsx ('use client')
  → GET /api/admin/dashboard-counts
  → withSecurity (roles: admin/moderator, RL, CSRF)
  → Promise.all([
       PG RPC: get_student_profile_counts,
       PG RPC: get_application_counts,
       PG head count: driver_profiles (select '*', head: true),
       domains/fleet: getAllBuses(),
       domains/route: routeService.getAll(),
       Firestore adminDb: feedback count (last 7 days),   <-- dual-store remnant
       PG: active_trips (status='active', expires_at > now),
       paymentsSupabaseService.getPaymentStats()
     ])
  → sequential: resolveCurrentAcademicPolicyRevision() → getCurrentBusFee()  <-- minor waterfall
```

### B. Applications List (`/admin/applications` → `GET /api/applications/all`)
```text
src/app/admin/applications/page.tsx ('use client')
  → GET /api/applications/all?limit=50&offset=0&search=...
  → verifyApiAuth(['admin','moderator'])
  → requireModeratorPermission(auth, 'applications', 'canView')
  → applyRateLimit(READ)
  → if search: .from('applications').select('*').or('...ilike...').range(offset, offset+limit-1)
      ⚠ Unindexed leading-wildcard ilike on JSONB fields (form_data->>fullName, etc.) + select('*')
  → else: application.repository.pg.ts -> getAllPaginated(limit, offset) [offset pagination]
```

### C. Student Dashboard (`/student` → `GET /api/student/dashboard-data`)
```text
src/app/student/page.tsx ('use client')
  → GET /api/student/dashboard-data
  → withSecurity (role: student, RL)
  → Promise.all([ student_profiles getByUid, latest applications row ])
  → getTransportEntitlement(studentData)
  → Promise.all([
       lookupBus()   ⚠ multiple ID-variation fallback queries + select('*'),
       lookupRoute() ⚠ select('*') including heavy geometry/stops JSON
     ])
  → getCachedDriverDisplay()
  → getSharedBusTripSnapshot() (coalesced singleflight cache)
```

### D. Driver Active Trip / Dashboard (`/driver` → `GET /api/driver/dashboard-data`)
```text
src/app/driver/page.tsx ('use client')
  → GET /api/driver/dashboard-data
  → withSecurity (role: driver, RL)
  → Promise.all([ driver_profiles, active_trips ])
  → if off-duty: fallback buses query
  → Promise.all([ buses, routes, waiting_flags, all non-inactive buses,
                  all active_trips, student_profiles roster, pickup_driver_blocks ])  (7 parallel queries)
  → SIDE EFFECT ON GET: cleans up expired waiting_flags & ephemeral Redis pickup points
  → joins Redis getPickupPointsForBus() (PICKUP_REDIS_URL)
  ✓ Uses explicit column projections (0 select('*'))
```

### E. Live GPS Telemetry Pipeline (Authoritative Path)
```text
Driver Browser (/driver/live-tracking)
  ← public/workers/driver-tracker-worker.js ('tick' every 3000ms)
  → HTTP POST GPS fix to Next.js API
  → gps-pipeline.service (bounds, speed, timestamp validation)
  → gps-redis-guard.ts atomic Lua EVAL on gps:last:<busId> / gps:trip-guard:<tripId>
      (fails closed outside dev/test if Redis unavailable)
  → PostgreSQL write (current trip location)
  → emitEvent() → WebSocketTransport (role='server', WS_PRIVILEGED_TOKEN)
  → server/socket-router.ts handle('broadcast')
      → verifies PG readCurrentTripLocation(busId, tripId) (ownership_generation, fix_time, age ≤ 30s)
      → replaces payload with toTripLocationEvent(current)
      → wsServer.broadcastToChannel() [local single-node fanout, 16 KB backpressure cap]
  → Subscribed Student / FleetMap clients (shift-isolated, 4403 on mismatch)
```

### F. Razorpay Payment Flow (CRITICAL BUG IDENTIFIED)
```text
Client (/student/renew or /apply/form)
  → POST /api/payment/razorpay/create-order
      → Server derives fee, session years, academic policy revision
      → Writes snake_case orderNotes: { user_id, order_type, duration_years, ... }  [line 169-178]
      → Persists Pending row in public.payments (fail-closed)
  → Razorpay Checkout completes
  → POST /api/payment/razorpay/verify-payment
      → Fetches order & payment from Razorpay
      → Reads camelCase notes: noteString(trustedNotes, 'userId')  [line 96-105]
      → FAILS WITH HTTP 403 "Payment order does not belong to the authenticated user" ❌
  → Webhook path: POST /api/payment/webhook/razorpay
      → HMAC-SHA256 + timingSafeEqual + order fetch + paise/INR binding
      → processCapturedPayment() self-healing branch ALSO reads notes.userId / notes.type (line 183, 202-203) ❌
```

---

## 5. Legacy Dual-Store Remnants (Firestore `adminDb`)

- **Client SDK (`firebase/firestore`):** **0 imports** across `src/`.
- **Admin SDK (`adminDb`):** **19 non-test files** still reference it:
  - APIs: `admin/dashboard-counts`, `admin/export-firestore`, `admin/firestore-cleanup`, `admin/firestore-health`, `report-bus-issue`.
  - Services/repos: `analytics.repository.ts`, `notification.repository.pg.ts`, `deadline-config-service.ts`, `firebase-admin.ts`.
  - Migration scripts: `d1`, `d1b–d1f`, `d3`, `d4`, `d6`, `d7`.

---

## 6. Unverified Items

- `[UNVERIFIED]` Full individual request/response payload sizes and P95 latencies under live traffic.
- `[UNVERIFIED]` Whether `GET /api/health/db` fails in production due to `realtime_driver_locations`.
