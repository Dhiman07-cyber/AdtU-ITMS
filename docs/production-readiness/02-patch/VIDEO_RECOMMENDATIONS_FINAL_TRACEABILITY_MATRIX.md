# ADTU ITMS — 48 Video Recommendations Final Traceability Matrix

**Total Accounting:** **48 / 48 recommendations accounted for** (Performance: 11, UI: 10, Security: **10** incl. Argon2id, Scalability: 6, Reliability: 7, Operations: 4 = **48**).  
**Note:** The original attached file was not stored inside this repository; item #48 is confirmed as **Argon2id** from the first video's security recommendations and classified explicitly as **`NOT APPLICABLE`** below.

**Companion Doc:** [VIDEO_RECOMMENDATIONS_48_POINT_AUDIT.md](./VIDEO_RECOMMENDATIONS_48_POINT_AUDIT.md) (detailed pros/cons/costs per item).

**Statuses:** `ALREADY IMPLEMENTED AND VERIFIED` | `IMPLEMENTED BUT NEEDS VALIDATION` | `PARTIALLY IMPLEMENTED` | `NOT IMPLEMENTED — APPLICABLE` | `NOT APPLICABLE` | `MEASUREMENT REQUIRED` | `ARCHITECTURAL DECISION REQUIRED`

| # | Recommendation | Status | Key Evidence / Audit Doc | Affected Files / Scope | Acceptance Criteria (Future) |
|---|---|---|---|---|---|
| 1 | Redis caching | `PARTIALLY IMPLEMENTED` | `REDIS_USAGE_AND_CACHE_AUDIT.md` | `student-assignment-cache.ts`, `gps-redis-guard.ts`, `role-cache-redis.ts` | Optimize existing caches; do not cache payments/auth |
| 2 | Debouncing | `PARTIALLY IMPLEMENTED` | `UI_COMPONENT_AND_ASSET_INVENTORY.md` | `useDebouncedStorage.ts`, `useLocalAndServerSearch.ts`, search inputs | Verify all list search inputs debounce |
| 3 | Lazy image loading | `PARTIALLY IMPLEMENTED` | `FRONTEND_UI_DOCUMENTATION_COMPLETION.md` | 22 `next/image` files + 25 raw `<img>` tags | Convert non-print raw `<img>` tags |
| 4 | WebP / AVIF images | `PARTIALLY IMPLEMENTED` | `UI_COMPONENT_AND_ASSET_INVENTORY.md` | `theme-bg.png` (2.22 MB), `adtu*.jpg`, `adtu-itms-logo.png`, unused `bg-2.png` | Optimize heavy assets w/o losing branding |
| 5 | Pagination | `PARTIALLY IMPLEMENTED` | `DATABASE_AND_QUERY_PERFORMANCE_AUDIT.md` | 14 `.range()` sites | Keyset only after live row-count/`EXPLAIN` check |
| 6 | N+1 elimination | `PARTIALLY IMPLEMENTED` | `DATABASE_AND_QUERY_PERFORMANCE_AUDIT.md` | `reassign-students:313`, `simulate-deadlines:126`, `cleanup-expired-students:333`, `reconcile-pickup-cleanup:19` | Batch loops where safe |
| 7 | Brotli compression | `MEASUREMENT REQUIRED` | `RELIABILITY_DOCUMENTATION_COMPLETION.md` | `nginx/nginx.conf` (currently `gzip` L6) | Only if serving via Nginx directly |
| 8 | CDN / static cache headers | `PARTIALLY IMPLEMENTED` | `PERFORMANCE_BASELINE_COMPLETION.md` | `next.config.ts`, `nginx/nginx.conf`, `/maps/guwahati.pmtiles` | Add versioned long-term cache headers |
| 9 | Database indexes | `IMPLEMENTED BUT NEEDS VALIDATION` | `DATABASE_AND_QUERY_PERFORMANCE_AUDIT.md` | `COMPLETE_SCHEMA.sql` (72 indexes; dup on `waiting_flags`) | Verify `EXPLAIN`, drop dup index |
| 10 | Code splitting | `PARTIALLY IMPLEMENTED` | `UI_COMPONENT_AND_ASSET_INVENTORY.md` | `next.config.ts`, monolithic 1.3k–2.5k LOC pages | Split only after bundle analysis |
| 11 | Connection pooling | `IMPLEMENTED BUT NEEDS VALIDATION` | `DATABASE_AND_QUERY_PERFORMANCE_AUDIT.md` | Supabase PostgREST (0 direct `pg` pools) | Verify Supabase pooler tier live |
| 12 | Skeleton loaders | `IMPLEMENTED BUT NEEDS VALIDATION` | `FRONTEND_UI_DOCUMENTATION_COMPLETION.md` | `skeleton.tsx`, 42 `loading.tsx` | Verify live CLS |
| 13 | Optimistic updates | `NOT IMPLEMENTED — APPLICABLE` | `FRONTEND_UI_DOCUMENTATION_COMPLETION.md` | 0 `useOptimistic` usages | Only safe toggles; never payments/locks |
| 14 | Layout stability (CLS) | `IMPLEMENTED BUT NEEDS VALIDATION` | `PERFORMANCE_BASELINE_COMPLETION.md` | Skeletons, anti-FOUC script | Measure live CLS ≤ 0.1 |
| 15 | Responsive layouts | `IMPLEMENTED BUT NEEDS VALIDATION` | `FRONTEND_UI_DOCUMENTATION_COMPLETION.md` | `StudentLayout`, `DriverLayout`, `globals.css` | Run `e2e/responsive-layout.spec.ts` |
| 16 | Empty states | `PARTIALLY IMPLEMENTED` | `FRONTEND_UI_DOCUMENTATION_COMPLETION.md` | Table/card views | Standardize across list views |
| 17 | Page transitions | `ALREADY IMPLEMENTED AND VERIFIED` | `UI_COMPONENT_AND_ASSET_INVENTORY.md` | `src/app/template.tsx`, `motion` (37 files) | Preserve reduced-motion support |
| 18 | Dark mode | `ALREADY IMPLEMENTED AND VERIFIED` | `UI_COMPONENT_AND_ASSET_INVENTORY.md` | `theme-provider.tsx`, `ThemeToggle.tsx` | Preserve anti-FOUC |
| 19 | Toast notifications | `PARTIALLY IMPLEMENTED` | `FRONTEND_UI_DOCUMENTATION_COMPLETION.md` | `ToastProvider` + 23 unmounted `sonner` files | Mount `<Toaster />` or consolidate |
| 20 | Form errors | `IMPLEMENTED BUT NEEDS VALIDATION` | `FRONTEND_UI_DOCUMENTATION_COMPLETION.md` | `react-hook-form`, `zod`, `src/components/forms/*` | Audit older edit forms |
| 21 | Undo | `PARTIALLY IMPLEMENTED` | `FRONTEND_UI_DOCUMENTATION_COMPLETION.md` | `UndoPanel.tsx` (smart-allocation only) | Do not add fake undo to payments/audit |
| 22 | Server-side API secrets | `ALREADY IMPLEMENTED AND VERIFIED` | `SECURITY_DOCUMENTATION_COMPLETION.md` | `env-validator.ts`, `api/metrics/route.ts:105` | Decouple `METRICS_SECRET` fallback |
| 23 | RBAC | `ALREADY IMPLEMENTED AND VERIFIED` | `SECURITY_DOCUMENTATION_COMPLETION.md` | `role-cache.ts`, `moderator-permissions.ts`, `socket-router.ts` | Keep server checks on re-exported routes |
| 24 | SQL injection prevention | `ALREADY IMPLEMENTED AND VERIFIED` | `SECURITY_DOCUMENTATION_COMPLETION.md` | Supabase JS + RPCs (0 raw SQL) | Preserve |
| 25 | Rate limiting | `PARTIALLY IMPLEMENTED` | `COMPLETE_API_SECURITY_ROUTE_MATRIX.md` | **77 API routes without RL** | Protect remaining sensitive/public routes |
| 26 | Secure cookies | **`NOT APPLICABLE`** | `SECURITY_DOCUMENTATION_COMPLETION.md` | App uses **Firebase IndexedDB + Bearer tokens** | Do not introduce unused cookies |
| 27 | 2FA / MFA | `NOT IMPLEMENTED — APPLICABLE` | `SECURITY_DOCUMENTATION_COMPLETION.md` | 0 MFA code in `src/` | Firebase Auth MFA for Admin/Moderator |
| 28 | Row-Level Security (RLS) | `ALREADY IMPLEMENTED AND VERIFIED` | `DATABASE_AND_QUERY_PERFORMANCE_AUDIT.md` | 32/32 tables RLS enabled, 44 policies | Keep API-layer authZ (service-role bypasses RLS) |
| 29 | Webhook signature verification | `ALREADY IMPLEMENTED AND VERIFIED` | `SECURITY_DOCUMENTATION_COMPLETION.md` | Razorpay + Alertmanager HMAC `timingSafeEqual` | Fix `create-order`/`verify-payment` bug |
| 30 | Dependency updates | `MEASUREMENT REQUIRED` | `SECURITY_DOCUMENTATION_COMPLETION.md` | `package.json`, `package-lock.json` | Run `npm audit --omit=dev` |
| 31 | Horizontal scaling | `ARCHITECTURAL DECISION REQUIRED` | `RELIABILITY_DOCUMENTATION_COMPLETION.md` | WS relay is single-node (`bypassed_single_node`) | Defer until load justifies |
| 32 | Background jobs | `ALREADY IMPLEMENTED AND VERIFIED` | `RELIABILITY_AND_OBSERVABILITY_AUDIT.md` | 10 Vercel crons + WS 15s/60s timers | Do not add Kafka/RabbitMQ |
| 33 | Stateless servers | `PARTIALLY IMPLEMENTED` | `REDIS_USAGE_AND_CACHE_AUDIT.md` | In-memory WS state & LRU caches | Defer until multi-node WS needed |
| 34 | Load balancing | `ARCHITECTURAL DECISION REQUIRED` | `RELIABILITY_AND_OBSERVABILITY_AUDIT.md` | Nginx `least_conn` (1 node), Terraform ALB | Defer until load justifies |
| 35 | Circuit breakers | `ARCHITECTURAL DECISION REQUIRED` | `RELIABILITY_AND_OBSERVABILITY_AUDIT.md` | Bounded timeouts exist | Defer unless external flaps observed |
| 36 | Idempotency | `PARTIALLY IMPLEMENTED` | `BUSINESS_FLOW_AND_DATA_INTEGRITY_COMPLETION.md` | Razorpay unique indexes + `payment/recover` gap | Fix `create-order`/`verify-payment` + `payment/recover` |
| 37 | Automated backups | `PARTIALLY IMPLEMENTED` (Repo: not established; Supabase-managed: **unverified**; Restore: **not tested**) | `RELIABILITY_DOCUMENTATION_COMPLETION.md` | `scripts/export-data.ts` (manual only) | Verify live Supabase backup tier, establish scheduled backups if needed, and run tested restore drill |
| 38 | Structured logging | `ALREADY IMPLEMENTED AND VERIFIED` | `RELIABILITY_AND_OBSERVABILITY_AUDIT.md` | `logger.ts`, `server/structured-logger.ts` | Preserve PII redaction |
| 39 | OpenTelemetry | `ARCHITECTURAL DECISION REQUIRED` | `RELIABILITY_AND_OBSERVABILITY_AUDIT.md` | Not installed | Defer until Phase A–B complete |
| 40 | Timeouts | `PARTIALLY IMPLEMENTED` | `REDIS_USAGE_AND_CACHE_AUDIT.md` | `payment/recover/route.ts` lacks timeout | Add `AbortSignal.timeout()` |
| 41 | Integration tests | `PARTIALLY IMPLEMENTED` | `RELIABILITY_AND_OBSERVABILITY_AUDIT.md` | 27 live-integration + 21 E2E (not in CI) | Add smoke subset to CI |
| 42 | Deployment rollbacks | `PARTIALLY IMPLEMENTED` | `RELIABILITY_DOCUMENTATION_COMPLETION.md` | `scripts/rollback-compose.ts` (restart only) | Revert prior image digest/SHA |
| 43 | p95 monitoring | `PARTIALLY IMPLEMENTED` | `RELIABILITY_DOCUMENTATION_COMPLETION.md` | Prometheus/Grafana + Alertmanager `P0`/`P1` bug | Fix inhibit rules + external sink |
| 44 | Error tracking | `NOT IMPLEMENTED — APPLICABLE` | `RELIABILITY_AND_OBSERVABILITY_AUDIT.md` | `instrumentation-client.ts` logs `console.error` only | Add lightweight error sink |
| 45 | Feature flags | `PARTIALLY IMPLEMENTED` | `RELIABILITY_AND_OBSERVABILITY_AUDIT.md` | `system_settings` + env flags | No paid SaaS needed |
| 46 | Health checks | `PARTIALLY IMPLEMENTED` | `RELIABILITY_DOCUMENTATION_COMPLETION.md` | `/api/health/db` missing table + WS 503 if Redis unset | Fix both checks |
| 47 | Staging environment | `IMPLEMENTED BUT NEEDS VALIDATION` | `RELIABILITY_DOCUMENTATION_COMPLETION.md` | `scripts/staging/` + `cd.yml` missing build-args | Fix `cd.yml` & verify parity |
| 48 | **Argon2id password hashing** (Security #10) | **`NOT APPLICABLE`** | `SECURITY_DOCUMENTATION_COMPLETION.md` | Firebase Auth manages password authentication | Do NOT introduce Argon2id or custom password storage |
