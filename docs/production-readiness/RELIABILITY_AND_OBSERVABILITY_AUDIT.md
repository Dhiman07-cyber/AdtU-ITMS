# ADTU ITMS — Reliability and Observability Audit

**Audit Phase:** Phase 1 (100% Read-Only Discovery)  
**Evidence Status:** `[VERIFIED]` from live repository configs and source files.

---

## 1. Capability Status Matrix

| Capability | Status | Verified Implementation / Gap |
|---|---|---|
| **Automated Backups** | **Missing** | Only manual `scripts/export-data.ts` exists (exports Supabase tables to SQL inserts). **No scheduled automated backup script, cron, or retention policy found** in `scripts/`, `vercel.json`, or `docker-compose.prod.yml`. Live Supabase dashboard backup tier is `[UNVERIFIED / UNKNOWN]`. |
| **Backup Restoration Evidence** | **Missing** | No restore verification script, runbook test artifact, or drill evidence found in repo. |
| **Structured Logging** | **Implemented (Custom)** | `src/lib/observability/logger.ts` + `server/structured-logger.ts` (scope `'websocket'`). No Pino/Winston. |
| **Request / Correlation IDs** | **Partially Implemented** | `withSecurity` generates `crypto.randomUUID()` `requestId` & returns `X-Request-Id`; Nginx forwards `X-Request-ID`. Routes using `verifyApiAuth` or direct `verifyIdToken` do not automatically wrap with `X-Request-Id`. |
| **Error Tracking** | **Missing (External)** | `src/instrumentation-client.ts` only logs `unhandledrejection`/`error` to `console.error`. `src/instrumentation.ts` exports `onRequestError`. **No Sentry / Datadog / external error tracker installed.** |
| **API Timeouts** | **Partially Implemented** | Supabase server client: `10s`. Upstash `rate-limiter.ts`: `1.5s`. `gps-redis-guard.ts`: `3s` connect / `2s` cmd. `pickup-runtime.ts`: `3s`. `trip-maintenance.ts`: `45s`. **Gap:** `payment/recover/route.ts` Upstash `fetch()` has **no timeout**. |
| **Controlled Retries** | **Partially Implemented** | Razorpay `orders.create` retries up to 2x on `502/503/504`. WS client uses exponential backoff (1s–30s + jitter, max 10 then 60s deep-sleep). `WebSocketTransport` reconnects every 3s. No unified retry utility across outbound calls. |
| **Health Checks (Liveness)** | **Fully Implemented** | Next.js `GET /api/health?liveness=1` (fast 200) and WS `GET /health/live`. |
| **Health Checks (Readiness)** | **Implemented w/ Caveats** | Next.js `GET /api/health` checks Supabase, Firebase, env, Redis, heap (`503` on error). **Caveats:** (1) `GET /api/health/db` queries `realtime_driver_locations` (missing from `COMPLETE_SCHEMA.sql`); (2) WS `/health/ready` returns `503` (`degraded`) when `REDIS_URL` is unset. |
| **Prometheus Metrics & Dashboards** | **Implemented (Not Live-Verified)** | Prometheus v2.54 scrapes `nextjs:3000/api/metrics` and `ws1:9090/metrics` every `10s`; 6 Grafana dashboards (`01-master`–`06-security-reliability`). |
| **Alerting (Alertmanager)** | **Partially Implemented (Defects)** | `alertmanager/alertmanager.yml` `inhibit_rules` checks `severity: 'P0'`/`'P1'`, but `prometheus/alerts/alerts.yml` emits `'critical'`/`'warning'` — **inhibit rules will never fire**. All 3 receivers post only to internal `http://nextjs:3000/api/admin/alerts` (no external Slack/PagerDuty/email/SMS sink). |
| **p95 Latency Monitoring** | **Partially Implemented** | Grafana dashboards & Prometheus configs exist, but live p95 measurements & alerting coverage are `[UNVERIFIED]`. |
| **OpenTelemetry / Distributed Tracing** | **Missing** | Zero OTel packages in `package.json`. Only custom helpers under `src/lib/observability/`. |
| **Staging Configuration** | **Implemented (Local/Scripts)** | `scripts/staging/` contains persona sync, load orchestrator, GPS simulator, WS agent, browser agents, `master-simulation.ts`. Live staging environment status is `[UNVERIFIED / UNKNOWN]`. |
| **Maintenance Mode** | **Implemented but NOT Enforced** | `scripts/maintenance-mode.ts` and `src/lib/observability/sre/maintenance-mode.ts` manage `.maintenance-active`, **but `src/proxy.ts` never checks it**. |
| **Integration Tests** | **Implemented (Manual)** | 27 files in `tests/live-integration/` (8 numbered core specs + 19 extra harnesses). **Not executed in CI.** |
| **Browser E2E Tests** | **Implemented (Manual)** | 21 Playwright specs in `e2e/`. **Not executed in CI.** |
| **Unit Tests & CI** | **Fully Implemented** | 102 Vitest files (`src/`: 95, `server/`: 7). `.github/workflows/ci.yml` runs `tsc --noEmit` (app + server), `npm run lint`, and `npm run test:run`. |
| **Deployment Rollback** | **Partially Implemented (Defect)** | `scripts/rollback-compose.ts` runs `docker compose down --timeout 30`, `up -d`, and `health-check.ts`. **Does NOT revert image tags to a prior digest/SHA** — only restarts existing compose config. |
| **CD Pipeline (`cd.yml`)** | **Implemented w/ Bug** | `.github/workflows/cd.yml:88-99` does **not** pass the 6 required `NEXT_PUBLIC_*` `build-args` enforced by `Dockerfile:62`. |
| **Database Migration Rollback** | **Partially Implemented** | `src/infrastructure/migration/rollback-manager.ts` exists for custom migrations; no verified automated rollback pipeline for Supabase SQL migrations. |

