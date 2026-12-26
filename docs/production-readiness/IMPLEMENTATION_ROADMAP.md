# ADTU ITMS — Prioritized Implementation Roadmap

**Audit Phase:** Phase 1 Complete — **Awaiting Review Before Any Code Changes**  
**Principle:** Smallest safe changes first. Fix correctness & security bugs before optimizing performance. Do **not** add new infrastructure unless measured need proves it.

---

## PHASE A — Security & Correctness (Immediate / P0–P1)

| Priority | Task | Affected Files / Modules | Est. Complexity | Expected Impact | Risk | Verification Plan |
|---|---|---|---|---|---|---|
| **P0** | **Fix Razorpay `create-order` → `verify-payment` & self-healing note key mismatch (`snake_case` vs `camelCase`)** | `api/payment/razorpay/create-order`, `verify-payment`, `src/lib/payment/payment.service.ts` | Low | Restores broken client-side payment verification & webhook self-healing | High (payments) — keep backward compat for in-flight old orders | Unit test + `test:live:razorpay-receipts` |
| **P0** | **Remove public exposure of `firestore.rules`** | `src/app/(marketing)/rules-content/page.tsx`, `src/proxy.ts` | Low | Closes HIGH info-exposure vulnerability | None | Confirm 404/403 on `/rules-content` |
| **P1** | **Add `checkRevoked: true` to `verifyIdToken()` (starting with privileged/mutation paths)** | `api-auth.ts`, `api-security.ts`, direct routes | Low–Med | Revoked Firebase tokens immediately rejected | Small latency bump per Firebase check | Unit test with revoked token mock |
| **P1** | **Add rate limiting to remaining 77 unprotected API routes (prioritize webhooks, alerts, public reads, `verifyApiAuth`)** | `src/app/api/**` | Medium | Prevents brute-force/DoS abuse | Overly tight limits breaking UI — tune conservatively | Automated route audit + burst test |
| **P1** | **Decouple `METRICS_SECRET` from `AM_WEBHOOK_SECRET`** | `src/app/api/metrics/route.ts` | Low | Removes secret coupling | Ensure env var set in prod/compose | Test 401 when `METRICS_SECRET` unset |
| **P1** | **Fix `payment/recover` Upstash timeout, fail-closed/safe behavior & bounded TTL `localCache`** | `src/app/api/payment/recover/route.ts` | Low | Fixes memory leak & hung requests | Low | Unit test timeout + pruning |
| **P1** | **Tighten production CSP (`ws:`/`wss:` allowlist) & reconcile `X-Frame-Options` (`DENY` vs `SAMEORIGIN`)** | `next.config.ts`, `nginx/nginx.conf` | Low | Reduces XSS/clickjacking surface | Test MapLibre worker, Razorpay, Firebase popups | Browser smoke test on prod build |
| **P1** | **Plan privileged-account MFA (Admin/Moderator via Firebase Auth MFA)** | Auth UI + server token check | Medium | Strong protection for privileged roles | Rollout UX friction | Staging drill with MFA account |
| **P2** | **Verify `/e2e-signin` prod guard, rename obscure `/admin/sys-renewal-config-x9k2p`, run `npm audit`** | `e2e-signin`, `admin/`, `package.json` | Low | Hygiene & supply-chain visibility | Low | `npm audit` report + build check |

---

## PHASE B — Reliability & Resilience (P1)

| Priority | Task | Affected Files / Modules | Est. Complexity | Expected Impact | Risk | Verification Plan |
|---|---|---|---|---|---|---|
| **P1** | **Implement automated scheduled Supabase backups + verified restore drill** | Ops scripts / Supabase config / runbook | Medium | Guarantees disaster recovery (currently missing!) | None | Restore snapshot to test DB & verify counts |
| **P1** | **Fix `.github/workflows/cd.yml` missing `NEXT_PUBLIC_*` build-args** | `.github/workflows/cd.yml` | Low | Unblocks reproducible Docker image builds | Low | Trigger dry-run / tag build |
| **P1** | **Fix `scripts/rollback-compose.ts` to roll back to previous image digest/SHA** | `scripts/rollback-compose.ts` | Low–Med | Real deployment rollback instead of restart | Low | Simulate bad tag rollback in staging |
| **P1** | **Fix Alertmanager `inhibit_rules` (`P0`/`P1` → `critical`/`warning`) & add external notification sink** | `alertmanager/alertmanager.yml` | Low | Ensures real alerts fire & reach humans | Low | Send synthetic alert with `amtool` / webhook |
| **P1** | **Fix `/api/health/db` table mismatch (`realtime_driver_locations`) & WS `/health/ready` Redis-unset semantics** | `api/health/db/route.ts`, `server/health-service.ts` | Low | Accurate readiness probes | Low | Curl `/api/health/db` & `:9090/health/ready` |
| **P2** | **Enforce `.maintenance-active` in `src/proxy.ts` (or remove dead flag)** | `src/proxy.ts`, `maintenance-mode.ts` | Low | Working emergency maintenance switch | Low | Toggle on/off test |
| **P2** | **Deduplicate Redis `role_invalidate` / `itms:roles:invalidate` double-publish/subscribe & add TTL to `memFlagsHydrated`** | `role-cache-redis.ts`, `server/redis-broadcast.ts`, `gps-redis-guard.ts` | Low | Eliminates double invalidation & stale flag markers | Low | Vitest + live-integration `04`/`05` |
| **P2** | **Fix `server/metrics-service.ts` raw Redis socket for TLS (`rediss://`) & ACL username** | `server/metrics-service.ts` | Low | Prevents broken metrics scrapes on TLS Redis | Low | Test against TLS Redis |
| **P2** | **Add lightweight error tracking & wire key live-integration/E2E smoke tests into CI** | `instrumentation*.ts`, `.github/workflows/` | Medium | Faster bug detection & regression safety | Low | Confirm error capture + CI green |

