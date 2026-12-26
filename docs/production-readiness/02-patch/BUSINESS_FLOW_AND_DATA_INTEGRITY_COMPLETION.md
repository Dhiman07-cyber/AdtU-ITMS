# ADTU ITMS — Business Flow and Data Integrity Completion

**Purpose:** End-to-end documentation of the 4 core operational lifecycles, their files, DB tables/RPCs, Redis keys, external providers, state transitions, and preservation invariants.  
**Links:** [DATA_FLOW_AND_API_INVENTORY.md](./DATA_FLOW_AND_API_INVENTORY.md), [REDIS_USAGE_AND_CACHE_AUDIT.md](./REDIS_USAGE_AND_CACHE_AUDIT.md), [DATABASE_AND_QUERY_PERFORMANCE_AUDIT.md](./DATABASE_AND_QUERY_PERFORMANCE_AUDIT.md).

---

## 1. Application Lifecycle (Create → Review → Approve/Reject → Renew)

```mermaid
flowchart LR
  Entry["/apply or /student/apply"] --> Form["/apply/form (5-step wizard)"]
  Form --> Draft["Draft / Submit API"]
  Draft --> PG_App[("applications + policy binding trigger")]
  PG_App --> Review["/admin/applications/[id] (or /moderator)"]
  Review --> Approve["approve_application / finalize_application_approval RPC"]
  Review --> Reject["finalize_application_rejection RPC + Email"]
  Approve --> Seat["Student Profile + Seat / Bus / Route Assignment"]
  Seat --> Renew["/student/renew -> Razorpay -> approve_renewal_with_seat RPC"]
```

- **Entry points:** `/apply/form` (unified create/draft/edit/submit), `/apply/status/[id]` (applicant view), `/admin/applications` & `/admin/applications/[id]` (also re-exported at `/moderator/applications*`), `/student/renew`.
- **Integrity guarantees:** `application_policy_binding_guard` trigger pins policy revision at submission; atomic approval/rejection RPCs prevent double approvals; renewals preserve historical payment & session snapshots.
- **Known gap:** `/apply/verify` is a 49-line stub; `GET /api/applications/all?search=` uses unindexed JSONB `ilike`.

---

## 2. Student, Trip, GPS & Waiting Flag Lifecycle

```mermaid
sequenceDiagram
  participant D as Driver (/driver/live-tracking)
  participant W as driver-tracker-worker.js (3s)
  participant API as Next.js API + gps-pipeline
  participant R as Redis (REDIS_URL / PICKUP_REDIS_URL)
  participant PG as PostgreSQL (Supabase)
  participant WS as WS Relay (server/)
  participant S as Student (/student/track-bus)

  D->>API: Start Trip (acquire_registered_trip_lock RPC)
  PG-->>R: trip:active:<busId> (EX 120 hint)
  W->>D: tick (every 3000ms)
  D->>API: HTTP POST GPS fix
  API->>R: Lua EVAL gps:last:<busId> / gps:trip-guard:<tripId> (fail-closed prod)
  API->>PG: Update current trip location + generation fencing
  API->>WS: broadcast (role='server', WS_PRIVILEGED_TOKEN)
  WS->>PG: Verify readCurrentTripLocation(busId, tripId) (age <= 30s)
  WS-->>S: bus_location_update (shift-isolated; 4403 mismatch)
  S->>API: Waiting flag -> PG waiting_flags + ephemeral PICKUP_REDIS_URL (EX 900)
  D->>API: Ack / Boarded -> pickup_boarding_outcomes + cleanup queue
```

