# ADTU ITMS — Performance Baseline Completion

**Purpose:** Separates **verified static source-code issues** from **runtime measurements** (`[NOT MEASURED]`) and documents the exact read-only measurement & SQL procedures needed before claiming optimization gains.  
**Preserves:** [PERFORMANCE_BASELINE_AND_BOTTLENECKS.md](./PERFORMANCE_BASELINE_AND_BOTTLENECKS.md), [DATABASE_AND_QUERY_PERFORMANCE_AUDIT.md](./DATABASE_AND_QUERY_PERFORMANCE_AUDIT.md), [REDIS_USAGE_AND_CACHE_AUDIT.md](./REDIS_USAGE_AND_CACHE_AUDIT.md).

---

## 1. Classification of Every Key Performance Observation

| Area | Observation | Classification | Exact Location |
|---|---|---|---|
| **Assets** | `public/bg/bg-2.png` (3.15 MB) unused; `theme-bg.png` (2.22 MB) PNG used on student/driver pages; `adtu2.jpg` (702 KB), `adtu-itms-logo.png` (739 KB) | **Source-code issue verified** | `public/bg/*`, `public/landing/*`, `driver/page.tsx:306`, `student/page.tsx:347`, `student/track-bus/page.tsx:991` |
| **Images** | 25 raw `<img>` tags bypassing `next/image` optimization | **Source-code issue verified** | Listed in [UI_COMPONENT_AND_ASSET_INVENTORY.md](./UI_COMPONENT_AND_ASSET_INVENTORY.md) |
| **Caching Headers** | No long-term `Cache-Control` for `/maps/guwahati.pmtiles` (2.51 MB) or `/bg/*` | **Source-code issue verified** | `next.config.ts`, `nginx/nginx.conf` |
| **Code Splitting** | 11+ monolithic `'use client'` pages (1,300–2,520 LOC each) | **Suspected bottleneck** (needs bundle size check) | `apply/form` (2520L), `driver/live-tracking` (2323L), `admin/renewal-service` (2126L), `admin/applications/[id]` (1953L), `admin/applications` (1925L) |
| **DB Projections** | **50 `.select('*')` occurrences across 30 non-test files** | **Source-code issue verified** | Full list in [AFFECTED_FILE_INVENTORY.md](./AFFECTED_FILE_INVENTORY.md) |
| **DB N+1 Loops** | 4 actionable DB-call-in-loop sites (+ 1 intentional 500-row paging loop) | **Source-code issue verified** | `reassign-students:313`, `simulate-deadlines:126`, `cleanup-expired-students:333`, `reconcile-pickup-cleanup:19` |
| **DB Search** | Leading-wildcard `ilike` on JSONB fields (`form_data->>fullName`, etc.) with `select('*')` | **Source-code issue verified** | `src/app/api/applications/all/route.ts` |
| **DB Pagination** | 14 offset `.range()` sites; 0 keyset/cursor sites | **Suspected bottleneck** (depends on live row counts) | `audit_events`, `payments`, `applications`, `stop_dwell_logs` |
| **DB Indexes** | Duplicate unique partial index on `waiting_flags` (`idx_waiting_flags_one_active_student` & `pickup_one_active_student`) | **Schema verified** | `supabase/COMPLETE_SCHEMA.sql` |
| **API Waterfall / GET Side-Effect** | `admin/dashboard-counts` sequential policy → fee call; `driver/dashboard-data` 7 parallel queries + write cleanup on GET | **Source-code issue verified** | `src/app/api/admin/dashboard-counts/route.ts`, `src/app/api/driver/dashboard-data/route.ts` |
| **Redis** | Double-publish/subscribe on `role_invalidate` + `itms:roles:invalidate`; `memFlagsHydrated` no in-memory TTL; `payment/recover` missing timeout & unbounded `localCache` Map | **Source-code issue verified** | `role-cache-redis.ts`, `server/redis-broadcast.ts`, `gps-redis-guard.ts`, `payment/recover/route.ts` |
| **Runtime Metrics** | LCP, INP, CLS, TTFB, JS bundle sizes, p50/p95/p99 API latency, DB query durations, Redis RTT, WS delay, CPU/RAM | **Not yet measured** | Live/staging access required |

---

## 2. Database Reconciliation Summary (`supabase/COMPLETE_SCHEMA.sql`)

