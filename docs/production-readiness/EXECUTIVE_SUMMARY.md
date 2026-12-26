# ADTU ITMS — Phase 1 Executive Summary

**Audit Date:** 2026-12-26  
**Scope:** Strictly read-only discovery & evidence-based audit across the entire live repository (`c:\Users\ADMIN\Desktop\Projects\ITMS`). **Zero application code, database schema, Redis config, dependencies, or UI files were modified.**

---

## 1. Repository Reality Snapshot (Verified Live Counts)

| Dimension | Live Count / Fact |
|---|---|
| **App Router Pages (`page.tsx`)** | **106** (39 admin, 31 moderator [17 re-exports], 9 student, 9 driver, 9 auth/util, 8 public/marketing, + root) |
| **API Routes (`route.ts`)** | **193** (**299 total app routes** — older docs say 292) |
| **UI Components (`src/components/`)** | **153** files (`22` `next/image` imports, `25` raw `<img>` tags, `0` `useOptimistic`) |
| **Database (`supabase/COMPLETE_SCHEMA.sql`)** | **32 tables** (100% RLS enabled, 10 default-deny), **44 policies**, **105 RPCs**, **28 triggers**, **72 indexes**, **4 views**, **6 explicit FKs** |
| **Database Client** | `@supabase/supabase-js` service-role singleton (10s timeout, **bypasses RLS**); **0 direct `pg` pools** in `src/` |
| **Redis Integrations** | **0 npm Redis libraries**; **5 custom raw TCP/TLS RESP2 clients** + Upstash REST `fetch()`; 11 key patterns + 3 Pub/Sub channels |
| **WebSocket Relay (`server/`)** | **23 runtime `.ts` files**; single-node broadcast fanout (`bypassed_single_node`), Path B JWT auth, shift isolation (`4403`), 15s PG entitlement revalidation |
| **Maps** | `maplibre-gl@^5.24.0` + `pmtiles@^4.4.1` (`guwahati.pmtiles` ~2.51 MB) — **not** Leaflet |
| **Tests** | **102 Vitest files** (`src/`: 95, `server/`: 7), **21 Playwright E2E specs**, **27 `tests/live-integration/` files** |

---

## 2. Top 10 Findings Requiring Immediate Attention

1. **CRITICAL — Broken Razorpay Verification Contract:** `create-order` writes **only `snake_case`** order notes (`user_id`, `order_type`, …), while `verify-payment` (and `payment.service.ts` self-healing) reads **only `camelCase`** (`userId`, `type`/`purpose`), causing HTTP **403** failures on newly created orders.
2. **HIGH — Public Exposure of `firestore.rules`:** `/rules-content` reads `firestore.rules` from disk and serves it publicly.
3. **HIGH — Missing Token Revocation Checks:** All `adminAuth.verifyIdToken()` calls omit `checkRevoked: true`.
4. **HIGH (UX) — Silent `sonner` Toasts:** `sonner` is imported in 23 critical files (payments, verification, renewals, allocation) with **no `<Toaster />` mounted anywhere under `src/`**.
5. **HIGH (Reliability) — No Automated Backups / Restore Drills:** Only manual `scripts/export-data.ts` exists. `scripts/rollback-compose.ts` restarts containers without reverting image digests/SHAs.
6. **MEDIUM (Security) — 77/193 API Routes Lack Rate Limiting** + `/api/metrics` falls back to `AM_WEBHOOK_SECRET` + zero privileged-account MFA.
7. **MEDIUM (Ops) — Broken Alerting & CD Gaps:** Alertmanager `inhibit_rules` checks `P0`/`P1` instead of `critical`/`warning` (internal webhook only); `.github/workflows/cd.yml` omits 6 required `NEXT_PUBLIC_*` Docker build-args; `.maintenance-active` is never enforced in `src/proxy.ts`.
8. **MEDIUM (Redis/WS) — Operational Bugs:** `role_invalidate` & `itms:roles:invalidate` double-publish/double-subscribe; `payment/recover` Upstash fetch has no timeout & unbounded fallback Map; `memFlagsHydrated` lacks in-memory TTL; `server/metrics-service.ts` breaks on TLS Redis (`rediss://`); `/api/health/db` references `realtime_driver_locations` (absent from `COMPLETE_SCHEMA.sql`).
9. **MEDIUM (DB Perf) — Query Hotspots:** 50 `select('*')` across 30 files, 5 DB-calls-in-loop sites, unindexed leading-wildcard JSONB `ilike` in `/api/applications/all?search=`, duplicate unique partial index on `waiting_flags`, 14 offset pagination sites (0 keyset).
10. **MEDIUM (Assets/Frontend) — Oversized Media & Monolithic Pages:** Unused `bg-2.png` (3.15 MB), heavy `theme-bg.png` (2.22 MB) & `adtu2.jpg` (702 KB), no long-term cache headers on `guwahati.pmtiles` (2.51 MB), 25 raw `<img>` tags, and several 1,500–2,520 LOC `'use client'` pages.

---

## 3. Documentation Deliverables Index

All 12 deliverables have been generated under `docs/production-readiness/`:

1. [SYSTEM_ARCHITECTURE.md](./SYSTEM_ARCHITECTURE.md)
2. [ROUTE_AND_PAGE_INVENTORY.md](./ROUTE_AND_PAGE_INVENTORY.md)
3. [UI_COMPONENT_AND_ASSET_INVENTORY.md](./UI_COMPONENT_AND_ASSET_INVENTORY.md)
4. [DATA_FLOW_AND_API_INVENTORY.md](./DATA_FLOW_AND_API_INVENTORY.md)
5. [REDIS_USAGE_AND_CACHE_AUDIT.md](./REDIS_USAGE_AND_CACHE_AUDIT.md)
6. [DATABASE_AND_QUERY_PERFORMANCE_AUDIT.md](./DATABASE_AND_QUERY_PERFORMANCE_AUDIT.md)
7. [SECURITY_AND_ACCESS_CONTROL_AUDIT.md](./SECURITY_AND_ACCESS_CONTROL_AUDIT.md)
8. [RELIABILITY_AND_OBSERVABILITY_AUDIT.md](./RELIABILITY_AND_OBSERVABILITY_AUDIT.md)
9. [VIDEO_RECOMMENDATIONS_48_POINT_AUDIT.md](./VIDEO_RECOMMENDATIONS_48_POINT_AUDIT.md)
10. [PERFORMANCE_BASELINE_AND_BOTTLENECKS.md](./PERFORMANCE_BASELINE_AND_BOTTLENECKS.md)
11. [IMPLEMENTATION_ROADMAP.md](./IMPLEMENTATION_ROADMAP.md)
12. [EXECUTIVE_SUMMARY.md](./EXECUTIVE_SUMMARY.md) *(this document)*

---

## 4. Key Uncertainties (`UNKNOWN` — Not Fabricated)

- The attached **"48 recommendations" source document** was not found in the workspace (47 recommendations explicitly named in your prompt were evaluated; #48 is flagged for confirmation).
- Live **Supabase** row counts, `EXPLAIN ANALYZE` query plans, connection pooler limits, backup tier, and existence of `realtime_driver_locations`.
- Live **Redis** config (`save`, `appendonly`, eviction policy, memory) and runtime latencies.
- Live **runtime performance baselines** (LCP, CLS, INP, TTFB, p95 API latency, WS delay, JS bundle sizes) and `npm audit` output.

**Recommended Next Step:** Review this documentation and approve starting **Phase A (Security & Correctness)** — beginning with the critical Razorpay `create-order`/`verify-payment` bug, `/rules-content` exposure, and mounting `<Toaster />` (or consolidating toasts).
