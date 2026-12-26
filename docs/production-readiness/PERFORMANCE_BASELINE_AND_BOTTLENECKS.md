# ADTU ITMS — Performance Baseline and Bottlenecks

**Audit Phase:** Phase 1 (100% Read-Only Discovery)  
**Honesty Rule:** No live servers, browsers, databases, or Redis instances were benchmarked during this strictly read-only static audit. All runtime latency/Web Vitals figures are marked **`[UNKNOWN — NOT MEASURED]`**. Any numbers quoted from older repository docs are explicitly labeled as historical doc claims, **not** fresh Phase 1 measurements.

---

## 1. Measurement Baseline Status Table

| Metric | Current Phase 1 Value | Status | How to Measure Next (Phase C/D Pre-Change) |
|---|---|---|---|
| Initial application load (`/`, `/login`) | UNKNOWN | `[NOT MEASURED]` | Lighthouse / Playwright trace (cold + warm cache, throttled 4G) |
| Route transition time | UNKNOWN | `[NOT MEASURED]` | Playwright navigation timing across role tabs |
| Admin / Student / Driver dashboard load | UNKNOWN | `[NOT MEASURED]` | Browser DevTools Network + API `Server-Timing` / Prometheus |
| Application list (`/admin/applications`) | UNKNOWN | `[NOT MEASURED]` | Measure with/without `?search=...` (JSONB `ilike` cost) |
| Application detail / review (`[id]`) | UNKNOWN | `[NOT MEASURED]` | Chrome DevTools Network waterfall & React Profiler |
| Edit form loading (`/apply/form`) | UNKNOWN | `[NOT MEASURED]` | Bundle chunk size + hydration timing |
| Payment history loading | UNKNOWN | `[NOT MEASURED]` | API latency + DB `EXPLAIN ANALYZE` |
| Map initialization (`/student/track-bus`, `/fleet-map`) | UNKNOWN | `[NOT MEASURED]` | Time to first tile render (`guwahati.pmtiles` 2.51 MB range requests) |
| GPS update delay (driver → student) | UNKNOWN | `[NOT MEASURED]` | `scripts/gps/gps-route-runner.ts` + end-to-end timestamp delta |
| API latency (p50 / p95 / p99) | UNKNOWN | `[NOT MEASURED]` | Prometheus `/api/metrics` + `scripts/staging/orchestrator.ts` |
| Database query latency / plans | UNKNOWN | `[NOT MEASURED]` | Supabase SQL `EXPLAIN (ANALYZE, BUFFERS)` + `pg_stat_statements` |
| Redis response latency | UNKNOWN | `[NOT MEASURED]` | `pickup_redis_round_trip_seconds` histogram + `redis-cli --latency` |
| WebSocket connect & message delay | UNKNOWN | `[NOT MEASURED]` | `ws1:9090/metrics` + `scripts/staging/` WS agent |
| Client JS bundle size | UNKNOWN | `[NOT MEASURED]` | `next build` route output / `@next/bundle-analyzer` |
| Image loading performance (LCP/CLS/INP) | UNKNOWN | `[NOT MEASURED]` | Chrome DevTools Performance / Vercel Speed Insights |
| Memory usage & DB connections | UNKNOWN | `[NOT MEASURED]` | `/api/health` heap report + `ws1:9090/metrics` + Supabase dashboard |

*(Note: Historical doc `docs/06-evidence-and-verification/03-frontend-performance-and-responsive-matrix.md` claims metrics such as TTIS ≤ 3.5s and CLS 0.02, but those were not re-measured in Phase 1 and reference older doc state such as Leaflet and 224/292 routes.)*

---

## 2. Verified Static Bottlenecks (Evidence-Based, Prioritized)

Even without runtime profiling, static inspection confirmed concrete, high-confidence bottlenecks:

### Frontend & Assets
1. **Heavy PNG/JPG assets:** `public/bg/theme-bg.png` (**2.22 MB**) rendered on `/student`, `/student/track-bus`, `/driver`; `public/landing/adtu2.jpg` (**702 KB**) + `adtu1.jpg` (328 KB) + `hero.jpg` (280 KB) + `adtusw.jpg` (222 KB); `public/adtu-itms-logo.png` (**739 KB**). Unused `public/bg/bg-2.png` (**3.15 MB**).
2. **25 raw `<img>` tags** bypassing `next/image` optimization/responsive `srcSet`.
3. **Missing long-term cache headers** in `next.config.ts` / `nginx` for `/maps/guwahati.pmtiles` (2.51 MB) and `/bg/*`.
4. **Monolithic `'use client'` page files:** 1,300–2,520 LOC each (`apply/form`, `driver/live-tracking`, `admin/renewal-service`, `admin/applications/[id]`, `admin/applications`, `sys-renewal-config-x9k2p`, `(landing)/page.tsx`, `student/track-bus`, `moderator/driver-assignment`, `admin/moderators`, `admin/students`).
5. **Broken `sonner` toast delivery:** 23 files import `sonner` with no `<Toaster />` mounted (UX feedback defect).

### Backend, Database & Redis
6. **`50` `select('*')` occurrences across `30` non-test files** — hotspots: `identity.repository.pg.ts` (9), `api/students/route.ts` (4), `api/student/dashboard-data/route.ts` (4, pulling full `buses`/`routes` rows incl. geometry JSON).
7. **Unindexed leading-wildcard `ilike` on JSONB** in `GET /api/applications/all?search=...`.
8. **5 DB-calls-in-loop (N+1) sites:** `reassign-students:313`, `simulate-deadlines:126`, `cleanup-expired-students:333`, `reconcile-pickup-cleanup:19` (`trip-notification:49` is intentional batch paging).
9. **7 parallel DB queries + write side-effect on GET** in `GET /api/driver/dashboard-data`, plus sequential fallback queries in `student/dashboard-data` `lookupBus()`.
10. **14 offset pagination sites (0 keyset)** on growing tables (`audit_events`, `payments`, `applications`, `stop_dwell_logs`).
11. **Duplicate unique partial index on `waiting_flags`** (`idx_waiting_flags_one_active_student` & `pickup_one_active_student`) adding unnecessary write overhead.
12. **Duplicate Redis Pub/Sub publish/subscribe** on `role_invalidate` and `itms:roles:invalidate` (executes invalidation handlers twice per event).
13. **Minor sequential waterfall** in `GET /api/admin/dashboard-counts` (`resolveCurrentAcademicPolicyRevision` → `getCurrentBusFee`).
14. **Unbounded `localCache` Map + missing fetch timeout** in `src/app/api/payment/recover/route.ts`.