- **State & fencing:** `active_trips` enforces `UNIQUE(bus_id)`, `UNIQUE(driver_id)`, `UNIQUE(trip_id)` (no `UNIQUE(route_id)`). `bus_trip_generations` prevents stale fixes from earlier trips overwriting newer trips.
- **Pickup Eligibility & Rate Rules (Must Preserve):**
  - Continuous corridor projection with direction-aware eligibility — **no named-stop-only eligibility**.
  - **One active request** per student (`waiting_flags` unique partial index on `status IN ('raised', 'acknowledged', 'waiting')`).
  - **Existing `PT429` 30-second cooldown:** enforced in PostgreSQL (`supabase/COMPLETE_SCHEMA.sql:5785-5786`: `RAISE EXCEPTION USING ERRCODE='PT429', MESSAGE='Wait 30 seconds before another pickup request'`) and mapped to HTTP `429` / `FLAG_COOLDOWN_ACTIVE` in `src/app/api/student/waiting-flag/route.ts:175-180`.
  - **Idempotent retry behavior** on pickup submission and trip re-entry (`COMPLETE_SCHEMA.sql:909,3276`).
  - **No per-trip quota** and **no `PT430`** (verified: 0 occurrences of `PT430` in `src/` and `supabase/`).
- **Privacy invariant:** Student pickup coordinates live **exclusively** in non-persistent `PICKUP_REDIS_URL` (`CONFIG GET save appendonly` verified before writes, 900s TTL) — never persisted to PG or logs.
- **Reassignment & rollback:** `reassign_students_atomically` and `execute_reassignment_rollback` RPCs protect seat allocations atomically.
- **Tests:** `e2e/trip-lifecycle-integrated.spec.ts`, `e2e/waiting-flag-lifecycle.spec.ts`, `e2e/bus-isolation.spec.ts`, `tests/live-integration/04-gps-redis.spec.ts`, `trip-location-fencing.mjs`, `private-pickup-resilience.mjs`.

---

## 3. Financial Lifecycle (Razorpay, Webhook, Recovery & Receipts)

```mermaid
flowchart TD
  Start["/student/renew or /apply/form Step 4-5"] --> Order["POST /api/payment/razorpay/create-order"]
  Order --> Pending[("public.payments (Pending, authoritative fee/session snapshot)")]
  Order --> Rzp["Razorpay Checkout"]
  Rzp --> Verify["POST /api/payment/razorpay/verify-payment (BUG: expects camelCase userId!)"]
  Rzp --> WH["POST /api/payment/webhook/razorpay (HMAC timingSafeEqual + order fetch + paise/INR bind)"]
  Verify --> Proc["processCapturedPayment() (inFlightPayments + durable idempotency)"]
  WH --> Proc
  Proc --> Done[("payments (Completed, immutable trigger + no DELETE RLS)")]
  Done --> Rec["GET /api/payment/receipt/[paymentId] (RSA-2048 signed PDF + ADTU-R2- QR)"]
```

- **CRITICAL VERIFIED BUG:** `create-order` writes `snake_case` notes (`user_id`, `order_type`, …); `verify-payment` & `payment.service.ts` self-healing read `camelCase` (`userId`, `type`/`purpose`), causing HTTP `403` on client verification.
- **Integrity guarantees:** `chk_payments_completed_session`, `idx_payments_one_completed_per_session`, `idx_payments_unique_razorpay_payment_id`, `idx_payments_unique_offline_tx_id`, `protect_completed_payments_trigger`, `payments_no_delete` RLS policy.
- **Tests:** `tests/live-integration/06-payment-idempotency.spec.ts`, `07-native-postgres-payments.spec.ts`, `08-razorpay-and-receipts.spec.ts`, `src/domains/payment/__tests__/payment-verification.test.ts`.

---

## 4. Identity & Authorization Lifecycle

- **Sign-in:** Firebase Auth (IndexedDB persistence) → `Authorization: Bearer <idToken>` on APIs, Path B `{ type: 'auth', token }` on WebSockets.
- **Verification & Role Resolution:** `adminAuth.verifyIdToken()` (currently **missing `checkRevoked: true`**) → PG `users.role` via `role-cache.ts` (5m LRU) + Redis invalidation (`role_invalidate` / `itms:roles:invalidate`).
- **Active-Status Enforcement:** Suspended moderators/drivers blocked with `403` in `withSecurity` / `verifyApiAuth`, and evicted with `4401` on WS via Redis invalidation + 15s bounded PG revalidation (`heartbeat-service.ts`).
- **Shift Isolation:** Students only receive WS updates for compatible active trip shift (`4403 SHIFT_MISMATCH`).