---

## 2. Cron & Background Jobs (`vercel.json` + `server/`)

10 scheduled Vercel cron endpoints (all verified using `verifyCronAuth`):
1. `expiry-check`
2. `cleanup-notifications`
3. `cleanup-expired-students` *(calls `soft_block_student_with_seat_release` in loop)*
4. `cleanup-stale-locks` *(also triggered every 60s by `server/trip-maintenance.ts` when `TRIP_MAINTENANCE_ORIGIN` is set)*
5. `cleanup-trip-history`
6. `integrity-sweep`
7. `session-activation`
8. `payment-reconciliation`
9. `config-activation` (every 5m)
10. `retention-cleanup`

Plus WS server background timer (`server/index.ts`): calls `processTripNotifications()` every `15s`, graceful `SIGTERM`/`SIGINT` drain with `30s` timeout.

---

## 3. Infrastructure & Deployment Topology Summary

- **`Dockerfile` (Next.js):** 3-stage `node:22-alpine`, `output: 'standalone'`, includes `chromium` + `font-noto` (Puppeteer), non-root `nextjs` user, healthcheck `/api/health?liveness=1`.
- **`server/Dockerfile` (WS):** 2-stage `node:22-alpine`, prunes frontend deps, non-root `itms` user, healthcheck `:9090/health/live`.
- **`docker-compose.prod.yml`:** Single-node `ws1`, `redis:7.2-alpine`, `nextjs`, `nginx:1.27-alpine`, `prometheus:v2.54.0`, `alertmanager:v0.27.0`, `grafana:11.1.0` (`GF_ADMIN_PASSWORD` required, anonymous disabled). Internal ports bound to `127.0.0.1`.
- **`nginx/nginx.conf`:** TLS 1.2/1.3, `gzip on` (L6, **no Brotli**), internal-only ACLs for `/health`, `/metrics`, `/api/admin/alerts`, `/api/metrics`; `/ws` upgrade with `86400s` timeout; `least_conn` upstream (single node active).
- **`terraform/`:** Modular AWS IaC (S3+DynamoDB backend in `ap-south-1`: `vpc`, `security`, `ecr`, optional `alb`, `ec2`, `ssm`, `cloudwatch`). Live AWS deployment state is `[UNVERIFIED / UNKNOWN]`.
