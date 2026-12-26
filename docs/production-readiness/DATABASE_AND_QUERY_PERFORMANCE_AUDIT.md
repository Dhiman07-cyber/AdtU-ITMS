# ADTU ITMS — Database and Query Performance Audit

**Audit Phase:** Phase 1 (100% Read-Only Discovery)  
**Authoritative Schema File:** `supabase/COMPLETE_SCHEMA.sql` (**6,167 lines**)  
**Evidence Status:** Static SQL & codebase audit `[VERIFIED]`; live row counts & `EXPLAIN ANALYZE` plans are `[UNVERIFIED / UNKNOWN]`.

---

## 1. Connection Architecture & Pooling

- **Driver:** `@supabase/supabase-js` (`^2.111.0`) exclusively over HTTPS PostgREST + RPCs.
- **Direct `pg` Pool:** **ZERO** imports of `from 'pg'` or `new Pool(` anywhere in `src/`.
- **Server Client (`src/lib/supabase-server.ts`):**
  - Singleton service-role client (`SUPABASE_SECRET_KEY || SUPABASE_SERVICE_ROLE_KEY`).
  - `persistSession: false`, `autoRefreshToken: false`, `realtime.eventsPerSecond: 0`.
  - Global `fetch` wrapped with **`AbortSignal.timeout(10000)` (10s)**.
  - **Bypasses PostgreSQL RLS completely** — all multi-tenant / role authorization must be enforced in API routes & services.
- **Browser Client (`src/lib/supabase-client.ts`):** Anon/publishable singleton (`supabase`, `db`).
- **Connection Pooling:** Managed externally by Supabase/PgBouncer (`[UNVERIFIED]` live pool mode/limits). No in-process pool exhaustion risk in Next.js because PostgREST uses stateless HTTP.

---

## 2. Schema Inventory (`supabase/COMPLETE_SCHEMA.sql`)

| Object Type | Verified Count | Key Notes |
|---|---|---|
| **Tables** | **32** | All 32 tables have `ENABLE ROW LEVEL SECURITY` (**100% RLS enabled**). |
| **RLS Policies** | **44** | No `USING (true)`/`WITH CHECK (true)` write policies for `anon`/`authenticated`. |
| **Default-Deny / `service_role`-Only Tables** | **10** | `academic_policy_reconciliation_log`, `academic_policy_revisions`, `bus_fee_revisions`, `bus_trip_generations`, `pickup_block_audit`, `pickup_boarding_outcomes`, `pickup_driver_blocks`, `pickup_runtime_cleanup`, `trip_live_locations`, `trip_notification_jobs`. |
| **Functions / RPCs** | **105** | Atomic mutations: `acquire_trip_lock`, `acquire_registered_trip_lock`, `end_trip_atomically`, `assign_drivers_atomically`, `assign_routes_atomically`, `reassign_students_atomically`, `execute_reassignment_rollback`, `soft_block_student_with_seat_release`, `approve_application`, `approve_renewal_with_seat`, `process_payment_refund_atomic`, `processed_payments_acquire`/`release`/`cleanup`, `reap_stale_trip_batch`, `expire_waiting_flag_batch`, `run_retention_cleanup_batch`, etc. |
| **Triggers** | **28** | Immutability/guards: `protect_completed_payments_trigger`, `bus_fee_revision_immutable`, `academic_policy_revision_mutation_guard`, `application_policy_binding_guard`, `guard_active_bus_assignment`, `guard_live_driver_assignment`, `validate_dynamic_pickup`, `pickup_boarded_outcome`, `queue_pickup_runtime_cleanup`, `enqueue_start_notification`, `enqueue_end_notification`, `remember_trip_generation`, `advance_rebound_trip_generation`. |
| **Indexes** | **72** | Includes **10 unique partial/composite indexes**. |
| **Views** | **4** | `academic_policy_reconciliation_required`, `bus_recovery_snapshots`, `bus_stop_counts_view`, `current_trip_live_locations`. |
| **Explicit Foreign Keys** | **6** | Schema relies heavily on text UIDs, RPCs, and triggers rather than relational FK constraints. |

### Verified Schema Findings & Discrepancies

1. **`active_trips` lock constraint discrepancy:**
   - Has `PRIMARY KEY (id)`, `UNIQUE (bus_id)`, `UNIQUE (driver_id)`, `UNIQUE (trip_id)`, `CHECK (status = 'active')`.
   - **NO `UNIQUE (route_id)`** constraint (multiple buses can operate on the same route concurrently; conflicts with "three-way unique lock" wording in `.agents/AGENTS.md`).
2. **Duplicate unique partial index on `waiting_flags`:**
   - `idx_waiting_flags_one_active_student` and `pickup_one_active_student` both enforce uniqueness on `(student_uid) WHERE status IN ('raised', 'acknowledged', 'waiting')`. Redundant write/index maintenance overhead.