---

## PHASE C — Backend & Database Performance (P2 — Measure First!)

| Priority | Task | Affected Files / Modules | Est. Complexity | Expected Impact | Risk |
|---|---|---|---|---|---|
| **P2** | **Capture live `EXPLAIN ANALYZE` & Prometheus p95 baseline before optimizing** | Live Supabase / staging | Low | Grounded empirical baseline | None |
| **P2** | **Replace top `select('*')` hotspots (50 total; start w/ `identity.repository.pg.ts`, `api/students`, `student/dashboard-data`)** | Repositories & APIs | Medium | Lower DB/network payload transfer | Test all callers for missing fields |
| **P2** | **Batch N+1 loops (`reassign-students:313`, `cleanup-expired-students:333`, `reconcile-pickup-cleanup:19`)** | 3–4 files | Medium | Fewer DB round trips | Preserve atomicity/RPC invariants |
| **P2** | **Fix `GET /api/applications/all?search=` unindexed JSONB `ilike` (projected columns + trigram/generated column after `EXPLAIN`)** | `api/applications/all`, schema | Medium | Faster admin search | Confirm live query plan first |
| **P2** | **Drop duplicate unique partial index on `waiting_flags`** | `supabase/` migration | Low | Faster `waiting_flags` writes | Verify both predicates identical |
| **P2** | **Remove sequential waterfall in `admin/dashboard-counts` & revisit write side-effect on `GET /api/driver/dashboard-data`** | 2 route handlers | Low | Cleaner, faster dashboard reads | Preserve expiry cleanup semantics |
| **P3** | **Migrate large growing tables (`audit_events`, `payments`, `applications`) to keyset pagination if measured slow** | Repos + UI | Medium | Stable tail pagination latency | API contract change |

---

## PHASE D — Frontend Performance & UX (P2–P3)

| Priority | Task | Affected Files / Modules | Est. Complexity | Expected Impact | Risk |
|---|---|---|---|---|---|
| **P1 (UX Bug)** | **Fix broken `sonner` toasts (mount `<Toaster />` in `layout.tsx` or migrate 23 imports to `ToastProvider`)** | `src/app/layout.tsx` or 23 files | Low | Restores missing toast feedback across payments/verification/allocation! | None |
| **P2** | **Optimize `public/` images (`theme-bg.png` 2.22 MB → WebP, `adtu*.jpg`, `adtu-itms-logo.png`); remove unused `bg-2.png` (3.15 MB)** | `public/` + referencing components | Low | Major bandwidth & LCP win | Visual check |
| **P2** | **Add long-term `Cache-Control` headers for `/maps/guwahati.pmtiles` & static assets** | `next.config.ts`, `nginx/nginx.conf` | Low | Repeat map loads near-instant | Use versioned filename on updates |
| **P2** | **Convert key raw `<img>` tags (25 total) to `next/image`** | Landing, login, profile, modals | Low–Med | Responsive `srcSet`, lazy load, AVIF/WebP | Test printable/canvas QR images |
| **P3** | **Split monolithic 1,500–2,520 LOC client pages & remove dead `.leaflet-*` CSS / unused `tailwind.config.ts`** | `apply/form`, `live-tracking`, `renewal-service`, `applications`, `globals.css` | Medium | Smaller JS chunks & maintainability | Regression E2E check |
| **P3** | **Standardize empty states, confirm `useDebouncedStorage` on all search inputs, clean dead `/apply/verify` stub** | Various pages | Low–Med | Polish & consistent UX | Low |

---

## PHASE E — Advanced Observability & Scaling (Only If Measured Need Exists)

- **OpenTelemetry tracing** — defer until Phase A–B complete and cross-service latency debugging demands it.
- **Multi-node WS Redis Pub/Sub fanout & horizontal scaling** — defer until single-node WS relay approaches CPU/memory/connection limits.
- **Brotli in Nginx** — optional small win if serving directly via Nginx rather than Vercel.
- **Circuit breakers / Feature flag SaaS** — defer; existing timeouts + `system_settings` cover current campus scale.
- **Consolidating 5 custom Redis clients** — consider only when touching Redis heavily, to reduce TLS/ACL/protocol maintenance bugs.
