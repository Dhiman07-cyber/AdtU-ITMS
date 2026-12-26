# ADTU ITMS — Implementation Dependency and Sequence Map

**Purpose:** Bridges the completed Phase 1 documentation package to the upcoming implementation prompt by ordering workstreams based on verified dependencies, shared blast radius, and risk profile.

---

## 1. Workstream Dependency Graph

```mermaid
flowchart TD
  WS1["WS1: Security & Payment Correctness (P0–P1)\nRazorpay mismatch, /rules-content, checkRevoked, RL, METRICS_SECRET, CSP"]
  WS2["WS2: Reliability & Deployment Ops (P1)\nBackups+restore, cd.yml build-args, rollback SHA, Alertmanager, health/db, maintenance"]
  WS3["WS3: Redis & Real-Time Bugfixes (P1–P2)\npayment/recover timeout+prune, role_invalidate dedup, memFlagsHydrated TTL, metrics TLS"]
  WS4["WS4: Frontend UX Bugfixes & Assets (P1–P2)\nsonner <Toaster/>, image/WebP opt, PMTiles cache headers, raw <img>"]
  WS5["WS5: DB & API Performance (P2 — Measure First!)\nLive EXPLAIN, select('*') hotspots, N+1 batching, JSONB ilike, dup index"]
  WS6["WS6: Conditional Scaling & Tracing (Deferred / Optional)\nOTel, multi-node WS fanout, Nginx Brotli, keyset pagination"]

  WS1 --> WS2
  WS1 --> WS3
  WS2 --> WS5
  WS3 --> WS5
  WS4 -.->|"Independent low-risk"| WS5
  WS5 --> WS6
```

---

## 2. Workstream Details & Coupling Rules

| Workstream | Objective | Complete Affected Files (Summary) | Must Ship Together? | Preconditions | Verification |
|---|---|---|---|---|---|
| **WS1: Security & Payment Correctness** | Restore broken checkout verification; close high/medium security gaps | `create-order/route.ts`, `verify-payment/route.ts`, `payment.service.ts`, `rules-content/page.tsx`, `api-auth.ts`, `api-security.ts`, 77 non-RL API routes, `api/metrics/route.ts`, `next.config.ts`, `nginx/nginx.conf` | **Yes** for Razorpay trio (`create-order` + `verify-payment` + `payment.service.ts`). Others independent. | None (first workstream) | Unit tests + `test:live:razorpay-receipts` + `npm audit` |
| **WS2: Reliability & Release Ops** | Real DR, working alerts, reproducible builds & rollbacks | `scripts/rollback-compose.ts`, `.github/workflows/cd.yml`, `alertmanager/alertmanager.yml`, `api/health/db/route.ts`, `server/health-service.ts`, `src/proxy.ts`, backup scripts | Independent fixes; verify `cd.yml` before `rollback-compose.ts` | Confirm live hosting topology (Vercel vs VPS vs AWS) | Restore drill + `amtool` synthetic alert + staging build |
| **WS3: Redis & Real-Time Fixes** | Eliminate double-invalidation, TTL drift, missing timeout/leak, TLS scrape break | `api/payment/recover/route.ts`, `role-cache-redis.ts`, `server/redis-broadcast.ts`, `gps-redis-guard.ts`, `server/metrics-service.ts` | **Yes** for `role-cache-redis.ts` + `server/redis-broadcast.ts` channel dedup | None | Vitest + `04-gps-redis.spec.ts` + `relay-redis-subscriptions.mjs` |
| **WS4: Frontend UX & Assets** | Restore silent `sonner` toasts; cut image bytes; cache PMTiles | `src/app/layout.tsx` (or 23 `sonner` files), `public/bg/theme-bg.png`, `public/landing/*.jpg`, `next.config.ts`, 25 raw `<img>` locations | **Yes** for toast consolidation; image opt independent | Run full-repo ref grep before deleting any `public/` file | Visual check + Playwright smoke + Lighthouse |
| **WS5: DB & API Performance** | Cut payload transfer & query round trips | 30 `select('*')` files, 4 N+1 loop files, `api/applications/all/route.ts`, `admin/dashboard-counts/route.ts`, duplicate `waiting_flags` index | Batch per domain repo (`identity`, `students`, `applications`) | **Live `EXPLAIN ANALYZE` & row counts first!** | Before/after p95 & query plan comparison |
| **WS6: Conditional Scaling & Tracing** | Only execute if live metrics prove bottleneck | `server/`, `nginx/nginx.conf`, OTel SDK, keyset pagination | N/A (deferred) | Measured baseline from WS2/WS5 | Load test via `scripts/staging/orchestrator.ts` |

### Risk Separation Rule
- **Do NOT combine** WS1 payment fixes, WS3 GPS/Redis changes, and WS5 DB/index migrations in one giant PR. Keep each workstream isolated with its own test gate and rollback path.
- **Shared utilities requiring broader regression testing:** `src/proxy.ts`, `next.config.ts`, `src/lib/security/api-security.ts`, `src/lib/security/api-auth.ts`, `src/lib/supabase-server.ts`, `src/domains/gps/services/gps-redis-guard.ts`.