3. **Strong Payment Integrity Constraints:**
   - `chk_payments_completed_session` requires session years on `Completed` payments.
   - `idx_payments_one_completed_per_session` prevents double completed payments per student/session.
   - `idx_payments_unique_razorpay_payment_id` and `idx_payments_unique_offline_tx_id` prevent duplicate IDs.
   - `payments_no_delete` RLS policy + `protect_completed_payments_trigger` enforce append-only immutability.
   - Note: **No double-entry journal table** exists — the schema implements an immutable append-only `payments` table.
4. **Health Probe Table Mismatch:**
   - `src/app/api/health/db/route.ts` queries `realtime_driver_locations`, which does **not** appear in `COMPLETE_SCHEMA.sql` (verify against live DB).

---

## 3. Query Performance Hotspots (`src/`)

### A. `select('*')` Usage: **50 occurrences across 30 non-test files**

| File | Occurrences | Impact |
|---|---|---|
| `src/domains/identity/repositories/identity.repository.pg.ts` | **9** | Fetches full user/profile rows on auth/identity lookups |
| `src/app/api/students/route.ts` | **4** | Heavy student row transfer in list/detail endpoints |
| `src/app/api/student/dashboard-data/route.ts` | **4** | Fetches full `buses` and `routes` rows including large geometry/stops JSON |
| `src/app/api/admin/firestore-cleanup/route.ts` | **4** | Legacy cleanup route |
| `src/domains/driver/services/profile-update-review.service.ts` | **2** | Driver profile review |
| `src/domains/student/repositories/student.repository.pg.ts` | **2** | Student repo |
| `src/app/api/admin/fcm/invalidTokens/route.ts` | **2** | Token cleanup |
| Other 23 files | **23** | 1 occurrence each |

### B. N+1 / DB-Calls-in-Loop: **5 verified sites**

| File & Line | Operation in Loop | Assessment |
|---|---|---|
| `src/app/api/admin/reassign-students/route.ts:313` | `reassignment_logs` insert inside loop | **Batch-insert candidate** |
| `src/app/api/admin/simulate-deadlines/route.ts:126` | `soft_block_student_with_seat_release` RPC inside loop | Admin simulation; watch runtime for large cohorts |
| `src/app/api/cron/cleanup-expired-students/route.ts:333` | `soft_block_student_with_seat_release` RPC inside loop | Cron batch; bounded concurrency / batch RPC candidate |
| `src/domains/gps/services/reconcile-pickup-cleanup.ts:19` | `confirm_pickup_runtime_cleanup` RPC inside loop | Batch RPC candidate |
| `src/domains/trip/services/trip-notification.service.ts:49` | `get_trip_notification_tokens` paged RPC in loop | **Intentional** 500-row batch pagination (acceptable) |

### C. Pagination: **14 offset sites, 0 keyset/cursor sites**

All paginated queries use `.range(offset, offset + limit - 1)`:
- `trip-dwell-logs`, `applications/all`, `reassignment-logs`, `students`
- `application.repository.pg.ts`, `audit.repository.pg.ts`, `identity.repository.pg.ts`
- `trip-notification.service.ts`, `payments-supabase.ts`, `reassignment-logs-supabase.ts`

For large append-only tables (`audit_events`, `payments`, `applications`, `stop_dwell_logs`), offset pagination degrades as `offset` grows. Consider keyset pagination (`created_at, id`) only after measuring table sizes and query plans.

### D. Other Query Hotspots
- **Unindexed leading-wildcard `ilike` on JSONB:** `GET /api/applications/all?search=...` runs `.select('*').or('...ilike...')` on `form_data->>fullName` etc.
- **Sequential ID-variation fallback queries:** `GET /api/student/dashboard-data` `lookupBus()` runs multiple fallback queries when canonical IDs differ.
- **Write side-effect on GET:** `GET /api/driver/dashboard-data` expires `waiting_flags` and cleans Redis pickup points during a read request.
- **Minor waterfall:** `GET /api/admin/dashboard-counts` runs `resolveCurrentAcademicPolicyRevision()` → `getCurrentBusFee()` sequentially after `Promise.all`.

---

## 4. Unverified Items (Require Live Supabase Access)

- `[UNVERIFIED / UNKNOWN]` Live table row counts and bloat stats (`pg_stat_user_tables`).
- `[UNVERIFIED / UNKNOWN]` Actual PostgreSQL `EXPLAIN (ANALYZE, BUFFERS)` query plans.
- `[UNVERIFIED / UNKNOWN]` Live Supabase connection pooler configuration and active connection counts.
- `[UNVERIFIED / UNKNOWN]` Whether `realtime_driver_locations` exists in live Supabase (absent from `COMPLETE_SCHEMA.sql`).