Verified via deterministic Node script against `COMPLETE_SCHEMA.sql` (**6,168 lines**):

| Object | `COMPLETE_SCHEMA.sql` Count | Live DB Count | Notes / Methodology |
|---|---:|---:|---|
| **Tables (`CREATE TABLE`)** | **32** (unique: **32**) | `[UNVERIFIED]` | Parsed quoted `public."..."` identifiers |
| **Columns (inside `CREATE TABLE`)** | **463** | `[UNVERIFIED]` | Excludes `CONSTRAINT`, `PRIMARY KEY`, `UNIQUE`, `FOREIGN KEY`, `CHECK` lines |
| **RLS-enabled tables** | **32 / 32 (100%)** | `[UNVERIFIED]` | `ALTER TABLE ... ENABLE ROW LEVEL SECURITY` |
| **RLS policies** | **44** | `[UNVERIFIED]` | `CREATE POLICY ... ON ...` |
| **Default-deny tables (RLS, 0 policies)** | **10** | `[UNVERIFIED]` | `academic_policy_reconciliation_log`, `academic_policy_revisions`, `bus_fee_revisions`, `bus_trip_generations`, `pickup_block_audit`, `pickup_boarding_outcomes`, `pickup_driver_blocks`, `pickup_runtime_cleanup`, `trip_live_locations`, `trip_notification_jobs` |
| **Functions / RPCs** | **109** `CREATE` (**105** unique names) | `[UNVERIFIED]` | 4 overloaded/re-created; **98** `SECURITY DEFINER` occurrences |
| **Triggers** | **28** (unique: **28**) | `[UNVERIFIED]` | `CREATE TRIGGER` |
| **Indexes** | **72** total (**10** unique, **13** partial `WHERE`) | `[UNVERIFIED]` | `CREATE [UNIQUE] INDEX` |
| **Views** | **4** unique | `[UNVERIFIED]` | `academic_policy_reconciliation_required`, `bus_recovery_snapshots`, `bus_stop_counts_view`, `current_trip_live_locations` |
| **Explicit Foreign Keys (`REFERENCES`)** | **6** | `[UNVERIFIED]` | Schema relies on text UIDs, triggers, and atomic RPCs |
| **`realtime_driver_locations` mentions** | **0** | `[UNVERIFIED]` | Queried by `src/app/api/health/db/route.ts:34` — **conflict confirmed** |

---

## 3. Read-Only Commands to Collect Live Baseline (When Access Available)

### A. Live PostgreSQL (Supabase SQL Editor — strictly read-only)
```sql
SELECT schemaname, relname, n_live_tup, pg_size_pretty(pg_total_relation_size(relid)) AS size
FROM pg_stat_user_tables ORDER BY n_live_tup DESC LIMIT 30;

SELECT indexname, tablename, idx_scan, idx_tup_read, pg_size_pretty(pg_relation_size(indexrelid)) AS size
FROM pg_stat_user_indexes ORDER BY idx_scan ASC, pg_relation_size(indexrelid) DESC LIMIT 30;

SELECT to_regclass('public.realtime_driver_locations') AS realtime_driver_locations_exists;
```

### B. Live Redis (Read-only CLI)
```bash
redis-cli INFO memory
redis-cli INFO persistence
redis-cli CONFIG GET maxmemory maxmemory-policy save appendonly
redis-cli --latency -i 1
```

### C. Frontend & API Baseline Methodology
| Metric | Tool / Method | Conditions | Acceptance Threshold (Target) |
|---|---|---|---|
| LCP / INP / CLS | Lighthouse / Playwright trace | Cold & warm cache, 4G throttle, mobile + desktop | LCP ≤ 2.5s, INP ≤ 200ms, CLS ≤ 0.1 |
| JS Bundle Size | `next build` output | Production build | Track per-route First Load JS delta |
| API p50 / p95 / p99 | Prometheus `/api/metrics` + `scripts/staging/orchestrator.ts` | Representative campus load | Set baseline before claiming gains |
| GPS Delivery Delay | `scripts/gps/gps-route-runner.ts` | Driver POST → student WS frame | Track end-to-end delta |
| WS Health & Memory | `ws1:9090/metrics` | Steady-state + reconnect burst | Bounded heap growth, 0 leak |
