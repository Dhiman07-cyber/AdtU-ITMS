# ADTU ITMS — Reliability, Operations & Failure Matrix Completion

**Purpose:** Supplements [RELIABILITY_AND_OBSERVABILITY_AUDIT.md](./RELIABILITY_AND_OBSERVABILITY_AUDIT.md) with verified source checks (`rollback-compose.ts`, `alertmanager.yml`, `health/db/route.ts`) and a complete dependency failure matrix.

---

## 1. Verified Operational Discrepancies

1. **`scripts/rollback-compose.ts` (37L) `[SOURCE VERIFIED]`:** Only runs `docker compose down --timeout 30`, `docker compose up -d`, and `npx tsx scripts/health-check.ts`. **Does NOT revert image tags, digests, or git SHAs.**
2. **`alertmanager/alertmanager.yml` (43L) `[CONFIG VERIFIED]`:** Routes match `severity: critical` and `warning`, while `inhibit_rules` (L39–43) matches `severity: 'P0'` / `'P1'` — **inhibition rules will never fire**. All 3 receivers (`default`, `p0-critical`, `p1-urgent`) post solely to internal `http://nextjs:3000/api/admin/alerts` (no external Slack/PagerDuty/email/SMS sink).
3. **`src/app/api/health/db/route.ts` (L34) `[SOURCE VERIFIED]`:** Queries `realtime_driver_locations`, which has **0** occurrences in `supabase/COMPLETE_SCHEMA.sql`. Live DB existence is `[UNVERIFIED]`.
4. **`server/health-service.ts` `[SOURCE VERIFIED]`:** `/health/ready` returns HTTP `503` (`degraded`) when `REDIS_URL` is unset, even though WS relay can operate single-node for local broadcast fanout.
5. **`.github/workflows/cd.yml:88-99` `[CONFIG VERIFIED]`:** Omits the 6 required `NEXT_PUBLIC_*` build-args enforced by `Dockerfile:62`.
6. **Maintenance mode `[SOURCE VERIFIED]`:** `.maintenance-active` written by `scripts/maintenance-mode.ts` is **never checked in `src/proxy.ts`**.
7. **Backups & Restoration `[UNVERIFIED / MISSING]`:** Only manual `scripts/export-data.ts` exists. No automated scheduled backup cron, retention policy, encryption verification, or tested restore drill exists in the repository. Live Supabase provider-managed backup tier is `[UNKNOWN]`.

---

## 2. Dependency Failure & Recovery Matrix

| Failure Scenario | User Impact | Current Behaviour | Fail-Open / Fail-Closed | Recovery Mechanism | Data Integrity Risk | Monitoring / Tests |
|---|---|---|---|---|---|---|
| **Supabase unavailable** | Auth RBAC, dashboards, trips, payments fail | 10s fetch timeout (`supabase-server.ts`); WS `authenticator`/`heartbeat` fail closed | **Fail-closed** (auth, RBAC, trips, payments) | Automatic retry on next user request; WS reconnects | Low (atomic RPCs prevent partial writes) | `/api/health`, `/health/ready`, `e2e/failure-injection.spec.ts` |
| **Main Redis (`REDIS_URL`) unavailable** | Live GPS updates rejected in prod; role/assignment caches fall back to PG/local LRU | `gps-redis-guard.ts` returns `redis_unavailable` in prod; trip lock/flags fall back to local maps; `role-cache` serves LRU + PG | **Fail-closed** for prod GPS guard; **fail-open/degraded** for locks/caches | 3s socket reconnect; rebuilds on next fix | Low (PG authoritative for `active_trips` & `waiting_flags`) | `/api/health`, `gps-redis-readiness.mjs`, `04-gps-redis.spec.ts` |
| **Ephemeral Pickup Redis (`PICKUP_REDIS_URL`) unavailable** | Pickup coordinates cannot be stored/read | Rejects writes if unavailable or persistent (`CONFIG GET save appendonly`); no PG/log fallback | **Fail-closed** (privacy invariant) | Auto-reconnect; new pickup points written when restored | Zero privacy leak; transient UX disruption | `pickup_redis_failures_total`, `private-pickup-resilience.mjs` |
| **Upstash REST unavailable** | Rate limiting falls back to local LRU; `payment/recover` skips throttle | `rate-limiter.ts`: 1.5s timeout → in-memory LRU. `payment/recover`: **no timeout**, skips throttle | **Fail-open** to local LRU / no throttle | Next request retries Upstash | Low (`payment/recover` has durable ledger checks) | Unmonitored — add timeout & alerting |
| **Firebase Auth / FCM unavailable** | Sign-in & token verify fail; push alerts delayed | Token verify fails closed; FCM notification timer retries every 15s | **Fail-closed** (auth); async retry (FCM) | `processTripNotifications()` 15s loop | Low | `/api/health`, `trip-notification-recovery.sql` |
| **Razorpay unavailable** | Order creation / checkout verification fails | `orders.create` retries 2x on 502/503/504; `verify-payment` & webhook return `502` | **Fail-closed** (`502` triggers retry) | Razorpay webhook retries + `/api/payment/recover` | Low (unique DB constraints + `Pending` pre-persist) | `06-payment-idempotency.spec.ts`, `08-razorpay-and-receipts.spec.ts` |
| **WebSocket relay unavailable** | Live bus markers & instant waiting flags pause | Client retries w/ exp backoff (1s–30s + jitter, max 10, then 60s sleep); server bridge buffers 500 non-GPS + coalesces GPS | Degraded realtime | Auto-reconnect + `reconnect_token` + offline queue drain | Low (PG authoritative) | `ws1:9090/health/live`, `e2e/reconnect-recovery.spec.ts` |
| **Email service (Resend/Nodemailer) unavailable** | Rejection/admin emails delayed or missed | Non-blocking or error response | `[PARTIALLY VERIFIED]` | Manual resend / retry | Zero ledger/trip impact | `admin-email-rejection.test.ts` |
| **Deployment failure (bad image)** | Outage until manually fixed | `rollback-compose.ts` restarts existing compose (does **not** revert image!) | Manual intervention | Redeploy prior known-good tag/SHA | Low if DB migrations backward-compatible | `scripts/health-check.ts` |
