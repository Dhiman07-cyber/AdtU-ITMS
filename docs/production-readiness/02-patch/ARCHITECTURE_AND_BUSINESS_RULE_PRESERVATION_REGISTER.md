# ADTU ITMS — Architecture and Business Rule Preservation Register

**Purpose:** Non-negotiable technical architecture choices and domain invariants that **every future implementation prompt and PR MUST preserve**.

---

## 1. Preserved Technology Stack (No Unjustified Churn)

- **Web Framework:** Next.js `16.5.1` App Router + React `19.2.8` + TypeScript `6.0.3` + Tailwind CSS `4.3.3`
- **Database:** PostgreSQL via `@supabase/supabase-js` PostgREST & RPCs (`supabase/COMPLETE_SCHEMA.sql`)
- **Authentication:** Firebase Authentication (`firebase` / `firebase-admin`) with IndexedDB + `Authorization: Bearer` tokens
- **Push Notifications:** Firebase Cloud Messaging (FCM)
- **Redis:** Existing `REDIS_URL`, dedicated ephemeral `PICKUP_REDIS_URL`, and optional Upstash REST (`rate-limiter.ts`)
- **Real-Time:** Standalone Node.js `22.x` WebSocket relay (`server/`, `ws@^8.21.1`)
- **Payments:** Razorpay + immutable `public.payments` ledger + RSA-2048 signed PDF/QR receipts
- **Maps:** MapLibre GL `5.24.0` + self-hosted PMTiles `4.4.1` (`public/maps/guwahati.pmtiles`)
- **Infrastructure & Observability:** Docker, Nginx, Prometheus, Alertmanager, Grafana

---

## 2. Hard Invariants (NEVER Break During Optimization/Security Work)

1. **Firebase remains the sole authentication authority.**
2. **NO custom password storage or Argon2id.**
3. **NO unnecessary cookie-based authentication** (keep Bearer-token architecture).
4. **NO second database, new message queue (Kafka/RabbitMQ), microservice split, paid SaaS, or Kubernetes** without measured evidence.
5. **Active bus/driver trips must never be corrupted or silently reassigned** (`active_trips` unique constraints on `bus_id`, `driver_id`, `trip_id`).
6. **Preserve atomic conflict handling & PostgreSQL RPC transaction guarantees** (`acquire_registered_trip_lock`, `end_trip_atomically`, `reassign_students_atomically`, `execute_reassignment_rollback`, `soft_block_student_with_seat_release`, `approve_renewal_with_seat`).
7. **Preserve academic policy revisions, applications, committed decisions, payment snapshots, and historical records** (`academic_policy_revision_mutation_guard`, `bus_fee_revision_immutable`, `application_policy_binding_guard`).
8. **Preserve pickup eligibility, corridor projection, and ephemeral privacy invariant** (`PICKUP_REDIS_URL` `CONFIG GET save appendonly` check — **never** log or persist pickup coordinates to PostgreSQL).
9. **Preserve ALL explicit dynamic pickup request rules:**
   - **Continuous corridor projection and direction-aware eligibility** (never replace with simplistic radius-only checks).
   - **Existing `PT429` 30-second cooldown** (`supabase/COMPLETE_SCHEMA.sql:5785-5786`, mapped to HTTP `429` `FLAG_COOLDOWN_ACTIVE` in `src/app/api/student/waiting-flag/route.ts:175-180`).
   - **One-active-request rule** per student (`waiting_flags` unique partial constraint).
   - **Idempotent retry behavior** on pickup submission and active-trip re-entry (`COMPLETE_SCHEMA.sql:909,3276,4606`).
   - **No named-stop-only eligibility** (students remain eligible along the projected corridor, not strictly at named stops).
   - **No per-trip quota** restricting valid student pickup requests.
   - **No `PT430`** error code (0 occurrences in live codebase — do not introduce synthetic quota errors).
10. **Preserve trip generation fencing (`bus_trip_generations`), recovery, and stale-event protections** (WS `readCurrentTripLocation` age ≤ 30s).
11. **Do NOT alter route geometry, projection, or polyline behavior** during unrelated work.
12. **Never invent financial amounts, dates, durations, currencies, or payment purposes.**
13. **Preserve payment idempotency, HMAC-SHA256 `timingSafeEqual`, integer-paise/`INR` binding, and `protect_completed_payments_trigger` / `payments_no_delete` RLS.**
14. **Do NOT delete historical data** to simplify schema or queries.
15. **Preserve MapLibre/PMTiles functionality, map visuals, bus SVG icons, and ADTU branding.**
16. **Preserve WS shift isolation (`4403 SHIFT_MISMATCH`), 16 KB backpressure cap, and 15s bounded PG entitlement revalidation (`4401`).**
17. **Preserve `src/app/e2e-signin/page.tsx` `notFound()` production guard.**
