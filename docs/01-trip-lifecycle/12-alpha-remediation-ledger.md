# Trip alpha remediation ledger

**Alpha remains on hold.** This change set covers part of phase 1 and several independent schema and build fixes. Baseline `main` at `c75519edb756655c8f687362c4427057f3984063` included the in-progress pickup changes described in the [source audit](./11-alpha-release-audit.md). The baseline rerun for trip, GPS, realtime, driver and waiting-flag tests returned 186 passes and 18 failures. Both failing waiting-flag suites threw on an incomplete mock PostgREST query chain.

## Implemented changes

| Audit ID | Status and correction | Files | Verification and remaining risk |
| --- | --- | --- | --- |
| TRIP-01 | Implemented truthful termination. The service requires explicit success from one RPC, preserves rejection, and removes the fallback table writes and post-check query. A trip ID goes directly to the RPC, whose canonical bus and route identify the cleanup and publication targets. The RPC validates the supplied bus and clears pointers only if they reference the ended trip. | [Lock service](../../src/lib/services/trip-lock-service.ts), [orchestrator](../../src/domains/trip/services/trip-orchestrator.ts), [HTTP route](../../src/app/api/driver/end-journey-v2/route.ts), [migration](../../supabase/migrations/20261219_trip_end_and_expired_heartbeat.sql), [fresh schema](../../supabase/COMPLETE_SCHEMA.sql), [sync SQL](../../supabase/PRODUCTION_SYNC.sql) | [Unit regression](../../src/domains/trip/__tests__/end-trip-atomicity.test.ts) covers RPC rejection, missing RPC and missing success. [SQL regression](../../tests/live-integration/trip-end-and-heartbeat.sql) covers rollback and repeated end. Terminal pickup events and runtime fencing are separate open items. Apply the forward migration before deploying the changed application. |
| TRIP-03 | Partial. Device-session heartbeat verifies that it updated a row before priming the process cache or returning success. | [Device API](../../src/app/api/driver/device-session/route.ts), [handler tests](../../src/app/api/driver/device-session/__tests__/device-session.test.ts) | Handler tests cover successful and unmatched updates. Trip-wide device binding still needs one authoritative policy. |
| TRIP-06, TRIP-07 | Partial. Explicit heartbeat now checks the trip after acquiring its row lock, rejects expired rows, and uses the existing 45-second write interval across application processes. A failed write cannot consume that interval. The route distinguishes routine conflict from database unavailability. | [Lock service](../../src/lib/services/trip-lock-service.ts), [heartbeat API](../../src/app/api/driver/heartbeat/route.ts), [migration](../../supabase/migrations/20261219_trip_end_and_expired_heartbeat.sql), [fresh schema](../../supabase/COMPLETE_SCHEMA.sql), [sync SQL](../../supabase/PRODUCTION_SYNC.sql) | SQL regression covers throttled, accepted and expired heartbeats. GPS heartbeat still uses a separate write path. The institutional expiry duration and deployed reaper schedule remain open. |
| TRIP-09 | Partial. Removed the inaccurate short-trip classification log. | [Orchestrator](../../src/domains/trip/services/trip-orchestrator.ts) | Existing persistent status and reason need an approved reporting contract. |
| PICK-01 | Implemented schema alignment. The driver queue gets the optional photo from its existing roster query and returns 503 on a pickup query failure. | [Dashboard API](../../src/app/api/driver/dashboard-data/route.ts) | Source checked against the canonical schema. Authenticated end-to-end dashboard verification remains open. |
| LIVE-10 | Implemented schema alignment for the secondary student trip check. | [Trip-check API](../../src/app/api/student/check-active-trip/route.ts) | Source checked against the canonical schema. The route remains available for callers outside the repository. |
| REL-05 | Implemented lazy GPS Redis initialization. GPS guard operations and trip-lock cache access can open a connection at runtime. | [GPS Redis guard](../../src/domains/gps/services/gps-redis-guard.ts) | Build verification and first-request behavior are separate checks. |

## Remaining release gates

| Audit IDs | Status and remaining work |
| --- | --- |
| TRIP-02, TRIP-04, TRIP-05 | Open. Fence ownership in the location update and publication authority across processes, reconcile outgoing handover runtime state, and validate lock ordering across acquisition, end, reaper and reassignment with real concurrent transactions. |
| TRIP-08 | Partial. Normal trip end now returns the active flags it removed in the transaction. [Cleanup](../../src/domains/trip/services/trip-cleanup.service.ts) uses those rows for publication and no longer runs a second delete. [Unit](../../src/domains/trip/__tests__/cleanup-trip-ordering.test.ts) and [SQL](../../tests/live-integration/trip-end-and-heartbeat.sql) regressions cover the new contract. Reaping, handover and recovery after a lost publication remain open. |
| TRIP-10 | Open. Move the individual bus edit to a guarded transaction. |
| PICK-02 through PICK-12 | Open except for the queue schema fix above. Complete private-point recovery and authoritative pickup, dispatch and boarding transitions. Confirm the corridor and quota contract and minimum durable boarding retention before changing those policies. |
| LIVE-01 through LIVE-09 | Open. Canonical bus identity, authenticated bridge readiness, snapshot and driver reconciliation, polling cost, route direction, dwell, deployment topology and slow-client recovery still need work. |
| REL-01 through REL-04 | Open. FCM accounting, migrations from the deployed baseline, deployed grants and failing pickup test contracts remain unverified or unresolved. The two baseline waiting-flag files exercise the previous pickup policy with outdated fixtures. |
| Remaining directive phases | Security and institutional workflows outside the fixed paths, representative performance measurements, route alignment consolidation and route learning remain pending. |

## Verification results

- The focused Node 22.24.0 suite covering trip, GPS, realtime, driver, waiting flags, trip locks and snapshots returned **199 passed and 18 failed**. The 18 failures remain in the waiting-flag geofence and concurrency fixtures and reproduce the incomplete `.gt()` mock from intake.
- The standalone TypeScript check and ESLint for the changed trip, driver, GPS and student paths passed on Node 22.24.0.
- Embedded PostgreSQL passed on both the fresh canonical schema and the `c75519e` schema upgraded through the pickup and trip migrations, using synthetic Supabase role fixtures. The SQL regression passed for committed flag metadata, history-constraint rollback, repeat termination, explicit heartbeat throttling and expiry. This environment does not establish production grants or multi-session lock ordering.
- A Node 22.24.0 production build completed with loopback placeholders. GPS Redis no longer attempted a connection during build. Unavailable site settings still produced fallback warnings for the intentionally disconnected Supabase endpoint.
- Query changes are source-derived. The explicit-ID end path replaces the preflight, post-check and second flag-delete requests with the authoritative RPC. No throughput, latency, GPS write rate or production egress change was measured.

## Continuation batch

The intake rerun on Node 22 returned **199 passing and 18 failing tests**. The previous trip-end, explicit heartbeat and pickup queue corrections were present in the working tree.

| Audit IDs | Status and change | Verification and remaining risk |
| --- | --- | --- |
| TRIP-02, TRIP-03, LIVE-01 | Partial. HTTP GPS now verifies the supplied trip, driver, bus and stored device in PostgreSQL before accepting a fix, and uses the canonical bus from that row for Redis and publication. Redis rejects a lower active-trip generation once a newer generation has written a fix. Scoped cleanup leaves a temporary terminal marker and preserves a successor's location. The secondary driver start page now sends its device ID. [Authority](../../src/domains/gps/services/gps-persistence.service.ts), [GPS guard](../../src/domains/gps/services/gps-redis-guard.ts), [ingress](../../src/app/api/location/update/route.ts) | An in-flight request can still cross the database ownership change before the successor's first fix or before terminal cleanup reaches Redis. Full lifecycle-to-location fencing, device binding for legacy unbound rows, and device validation in explicit heartbeat and termination remain open. HTTP ingress pays one trip lookup per validated GPS fix. |
| TRIP-04, TRIP-05, TRIP-08 | Partial. Acquisition, end, release and stale reaping take the bus lock before mutating active trip state. A driver moving from a stale trip locks both buses in a stable order. Handover and reaping use the same end transaction and return removed pickup rows. The reaper and orchestrator await publication and use precise trip cleanup. [Migration](../../supabase/migrations/20261220_trip_lifecycle_order_and_recovery.sql), [orchestrator](../../src/domains/trip/services/trip-orchestrator.ts), [cron](../../src/app/api/cron/cleanup-stale-locks/route.ts) | A real PostgreSQL 17 test with separate connections passed overlapping handover/end, competing reapers, committed flag metadata and old-bus cleanup. Individual bus editing, broader reassignment contention, and recovery after an event is lost remain open. |
| TRIP-06, TRIP-07 | Partial. GPS and explicit heartbeat now use the same row-locked 45-second SQL write interval. GPS uses a per-trip advisory process-local hint updated from the successful SQL response. A failed write leaves the hint open for retry. [Throttle](../../src/lib/services/location-write-throttle.ts), [migration](../../supabase/migrations/20261220_trip_lifecycle_order_and_recovery.sql) | Simultaneous cold workers may still call the RPC, while the transaction serializes writes. The existing GPS and explicit expiry durations and ten-minute reaper threshold were preserved. The institutional liveness policy and deployed cron cadence remain open. |
| PICK-08, PICK-12 | Partial. An idempotent pickup retry confirms the private point and expires an orphaned active request before asking the student to retry. Redis point reads use bounded MGET batches, and cleanup tolerates malformed records. [Waiting API](../../src/app/api/student/waiting-flag/route.ts), [private runtime](../../src/domains/gps/services/pickup-runtime.ts) | Full private-Redis restart and authenticated pickup integration remain unverified. The runtime still opens one connection per command and GPS automation still needs private-point integration. |
| LIVE-02, LIVE-03, LIVE-04 | Partial. The server bridge waits for `auth_ok` before presence or queue drain. Trip snapshots query flags for the active trip and deadline, omit fabricated coordinates, and return an unavailable response on lookup failure. Driver tracking stops for a terminal event matching its trip. [Bridge](../../src/domains/realtime/transport/websocket.ts), [snapshot](../../src/lib/services/trip-snapshot-cache.ts), [driver](../../src/app/driver/live-tracking/page.tsx) | Recovery after missed or reordered events, bounded downstream delivery and end-to-end browser verification remain open. |
| REL-04 | Partial. Both failing waiting-flag suites now model the `.gt()` query and isolate external Redis. Remaining failures expose pickup contract and fixture differences, including approach limits, quota, and idempotent retry. [Geofence tests](../../src/app/api/student/waiting-flag/__tests__/geofence-validation.test.ts), [concurrency tests](../../src/app/api/student/waiting-flag/__tests__/concurrency.test.ts) | The older assertions are retained. Geofence, quota, boarding retention and expiry still need confirmed policy before reconciling the remaining behavior. |

No production data or deployment was modified. No operational throughput or latency improvement was measured. Apply the continuation migration before deploying this application version. The previous release hold still applies to handover/GPS ownership, pickup automation and boarding, and lost-event recovery.

- The final focused suite on Node 22 returned **206 passing and 11 failing tests**. The two waiting-flag files still disagree with the current geofence, approach, quota, retry, returned ID and message contracts. The other focused suites passed.
- After adding a direct canonical-ownership regression, the narrower authority, WebSocket and snapshot rerun passed all 39 tests.
- The Node 22 production build, TypeScript and focused lint passed. The build used loopback placeholders and reported fallback warnings for the intentionally unavailable site-settings backend.
- The fresh canonical schema and the upgrade from the repository baseline both passed the lifecycle SQL regression in the embedded PostgreSQL fixture. The separate-session test passed against disposable PostgreSQL 17. It covers the tested lock races, rather than every administrative reassignment interleaving.
- The [independent-process Redis regression](../../tests/live-integration/trip-gps-generation.mjs) could not reach its disposable Redis endpoint. Its first fix was rejected as unavailable, so distributed Redis behavior remains unverified.
- There were no dependency additions. Relay topology, deployed schema/grants, external cron schedule, financial workflows, route learning and production performance remain unverified.

The pickup policy decision is whether to enforce the earlier corridor and bus-approach rules with two raises per trip, or the current dynamic-pickup migration's single active request and 30-second cooldown. Boarding retention needs an approved minimum record and retention period. The trip-liveness decision is how to reconcile the current ten-minute reaper policy with the 30-minute explicit and two-hour GPS extension windows.

## Workstream B performance baseline

**Incomplete.** Intake was `main` at `c75519e`, with the existing dirty trip-domain working tree and no staged changes. The previous ledger contained source-derived operation counts and no operational latency or egress baseline. Workstream A remains open. GPS checks ownership before invoking Redis and publication, so a request already in flight can still cross a lifecycle commit before the successor generation or terminal marker reaches Redis. GPS pickup automation still reads the intentionally blank SQL coordinates and can fabricate zero values. Manual boarding and dispatch remain separate read/update paths. The Redis regression verifies established generations and terminal markers, and the cross-store handover window remains open. [GPS ingress](../../src/app/api/location/update/route.ts), [pickup automation](../../src/domains/gps/services/stop-dwell.service.ts), [boarding](../../src/app/api/driver/mark-boarded/route.ts), [dispatch](../../src/app/api/dispatch/pickup-review/route.ts)

### Measured local components

Node 22.24.0 on Windows, disposable Docker PostgreSQL 17.12 and Redis 7.2.16, and actual local WebSocket connections. All inputs were synthetic. The 50-bus Redis and fan-out workloads staggered five fixes per bus with a three-second interval. Results are separate component measurements, so adding their percentiles would not produce an end-to-end request percentile.

| Component | Workload | p50 / p95 / p99 | Observed operations and resource use |
| --- | --- | --- | --- |
| PostgreSQL ownership | 3,000 ownership SELECTs, 50 synthetic active trips and one other fixture row, one session | 0.014 / 0.022 / 0.045 ms | Server-side measured only, excluding network, PostgREST serialization and connection pool wait. One `EXPLAIN ANALYZE` chose a two-buffer sequential scan at this cardinality and reported 0.222 ms execution. The trip UUID already has a unique index. This fixture does not justify an additional index. |
| SQL heartbeat | 100 explicit calls over 50 rows pre-aged beyond the window | Unmeasured | 100 RPC calls, 50 row updates. The first call per trip updated and the second observed the write interval. No coordinate writes. |
| Redis GPS guard | 250/250 accepted, 14.946 s, 16.73 fixes/s | 2.41 / 5.30 / 19.07 ms | Exactly 250 EVAL calls, zero new connections inside the window and one connected client at both boundaries. Redis aggregate command delta was 2,301, including internal Lua operations and the observation command. Node driver used 313 ms CPU, final RSS 32.2 MB, p95 event-loop delay 19.74 ms. |
| Private pickup create | 30 sequential creates | 3.32 / 4.37 / 11.03 ms | 60 fresh connections, consistent with one CONFIG GET and one EVAL per create. Redis aggregate command delta was 151 including internal Lua operations and the observation command. |
| Private pickup bus read | 30 reads of 30 points | 4.74 / 7.83 / 8.71 ms | 60 fresh connections, one SMEMBERS and one MGET per read, with 30 measured MGET calls and no stale records. Redis aggregate command delta was 61 including the observation command. |
| Realtime post-auth fan-out | 250 publications, 50 buses, 500 sockets, 14.966 s | 0.85 / 1.67 / 3.83 ms | 2,500 deliveries, 869,600 application-payload bytes and zero queued frames. Fixture plus sender and readers used 437 ms Node CPU, final RSS 52.5 MB, p95 event-loop delay 19.76 ms. Payload bytes include a benchmark timestamp and exclude WebSocket, TCP and TLS framing. |
| Injected WebSocket pressure | 600-frame burst, one synthetically saturated socket among ten | Unmeasured | Nine ordinary sockets received 5,400 frames and 1,516,770 payload bytes. Saturated subscriber's existing FIFO reached its 500-entry cap. This tests the branch deliberately, without a TCP slowdown profile. |
| Redis connection refusal | One otherwise valid guard call in production mode on a closed loopback port | One sample, 826 ms | Returned `redis_unavailable`, with no process-local success. This does not measure Redis restart, worker restart or queued publication recovery. |

Reproduce with [ownership SQL](../../scripts/profiling/trip-ownership-baseline.sql) on the canonical schema in a disposable `itms_trip_test` database, [Redis baseline](../../scripts/profiling/redis-trip-baseline.ts) with `node --import tsx` and the private disposable runtime on port 56381, and [fan-out baseline](../../scripts/profiling/trip-fanout-baseline.ts) with `node --import tsx` and `--pressure`. The fan-out fixture registers synthetic post-auth subscriptions and uses the production fan-out method with real loopback sockets. It excludes authentication, server ingress, reconnect and client rendering.

### Operation budget and trade-offs

- **GPS request path.** Driver capture and the three-second ticker invoke Next.js HTTP ingress. The wrapper resolves Firebase identity and role, the GPS service validates coordinates, PostgreSQL supplies one durable ownership read, Redis applies the Lua guard, and the bridge attempts one location publication per accepted fix. Pickup automation has additional Redis work and conditional database queries and writes. The process-local heartbeat hint can skip calls, with SQL enforcing the write interval when a call is due. None of these count estimates includes measured authentication overhead, network retries or route-projection CPU. At 50 continuously active buses the configured cadence implies 16.67 requests/s, 60 per bus in three minutes, 480,000 in eight hours and 1.44 million in 24 hours. These are projections, not production traffic. [Driver timer](../../src/app/driver/live-tracking/page.tsx), [ingress](../../src/app/api/location/update/route.ts), [ownership](../../src/domains/gps/services/gps-persistence.service.ts)
- **Polling load from code.** Driver pickup reconciliation fetches the full dashboard every 30 seconds, or 120 requests/driver-hour when active, with profile and trip lookups, roster/count queries and fleet metadata. Fleet live-status runs every eight seconds, or 450 requests per open fleet view-hour, and can query buses, routes, active trips and driver profiles. Dispatch review polls every 15 seconds, or 240 requests per open view-hour. Student trip-status schedules 10, 25 or 120 seconds after a request completes based on connection and telemetry state, before other early-return conditions. Browser response sizes, identical-response prevalence and active user counts were not measured. [Driver](../../src/app/driver/live-tracking/page.tsx), [fleet](../../src/components/maps/FleetMap.tsx), [dispatch](../../src/components/maps/DispatchReviewPanel.tsx), [student](../../src/app/student/track-bus/page.tsx)
- **Ownership alternatives.** The current per-fix database read is indexed by an existing unique identity at larger cardinalities and rejects trips already inactive at lookup time, while leaving the in-flight boundary unresolved. Adding another lookup or caching authority can shift that boundary without closing it. A shared lifecycle fence could remove some reads only after transactional ownership ordering, Redis loss/restart and final publisher checks are proven. A database-serialized design would need a bounded lock duration, an explicit Redis failure contract and publication validation. Retain the current read while the critical fence is open. Avoid a database migration or cache fast path based on this component timing.
- **Measured bottlenecks.** Private point reads and creates each opened two fresh sockets. Connection reuse on the existing private endpoint is a candidate after pickup correctness is validated. Slow-subscriber FIFO stores obsolete positions alongside business events. A separate latest-position slot is a candidate after terminal-state recovery is demonstrated. Driver and fleet polling are source-confirmed candidates for narrower queries, with browser measurement still needed. Neither WebSocket topology nor production egress was verified.

### Correctness gate and remaining work

- Node 22 focused rerun returned **207 passes and 11 failures**. The failures remain in the two waiting-flag suites, covering the earlier pickup constraints, quota, response and retry expectations. Canonical PostgreSQL trip-end/heartbeat SQL and separate-session handover/end and competing-reaper checks passed. Real Redis generation, scoped cleanup and terminal-marker behavior passed across independent clients on the now-reachable disposable socket. Full cross-store fencing, private pickup automation, boarding/dispatch concurrency, lost-event recovery and browser convergence remain release gates.
- Changes are limited to three baseline harnesses and this ledger. No runtime, schema, dependency, deployment or business-policy change was made. The correctness prerequisite blocks production-path optimization and therefore no before/after improvement is reported.
- Still unmeasured: full authenticated Next.js request throughput and percentiles, PostgREST pool and network latency, browser polling traffic, real TCP backpressure/reconnect, deployed topology and production egress. Workstreams C and D were outside this run. Institutional pickup, boarding retention and expiry decisions remain open as specified above.

## Final Workstream A directive

**Workstream A remains incomplete. Alpha remains on hold.** Intake was `main` at `c75519edb756655c8f687362c4427057f3984063`, with prior remediation in the unstaged and untracked working tree, including the canonical schema and performance harnesses. The Node 22.24.0 intake rerun reproduced 207 passes and 11 failures in the two waiting-flag suites. The preceding Workstream B measurements describe the intake implementation.

| Audit IDs | Intake and implementation | Verification and remaining gate |
| --- | --- | --- |
| TRIP-01, TRIP-04, TRIP-05, TRIP-08 | The prior atomic lifecycle and cleanup metadata changes were present on intake. The end, handover and reaper paths still commit SQL before their Redis and realtime side effects. [Lifecycle regression](../../tests/live-integration/trip-end-and-heartbeat.sql), [concurrency regression](../../tests/live-integration/trip-lifecycle-concurrency.mjs) | Real PostgreSQL 17 covers rollback, repeat end, handover vs end, competing reapers and old-bus cleanup. Lost post-commit side effects and all reassignment interleavings remain open. |
| TRIP-02, LIVE-01 | **Critical, open.** The existing GPS ingress checks PostgreSQL ownership before Redis. Redis compares generations once it has observed the successor generation or a terminal marker. Ownership commit and publication remain separate operations across the database, Redis and WebSocket processes. A second lookup would leave another interval between its result and the side effect. [GPS authority](../../src/domains/gps/services/gps-persistence.service.ts), [Redis guard](../../src/domains/gps/services/gps-redis-guard.ts) | Independent Node processes passed established-generation and scoped-cleanup checks on disposable Redis. There is no end-to-end proof for the PostgreSQL commit boundary, successor first fix, Redis/process restart, interrupted cleanup or final client display. |
| TRIP-03, TRIP-06, TRIP-07, TRIP-09 | Trip start now rejects an omitted, blank or oversized device ID. Both current web start callers already send an ID. The earlier success-aware heartbeat interval and expiry guard remain in place. [Start endpoint](../../src/app/api/driver/initiate-trip/route.ts), [heartbeat service](../../src/lib/services/trip-lock-service.ts) | Explicit heartbeat and end still use trip and driver identity. Canonical binding of registered devices, compatibility of legacy trips and external callers, deployed cron cadence, and the 10-minute reaper versus 30-minute explicit and 2-hour GPS expiry windows remain open. Short trip history still needs an institutional classification. |
| TRIP-10 | Individual bus edit previously read trip status then updated students and the bus in separate requests. The new RPC locks the canonical bus, rejects active trips and applies the bus and student route changes in one transaction. Acquisition resolves the route from the same locked bus row. [Bus API](../../src/app/api/buses/update/route.ts), [migration](../../supabase/migrations/20261222_guarded_bus_configuration.sql), [orchestrator](../../src/domains/trip/services/trip-orchestrator.ts) | Independent SQL sessions passed a route edit racing trip start, committed route propagation to the new trip and student, and rejection during an active trip. Alternate driver and student reassignment paths still require verification. |
| PICK-02, PICK-03 | GPS automation previously hydrated deliberately blank SQL coordinates. It now reads the trip's private Redis points, requires finite actual coordinates, usable accuracy, recent capture, supported direction and usable route projections. It passes eligible actions to the common SQL transition. Cache effects and publication follow the committed changed row. [GPS automation](../../src/domains/gps/services/stop-dwell.service.ts), [pipeline](../../src/domains/gps/services/gps-pipeline.service.ts), [transition adapter](../../src/domains/gps/services/pickup-transition.ts) | Unit tests cover scoping, missing data and directional transitions. Real Redis confirmed point visibility and trip-scoped cleanup preserves a successor's point. Real PostgreSQL confirmed held requests and expired pickups reject automatic transitions. Authenticated GPS-to-pickup end-to-end verification and recovery after post-commit private Redis or publication failure are open. [Private Redis regression](../../tests/live-integration/private-pickup-runtime.mjs) |
| PICK-04, PICK-05, PICK-11 | Manual ack, boarding and dismissal plus automatic actions and dispatch approve/dismiss now share a service-role-only SQL transition. It locks the active trip before the flag, checks ownership, route, expiry, review and status, and returns the affected row and whether it changed. Review audit commits in the same transaction. Dispatch unblock now also updates and audits atomically. The review panel displays request errors. [RPCs](../../supabase/migrations/20261221_atomic_pickup_actions.sql), [dispatch API](../../src/app/api/dispatch/pickup-review/route.ts), [panel](../../src/components/maps/DispatchReviewPanel.tsx), [ack](../../src/app/api/driver/ack-flag/route.ts), [boarding](../../src/app/api/driver/mark-boarded/route.ts), [dismissal](../../src/app/api/driver/dismiss-flag/route.ts) | Real SQL covers board vs dismiss, concurrent review decisions, concurrent unblock, audit count, expiry, and denial of execution for the anonymous role. Route unit tests cover return handling and idempotent publication suppression. Driver-created blocks still use separate writes and need their own audit/transition alignment. The cancellation, expiry and trip teardown races have incomplete integration coverage. |
| PICK-01, PICK-06 through PICK-10, PICK-12 | The prior queue schema fix and orphaned-point retry remain. Creation now responds with the persisted ID or an explicit unavailable response when insert confirmation is incomplete. [Student API](../../src/app/api/student/waiting-flag/route.ts), [private runtime](../../src/domains/gps/services/pickup-runtime.ts) | Dedicated ephemeral Redis infrastructure and effective permissions are verified only in the local fixture. Browser pickup-state parity, restart recovery, boarding retention, and institutional corridor/approach/quota policy remain release gates. Connection reuse remains Workstream B. |
| LIVE-02 through LIVE-04, LIVE-08, LIVE-09 | The driver now checks SQL-backed active trip authority on trip notifications, reconnect, and every 30 seconds while tracking in a visible tab. It ignores mismatched trip IDs on scoped pickup events and removes boarded items. Old GPS frames are excluded from per-user offline replay so they cannot displace terminal business events in that queue. [Driver](../../src/app/driver/live-tracking/page.tsx), [offline queue](../../server/offline-queue.ts), [offline queue test](../../server/offline-queue.test.ts) | A queue unit test covers 600 GPS enqueue attempts around a terminal event. The per-subscriber slow-socket queue, durable recovery of business messages, authoritative event generations, student/fleet/dispatch browser convergence and deployed WebSocket topology remain open. |
| LIVE-05 through LIVE-07, LIVE-10 | No additional changes to fleet polling, route geometry, dwell reporting or the previously corrected secondary student check. | Route direction is still inferred from shift and needs representative forward/reverse traces. Dwell reporting remains incomplete. |
| REL-01 through REL-05 | Fresh canonical schema and the prior canonical baseline plus migrations `20261218` through `20261222` are the exercised local paths. The supplemental production sync script still lacks the dynamic-pickup baseline. [Canonical schema](../../supabase/COMPLETE_SCHEMA.sql), [sync SQL](../../supabase/PRODUCTION_SYNC.sql) | PostgreSQL used synthetic Supabase roles and checked RPC grants locally. Effective deployed grants/RLS, legacy API parity, FCM outcome and deduplication defects, and financial/payment/refund findings remain unverified or unchanged. The build and test results below are local. |

### Disposition of the 11 intake failures

| Intake assertion | Disposition |
| --- | --- |
| Duplicate active request precheck returns 409 | Stale expectation and fixture. The mock intercepted `.limit()`, while the route reads `.maybeSingle()`. The corrected fixture verifies that a matching private point returns the same ID and point without inserting, rewriting coordinates or publishing. The separate unique-conflict test still checks 409 when no reusable row can be confirmed. |
| No active trip includes the expected diagnostic | Response diagnostic restored, with 409 and `NO_ACTIVE_TRIP` preserved. |
| Unassigned bus includes the expected forbidden diagnostic | Response diagnostic restored, retaining the assignment check and 403. |
| Stale GPS reports clock drift beyond 60 seconds | Response diagnostic restored, retaining the 60-second freshness check. |
| Low-accuracy GPS reports the measured accuracy | Response includes the reported finite accuracy and retains rejection. |
| Valid creation returns the row ID | The response uses the confirmed row ID. |
| Off-corridor request returns 403 | Blocked on whether the institutional route corridor is mandatory for dynamic roadside pickup. |
| Request more than 150 m behind the bus returns 409 | Blocked on whether this student-create approach limit remains part of the dynamic policy. |
| Request more than 4 km ahead of the bus returns 400 | Blocked on whether the upstream approach limit remains part of the dynamic policy. |
| Two raises per trip return `FLAG_COOLDOWN_ACTIVE` | Blocked on the earlier two-raises-per-trip rule versus the dynamic migration's single active request and 30-second cooldown. |
| Off-corridor and too-far attempts do not consume quota | Blocked on the corridor and approach decision and the accompanying quota definition. |

The five policy assertions remain executable and failing. Boarding retention still needs an approved minimum record and interval. GPS/trip liveness still needs an approved expiry and reaper policy. This batch made no production changes, applied no production migrations and preserved the earlier performance results. Staging, deployed infrastructure and authenticated browser acceptance remain outstanding.

### Verification

- Node 22.24.0 focused Vitest returned **217 passed, 5 failed** across 26 files. All remaining failures are in the [geofence and quota suite](../../src/app/api/student/waiting-flag/__tests__/geofence-validation.test.ts).
- PostgreSQL 17 loaded the fresh [canonical schema](../../supabase/COMPLETE_SCHEMA.sql) and separately upgraded the repository's canonical baseline through the five forward migrations. The lifecycle SQL regression passed on both. These fixtures validate the tested SQL contracts with synthetic roles.
- The full [separate-session regression](../../tests/live-integration/trip-lifecycle-concurrency.mjs) passed on the upgraded schema. It covers handover/end, competing reapers, old-bus cleanup, boarding/dismissal, competing dispatch decisions and unblock retries, a guarded bus edit during start, cancellation before acknowledgement, and trip end before boarding. The ordered tests wait for the first transaction to hold its database barrier before submitting the second.
- Real loopback Redis verified the standalone [private-point regression](../../tests/live-integration/private-pickup-runtime.mjs) and [GPS generation regression](../../tests/live-integration/trip-gps-generation.mjs) with separate Node processes for GPS updates. These are component checks.
- Standalone TypeScript, focused ESLint and the Next.js 16.5.1 production build passed on Node 22.24.0. The build generated 229 static pages with loopback backend settings and logged site-settings fallback warnings for the intentionally unavailable endpoint.

## Workstream A closure directive

**Alpha remains on hold.** Intake was `main` at `c75519edb756655c8f687362c4427057f3984063`, with no staged changes, 55 tracked files modified and the untracked audit, migrations, harnesses and API files from prior batches. The previously reported changes were part of the combined working tree. The focused Node 22.24.0 intake rerun reproduced **217 passes and five policy-dependent failures**.

### GPS ownership and publication

PostgreSQL now allocates a monotonic ownership generation under the existing bus claim and owns the single current fix for each active trip. The `UNLOGGED` table holds one ephemeral row per active trip, references the active trip with delete cascade, and has no history or GPS outbox. A final SQL acceptance transaction locks the trip and verifies its generation, canonical bus, driver, device, live registration and timestamp. Handover, end and reaping delete its fix in the same transaction as the trip. A same-trip change of bound device, driver or bus rotates the generation and drops the old fix. Redis retains the existing quality and replay guard in a private key namespace keyed by trip UUID. GPS-triggered pickup actions verify the current fix, generation and registered device again under the trip lock before calling the pickup transition. Ordinary GPS fixes produce no durable telemetry records. [Database migration](../../supabase/migrations/20261224_gps_ownership_generation.sql), [GPS admission adapter](../../src/domains/gps/services/current-trip-location.ts), [pipeline](../../src/domains/gps/services/gps-pipeline.service.ts), [Redis guard](../../src/domains/gps/services/gps-redis-guard.ts)

The location relay now loads the current fix at publication and rejects frames whose trip, generation or fix timestamp differs. A new subscriber receives the database-backed current fix instead of a WebSocket process cache. Student and fleet snapshots read the same active-trip view. Students check authority even when their socket appears healthy, and pickup events prompt a snapshot refresh. Fleet and student location handlers check the ownership generation. Driver pickup events prompt SQL-backed dashboard reconciliation, which also runs independently of WebSocket readiness. A slow subscriber drops GPS frames and reconnects for business state from the existing replay queue and snapshots. [Relay and subscription](../../server/socket-router.ts), [backpressure](../../server/websocket-server.ts), [student trip snapshot](../../src/lib/services/trip-snapshot-cache.ts), [student reconciliation](../../src/app/student/track-bus/page.tsx), [driver reconciliation](../../src/app/driver/live-tracking/page.tsx), [fleet API](../../src/app/api/fleet/live-status/route.ts), [fleet display](../../src/components/maps/FleetMap.tsx), [client location guard](../../src/domains/realtime/location-packet-guard.ts)

The independent-worker test pauses after initial ownership lookup, then commits handover, termination or reaping before resuming GPS work. It checks that an obsolete worker cannot write the canonical row, even if its per-trip Redis scratch key accepts a fix after Redis restart. It also checks device revocation. The test drives the Redis quality guard and SQL acceptance RPC using real services. It does not drive a real WebSocket relay or authenticated browser session. A packet that crossed the relay check before a later commit can still be in flight when the transition commits. Clients that already observed the successor reject its predecessor. Preventing any transient obsolete display before a client observes the transition remains unproven. PostgreSQL crash truncation of the unlogged table, subscriber recovery across server restart and real slow-network browser behavior remain acceptance gates. [Independent-worker test](../../tests/live-integration/trip-location-fencing.mjs)

### Pickup and device recovery

- Driver block and unblock now use one SQL transaction for assignment validation, idempotent state mutation, audit and movement of the driver's active requests to dispatch review. The private point remains subject to its original TTL and stays hidden from the driver while in review. Committed terminal pickup state enqueues a cleanup row in the same transaction for cancellation, expiry, boarding, denial and trip deletion. Cron retries private and legacy Redis cleanup and acknowledges only confirmed work. Redis outage is an explicit 503 at the point endpoint. A confirmed missing point is 410 and the existing student retry can expire the orphaned request. Cron has a bounded batch and the existing daily schedule. Durable WebSocket replay and proactive recovery of all live orphaned points after a Redis restart remain open. [Pickup migration](../../supabase/migrations/20261223_pickup_reconciliation.sql), [driver blocks](../../src/app/api/driver/pickup-blocks/route.ts), [cleanup worker](../../src/domains/gps/services/reconcile-pickup-cleanup.ts), [cron](../../src/app/api/cron/cleanup-stale-locks/route.ts), [point API](../../src/app/api/driver/pickup-point/route.ts)
- Both web start screens register through the existing device session endpoint. A competing device registration cannot replace the session bound to an active trip. The status response exposes the conflict without returning the other location-sharing device's identifier. Trip acquisition and device verification now commit together. A missing registration rolls back the attempted acquisition and preserves the outgoing trip. GPS admission, GPS heartbeat, explicit heartbeat and driver termination check the registered device in SQL. An unbound legacy trip cannot send GPS or extend heartbeat. Its owning driver can bind it through registered acquisition or terminate it with a current registered session. The older SQL functions remain available to trusted service callers. External clients need to register and send the existing device ID. This is a Firebase account session binding and inherits the existing self-registration policy. [Device API](../../src/app/api/driver/device-session/route.ts), [start API](../../src/app/api/driver/initiate-trip/route.ts), [heartbeat API](../../src/app/api/driver/heartbeat/route.ts), [end API](../../src/app/api/driver/end-journey-v2/route.ts), [trip service](../../src/lib/services/trip-lock-service.ts)
- Bus-row changes to route or assigned driver and bus deletion now use a database guard shared by the individual API, direct bus writes and bulk writers. The guard sees the bus row lock used by trip start. The inventory also located bulk driver and route assignment RPCs, direct fleet repository upserts and deletions, reserved-driver and status updates, student transfer and atomic profile update paths, and the reassignment rollback RPC. Driver-profile-only assignment and student-only mutations do not go through the bus guard. The bulk/student lock hierarchy and business rules for changing student assignments during a live trip still require validation. [Fleet driver assignment](../../src/app/api/fleet/assign-drivers/route.ts), [fleet route assignment](../../src/app/api/fleet/assign-routes/route.ts), [student reassignment](../../src/app/api/admin/reassign-students/route.ts), [rollback](../../src/app/api/reassignment-logs/rollback/route.ts), [canonical SQL](../../supabase/COMPLETE_SCHEMA.sql)

### Five retained policy assertions

The historical contract was checked against `git show HEAD:src/app/api/student/waiting-flag/route.ts` and the dynamic pickup migration. Current creation checks assignment, region, GPS freshness and accuracy. Current automation uses actual private points and its separate route/progress eligibility.

| Retained test | Historical expectation | Institutional choice |
| --- | --- | --- |
| Off-corridor creation | Reject outside 120 m cross-track or 200 m from a named stop. | Decide whether roadside creation must meet the historical corridor rule. |
| Creation behind the bus | Reject when the bus passed the pickup by more than 150 m. | Decide whether the driver approach constraint applies when raising a request. |
| Creation too far upstream | Reject when the bus is over 4 km away along the route. | Decide whether students may raise an eligible roadside pickup earlier. |
| Per-trip limit | At most two raises with a dedicated cooldown response. | Choose that limit or the current one-active-request and 30-second cooldown. |
| Rejected attempt does not consume quota | Earlier location checks rejected before recording a request. | Define eligibility and which attempts count under the approved quota. |

Existing Workstream B results remain the baseline. There was no production deployment or production migration. The two new local migrations are `20261223_pickup_reconciliation.sql` and `20261224_gps_ownership_generation.sql`. The supported incremental path applies them after the previous Workstream A migrations.

### Closure verification

| Level | Result |
| --- | --- |
| Focused automated tests | Node 22.24.0 reported **223 passed and five failed**. The same five geofence, approach and quota assertions remain executable. New checks exercised the client generation reducer, the actual relay handler with a mocked authority read, slow-socket queue behavior with injected buffer pressure, registered-device status, and a mocked Redis cleanup failure followed by successful acknowledgment. |
| Real independent database sessions | The canonical lifecycle test passed for handover/end, concurrent reapers, cross-bus cleanup, boarding/dismissal, dispatch retries, guarded bus editing, cancellation/acknowledgement, end/boarding, direct assignment rejection and concurrent block/review/audit plus durable cleanup enqueue. Contention barriers observe the blocked PostgreSQL connection. [Lifecycle integration](../../tests/live-integration/trip-lifecycle-concurrency.mjs) |
| Real PostgreSQL and Redis with independent processes | Passed for a paused old worker after handover, successor activation before its first fix, termination with Redis restarted, and reaping. The test also verified an unregistered attempted handover leaves the previous owner's fix intact, a second device cannot displace the current registration, revoked devices cannot write or extend/end the bound trip, legacy acquisition assigns a new generation, and GPS pickup requires the current committed fix. Disposable private Redis also passed point visibility and trip-scoped cleanup. [GPS integration](../../tests/live-integration/trip-location-fencing.mjs), [private Redis integration](../../tests/live-integration/private-pickup-runtime.mjs) |
| Installation and upgrade | Fresh canonical PostgreSQL 17 schema and upgrade from the repository canonical baseline through `20261218`–`20261224` were exercised locally with synthetic database roles. The lifecycle SQL smoke passed on both. |
| TypeScript, lint and build | Standalone TypeScript, focused ESLint and the final Next.js 16.5.1 on Node 22.24.0 production build passed. The build generated 229 static pages with loopback backend settings and expected fallback warnings for the isolated site-settings backend. |
| Browser and deployment | Playwright discovered seven relevant cases across the live marker, reconnect and waiting-flag specs. Browser execution requires an isolated application, authenticated Firebase personas with compatible fixture data and the realtime relay together. The resumed fixtures supplied PostgreSQL and Redis. Authenticated browser flows, real socket restart/backpressure, and effective alpha infrastructure remain unverified. |

**Completion verdict:** Workstream A remains incomplete. The canonical GPS write fence passed the tested database commit boundaries. The unpublished-event recovery proof, strict obsolete Redis scratch behavior, browser/display convergence and the remaining assignment and institutional decisions keep alpha on hold.

## Master completion mission checkpoint

**Alpha remains on hold.** Work resumed on `main` at `c75519edb756655c8f687362c4427057f3984063` with 63 tracked files modified, no staged changes and the prior untracked implementation, tests and documentation. The reproduced intake suite had 223 passes and the five existing pickup policy failures. The repository origin, trip forensic reports and payment evidence were available. The named standalone `SYSTEM_HANDBOOK.md` and DISA proposal were unavailable in the workspace. The [origin and product scope](../00%20-%20Master%20Index%20%26%20Reading%20Roadmap/01-origin-and-problem-statement.md) and the mission brief supplied the product context.

### A · Correctness and recovery

- `REL-01` start and end dispatch now claim their authoritative trip row once. End uses archived history, which exists after termination removes the active row. The SQL claim is restricted to the service role and distinguishes a duplicate from a missing row. FCM reporting separates accepted handoffs, failed sends, and the skipped duplicate. A wholly failed multicast permits the existing topic fallback. Partial acceptance avoids a topic-wide resend. A provider handoff still leaves delivery to Firebase and a claim made before a crash can suppress retry. [Migration](../../supabase/migrations/20261225_trip_notification_claims.sql), [canonical schema](../../supabase/COMPLETE_SCHEMA.sql), [trip dispatch](../../src/domains/trip/services/trip-notification.service.ts), [FCM service](../../src/lib/services/fcm-notification-service.ts), [Firebase provider semantics](https://firebase.google.com/docs/reference/admin/node/firebase-admin.messaging.batchresponse)
- `PICK-08` the student status refresh and idempotent create retry share recovery of the student's existing pickup. Losing the point in private Redis can expire the exact active row and queue its terminal cleanup through the existing trigger. A Redis outage preserves the row and the previously displayed pickup state. The trip response marks pickup temporarily unavailable while continuing to return live bus data. Events carry the committed expiry, with no coordinates. Existing quota and location rules are unchanged. [Pickup recovery](../../src/domains/gps/services/recover-pickup-point.ts), [wait API](../../src/app/api/student/waiting-flag/route.ts), [status API](../../src/app/api/student/trip-status/route.ts), [snapshot](../../src/lib/services/trip-snapshot-cache.ts), [tracking UI](../../src/app/student/track-bus/page.tsx)
- `TRIP-02` the PostgreSQL 17 crash fixture used an isolated container and a committed synthetic trip. An abrupt stop and restart preserved the trip and generation, cleared the unlogged fix, returned the active trip with missing location, and accepted the next fresh fix on the same generation. [Crash test](../../tests/live-integration/trip-location-postgres-crash.mjs), [PostgreSQL 17 unlogged table semantics](https://www.postgresql.org/docs/17/sql-createtable.html)
- Existing generation fencing, authoritative pickups, device binding, atomic bus editing and private-point cleanup remain in place. Durable business-event publication or replay after a relay process crash, comparisons against real authenticated browser state, and profile-only or student-only reassignment acceptance remain open. Boarding retention, timeouts, corridor limits, quota and live-trip student assignment policy still require institutional decisions.

### B · Current-fix component measurement

The new [acceptance workload](../../scripts/profiling/trip-gps-acceptance-baseline.sql) applied 3,000 accepted fixes round-robin to 50 synthetic active trips in disposable PostgreSQL 17 on the local Windows Docker host. The database-side p50, p95 and p99 were **229.0 µs, 665.1 µs and 2,154.2 µs**. Fifty current rows remained. The workload used one session and one encompassing transaction with rollback. It excluded WebSockets, Firebase, Redis, HTTP, browser timing, per-request commit and contention between connections.

The prior component benchmarks remain unchanged. The current hot path still runs from Next.js. Code inspection shows a durable ownership lookup, Redis quality admission, the PostgreSQL current-fix transaction and a relay authority lookup. Pickup automation and conditional heartbeats add work where eligible. The orphan recovery check adds a private Redis lookup for a student with an active pickup. End-to-end measurement and before/after optimization remain gated on Workstream A.

### C · Local geometry and candidate review

The route documentation now distinguishes the PMTiles basemap, static per-route WGS84 arrays, the separate server and browser projections, and the availability of OSRM, Valhalla and FMM for potential offline evaluation. The local replay fixtures do not establish field accuracy. Real independent journeys, per-direction approval, bounded trace capture, matcher selection and stop discovery remain open. The existing runtime architecture is recorded separately from historical diagrams. [Geometry and candidates](./10-gps-audit-and-route-alignment-reports.md), [architecture](./01-architecture-and-dataflow.md)

### D · Local regression and qualification

- Focused Node 22.24.0 tests returned **236 passed and five failed**. Only the unchanged, policy-dependent pickup assertions failed. The selection includes the new recovery and FCM tests. An additional selected set of payment, refund, duplicate-payment, notifications and map replay tests returned **83 passed**. These are local automated tests, with gateway and auth mocks where the suites use them.
- PostgreSQL 17 accepted fresh canonical schema and the repository-base upgrade through `20261218`–`20261225`. The separate-session test passed for the existing lifecycle and pickup contention cases plus a single successful concurrent start claim and a single archived-end claim. The new function's local grants distinguish service and authenticated roles. The supported upgrade also passed the trip-end and heartbeat smoke. [Concurrency test](../../tests/live-integration/trip-lifecycle-concurrency.mjs), [SQL smoke](../../tests/live-integration/trip-end-and-heartbeat.sql)
- The sync script previously reinstalled the legacy two-raise trigger on an already-migrated dynamic-pickup database. The installation is now conditional on the dynamic trigger being absent. Applying the sync script to a clone of the upgraded PostgreSQL fixture left only the dynamic trigger installed. The full lifecycle and notification contention test passed again on the synced clone. [Production sync SQL](../../supabase/PRODUCTION_SYNC.sql)
- The production fan-out test used real loopback WebSocket peers with a paused reader. It observed actual socket backpressure, confirmed that location frames stayed out of the reconnect queue, and recovered the terminal event after the socket closed with the retry code. It used synthetic post-auth registration and the existing process-local replay queue. [Socket test](../../tests/live-integration/realtime-slow-socket.mjs)
- Standalone TypeScript, focused ESLint and the Next.js 16.5.1 production build passed on Node 22.24.0. The static build used loopback backend placeholders and emitted site-settings fallback messages while the backend was intentionally unavailable.
- The local slot supplied PostgreSQL, real socket fixtures and application build settings. The authenticated multi-role app and provider qualification environment was unavailable. Browser, deployed Redis and WebSocket topology, production sync parity, live payments, and provider delivery remain unverified. No production data, dependency lockfile or deployment was changed.

**Verdict:** A has outstanding technical and institutional gates. B has a new component measurement and awaits full-system profiling and optimization. C has a source and candidate review and awaits route learning and approval. D has local regression evidence and awaits authenticated and deployed qualification.

## Consolidated completion checkpoint

**Alpha remains on hold.** Intake was `main` at `c75519edb756655c8f687362c4427057f3984063` with 68 tracked files modified, prior untracked migrations, source, tests and reports, and no staged changes. All four workstreams were open. The focused intake reproduced 236 passes and the same five pickup-policy failures. The prior changes, component benchmarks and verified current-fix design were preserved. The named standalone handbook and DISA proposal were unavailable. No production service, data or dependency lockfile was changed. Nothing was committed or pushed.

### A · Current-state recovery and assignment

- `TRIP-02`, `REL-02`. PostgreSQL retains one generation and trip ID per bus through termination. The versioned recovery view reads active trip, accepted fix and available pickup outcomes in one snapshot. Starting or handing over writes the generation within the lifecycle transaction. Ordinary GPS acceptance still uses the existing unlogged latest-fix table and trip lock.
- The student page orders snapshots by generation and requires the same verified trip and generation before rendering a socket fix. When authoritative state has no accepted fix, both student and fleet clear its marker. Lifecycle and pickup signals prompt reconciliation through the shared student socket. Fleet also ignores older requests that resolve after a newer request was applied. Periodic reads remain the fallback when a publication is missed.
- `PICK-08`. The student's active-trip snapshot exposes only that student's latest outcome, with no private coordinate. The status path retains the Redis-unavailable response and orphan point recovery from the prior batch. SQL sessions recovered a terminal pickup result without a matching notification. Concurrent changes during Redis recovery defer to the next authoritative read. The snapshots recover current state. A transition erased by subsequent transitions, historic boarding across trip end and delivery of every business event after relay process loss remain separate open requirements.
- The profile-only guard covers bus and route assignment fields and reserved status for a driver already holding an unexpired active trip. A concurrent edit during trip end rejects against the committed active state. A fresh edit after termination succeeds. The earlier bus-row guard still covers bus and bulk writers. Live student-only transfer and rollback rules remain dependent on institutional policy. Complete start-versus-profile and cross-bus administrative browser qualification remain open.
- Redis quality scratch remains isolated by trip. Canonical location, relay admission and GPS pickup automation independently require accepted current ownership. The independent-worker fixture again passed stale-worker fencing, owner changes, Redis restart, reaping and revoked-device checks. The recovery view is readable by the service role. Private Redis visibility and trip-scoped cleanup passed on a disposable service. Full authenticated display convergence, deployed grants and RLS, recipient authorization and relay restart behavior remain unverified.

[Migration](../../supabase/migrations/20261226_trip_snapshot_recovery.sql), [canonical schema](../../supabase/COMPLETE_SCHEMA.sql), [snapshot service](../../src/lib/services/trip-snapshot-cache.ts), [student API](../../src/app/api/student/trip-status/route.ts), [tracking page](../../src/app/student/track-bus/page.tsx), [client ordering](../../src/domains/realtime/location-packet-guard.ts), [fleet](../../src/components/maps/FleetMap.tsx)

### B · Operation count and latency

The student and driver dashboard snapshot uses one PostgREST request on a cache miss, down from two. It includes versioned lifecycle and pickup recovery in the same read. The student keeps one telemetry listener and one status reconciliation loop around the shared socket. The GPS pipeline skips a redundant process-local position write for canonical device-bound ingress. Fleet, dispatch and driver polling cadences are unchanged. Shared coalescing remains in place and the student requests fresh authority.

In disposable PostgreSQL 17, 1,000 calls per variant over 50 synthetic buses with 10 pickups each produced these database-only timings. The fixture uses one session and rolls back all fixture data.

| Snapshot | Database requests | p50 / p95 / p99 |
| --- | ---: | --- |
| Prior two statements | 2 | 249.0 / 1,388.2 / 5,331.6 µs |
| Versioned read | 1 | 370.0 / 2,610.4 / 9,133.4 µs |

The versioned read costs more database execution time in this fixture. Network savings and total response time remain unmeasured. The retained 3,000-fix acceptance baseline is 229.0 / 665.1 / 2,154.2 µs and retains one current row per active trip. At the existing three-second cadence, 50 active buses imply 16.67 fix requests per second. Ordinary accepted ingress includes a durable ownership lookup, one Redis quality command, one PostgreSQL acceptance RPC and a relay authority read. Eligible heartbeats, pickup automation and opt-in trace capture add work. The prior post-auth fan-out fixture emitted 869,600 application-payload bytes over 2,500 loopback deliveries with 0.85 / 1.67 / 3.83 ms fan-out percentiles. TLS, real ingress, reconnect load and authenticated browser traffic were excluded.

NGINX still sends location updates into Next.js. The existing Node service serves the WebSocket relay, health and metrics. Direct Node ingress was evaluated against the shared Firebase, device and database authorization path and requires authenticated parity and before/after timing on the same fixture before cutover. No proxy routing or driver protocol was changed. A final latency and resource budget requires a multi-process authenticated run that records p50/p95/p99, throughput, CPU, RSS, event-loop delay, database calls, Redis traffic, browser timing and actual egress.

[Snapshot benchmark](../../scripts/profiling/trip-recovery-snapshot-baseline.sql), [GPS benchmark](../../scripts/profiling/trip-gps-acceptance-baseline.sql), [GPS pipeline](../../src/domains/gps/services/gps-pipeline.service.ts), [student socket hook](../../src/hooks/useBusLocation.ts), [NGINX](../../nginx/nginx.conf), [relay entry point](../../server/index.ts)

### C · Fixed routes and data collection

The 2,630,846-byte Guwahati PMTiles file supplies the basemap. Static WGS84 route arrays supply current geometry. The existing TypeScript projection continues to calculate progress on the assigned route. Server and display projection remain separate. Live storage remains bounded to one accepted fix per active trip and route geometry is shared per route. There is no usable road-network extract or representative real journey set in the workspace. OSRM Match, Valhalla Meili and FMM remain offline candidates. A matcher, direction variants, loop and crossing accuracy, and repeated-dwell stop candidates cannot be qualified from the available synthetic replays.

Private Redis now supports opt-in capture for explicit route IDs, one accepted sample per 15-second slot, up to 1,200 per trip and 128 trip entries, with a fixed 72-hour deadline. Synthetic Redis tests verified scope, concurrent deduplication, the deadline and trip sample cap. The raw shift is preserved as a label pending observed travel direction. No field collection, matcher installation, geometry approval or stop approval took place. [Route assets, candidates and operator notes](./10-gps-audit-and-route-alignment-reports.md), [capture service](../../src/domains/gps/services/route-trace-capture.ts), [fixture](../../tests/live-integration/route-trace-capture.mjs)

### D · Qualification evidence

| Level | Result |
| --- | --- |
| Focused tests | **239 passed, 5 failed**. The five failures are the retained geofence, approach and quota assertions above. New coverage exercises snapshot coalescing, pickup outcome metadata and stale-generation ordering. |
| Selected payment, refund, duplicate-payment, notification and map replay suites | **83 passed, 0 failed**. Local unit and synthetic fixtures, with provider and identity mocks where used. Route replay covers synthetic display inputs. |
| PostgreSQL | Fresh PostgreSQL 17 canonical schema loaded. The repository-base upgrade through `20261218`–`20261226` and trip-end/heartbeat SQL smoke passed. Seven real independent-session lifecycle, pickup, assignment and notification scenarios passed on the upgraded clone and on a second clone after applying `PRODUCTION_SYNC.sql`. |
| Redis and independent workers | Real disposable Redis passed private point and route-trace checks. The independent-process PostgreSQL and Redis fencing fixture passed. |
| WebSocket | Real loopback backpressure fixture passed with synthetic post-auth registration. Positions were shed and a terminal event remained available in the reconnect queue. Relay-process restart with authenticated browser readers was not exercised. |
| Browser | Seven cases discovered and zero executed. No isolated full application with authenticated student, driver, moderator and administrator personas, matching PostgREST records and relay was available. |
| Static verification | Standalone TypeScript, focused ESLint and Next.js 16.5.1 production build passed on Node 22.24.0. The build used loopback backend placeholders and generated 229 static pages. |
| Staging and production | No deployment. Effective NGINX topology, cron cadence, Docker service build/run and readiness, live FCM recipients and delivery, Razorpay webhook/refund outcomes, and authenticated financial and operational reporting still require qualification. |

Local role evidence covers the student recovery and driver assignment/fencing contracts, dispatch state transitions and concurrency, administrative bus configuration and audit persistence. Full assigned-bus rendering, pickup and receipt workflows, driver reconnect, moderator fleet controls, administrative fees and overrides, provider callbacks and provider delivery remain unverified end to end. Prior PostgreSQL crash evidence remains recorded in the preceding checkpoint.

[SQL concurrency fixture](../../tests/live-integration/trip-lifecycle-concurrency.mjs), [trip smoke](../../tests/live-integration/trip-end-and-heartbeat.sql), [multi-process GPS](../../tests/live-integration/trip-location-fencing.mjs), [private Redis](../../tests/live-integration/private-pickup-runtime.mjs), [WebSocket fixture](../../tests/live-integration/realtime-slow-socket.mjs), [snapshot tests](../../src/lib/services/__tests__/trip-snapshot-cache.test.ts), [generation tests](../../src/domains/realtime/__tests__/location-packet-guard.test.ts), [architecture](./01-architecture-and-dataflow.md)

### Institutional decisions

The five retained pickup assertions above remain the existing record for corridor and roadside eligibility, behind/ahead limits, quota and cooldown, and rejected-attempt accounting. Current creation uses the assigned bus, region, GPS freshness, accuracy, one active request and the 30-second cooldown. Decide the historical corridor, 150 m passed threshold, 4 km upstream threshold and per-trip quota before changing those rules.

| Decision | Existing behavior and prior requirement | Operational consequence and required decision |
| --- | --- | --- |
| Durable boarding and retention | The live pickup row records boarding. Private coordinates are ephemeral and active pickup rows are cleared at trip end. Earlier audit requested a durable outcome without permanent precise pickup data. | Decide the minimum record, authorized readers and retention period for post-trip recovery and disputes. |
| Trip expiry and reaping | Existing paths keep the ten-minute stale reaper threshold, 30-minute explicit extension and two-hour GPS expiry. Prior audit identified conflicting liveness windows. | Decide a policy for delayed GPS, device loss and unattended trips, including reaper cadence. |
| Live student reassignment | Student transfer and rollback can change assignment outside the bus lock. Prior audit asked whether students should switch access or keep service continuity through an active journey. | Decide when changes take effect, whether dispatch may override, and how an existing pickup must resolve. |
| Geometry and stop approval | Static arrays and approved stop records are used today. Field approval provenance and observed direction-specific variants are unavailable. | Assign responsibility for field review, route and stop publication, and collection and retention approval for temporary traces. |

**Release blockers:** full authenticated browser and deployed topology qualification, durable historical outcome and delivery decisions, unresolved pickup and liveness policy, missing field route and stop validation, and end-to-end performance and provider evidence.

## Final completion checkpoint

**Alpha remains on hold.** This run resumed on `main` at `c75519edb756655c8f687362c4427057f3984063`. Intake contained 68 tracked modifications and 45 untracked files, with zero staged changes. The preceding checkpoint recorded 239 focused passes. An early focused rerun returned 43 passes and the same five pickup-policy failures. The prior GPS authority, crash evidence, architectural changes and benchmarks were retained.

### A · Correctness and recovery

- **Notification preparation can recover after process loss.** PostgreSQL now queues trip start and explicit completion alerts with the trip transaction. Next.js can dispatch immediately and the existing relay sweeps eligible jobs every 15 seconds. A bounded one-minute lease allows another worker to retry preparation. The worker resolves valid tokens for the current bus and shift and applies the shared student transport entitlement rule. The scoped lifecycle path uses direct delivery to those tokens. Older binaries and the new worker share the final legacy claim during rollout, and jobs for a superseded trip skip handoff. [Migration](../../supabase/migrations/20261227_trip_notification_jobs.sql), [worker](../../src/domains/trip/services/trip-notification.service.ts), [relay timer](../../server/index.ts), [FCM topic guidance](https://firebase.google.com/docs/cloud-messaging/topic-messaging)
- **Provider outcomes.** Successful, rejected and unconfirmed handoffs are counted separately. An expired worker cannot begin the send after another worker acquires the lease. Once a send may have begun, the job is protected against automatic replay. A crash after recording that boundary can leave the outcome unknown or miss the alert. Pending alerts older than 15 minutes are skipped. Worker cleanup removes metadata after one day in bounded batches. PostgreSQL fixture coverage and mocked multicast handling passed. Actual delivery and partial-batch retry behavior need separate provider evidence. [SQL fixture](../../tests/live-integration/trip-notification-recovery.sql), [FCM tests](../../src/lib/services/__tests__/fcm-notification-service.test.ts)
- **Live display.** Fixed the case-sensitive canonical bus lookup found with staged bus IDs. Local authenticated browser checks observed the student marker continue after a connection interruption, preserve timestamp ordering, and clear on trip termination. The fixture exercised Firebase Auth Emulator, Chromium, MapLibre, Next.js, real PostgreSQL through PostgREST, real Redis and the Node relay. Later cold starts waited on student-page loading. Tracking now releases the loading view as soon as the assigned bus arrives. The versioned status request supplies pickup state without a separate blocking pickup read. With that correction, an authenticated Chromium run passed after stopping and starting the relay process during the browser network interruption. Multi-node deployment, relay replacement under load, and in-flight old frames across a successor transition still need explicit browser evidence.
- **Pickup and reassignment.** Authenticated pickup checks passed creation, reuse of a committed request, wrong-bus and wrong-role rejection, acknowledgement, concurrent duplicate submissions, cancellation and trip-end cleanup. Real Redis passed point visibility, trip-scoped cleanup and bounded trace tests. The new code preserves current-version recovery and the existing private coordinate TTL. Historical boarding after trip end, student-only live transfer and rollback policy, and the complete concurrent assignment matrix remain gates. The existing generation and registered-device mechanisms remain canonical.

[Tracking architecture](./01-architecture-and-dataflow.md), [snapshot case regression](../../src/lib/services/__tests__/trip-snapshot-cache.test.ts), [marker](../../e2e/live-marker.spec.ts), [reconnect](../../e2e/reconnect-recovery.spec.ts), [pickup](../../e2e/waiting-flag-lifecycle.spec.ts)

### B · Measured changes and remaining performance qualification

Private pickup and route capture commands now share a bounded FIFO request connection per process to the existing private Redis endpoint. A command timeout or disconnect rejects pending operations and the next command reconnects. Authentication happens before reading or writing, and the non-persistence check is still required before a pickup or trace write. The private point integration issued 13 commands. The previous implementation opened one socket per command by construction. Redis measured one new application socket with the replacement, excluding the second instrumentation connection. Create still issues `CONFIG GET` and `EVAL` and a single-point read issues one `GET`. Bus enumeration uses `SMEMBERS`, bounded `MGET` batches and optional stale-index cleanup. No production latency benefit is claimed. [Private client](../../src/domains/gps/services/pickup-runtime.ts), [live fixture](../../tests/live-integration/private-pickup-runtime.mjs)

The database-only recovery benchmark on PostgreSQL 17 repeated 1,000 calls per variant against 50 buses with ten synthetic pickups per bus. The two statements measured **217.0 / 394.1 / 3,761.2 µs** p50/p95/p99. The versioned query measured **321.0 / 627.2 / 6,330.6 µs**. A separate 100-per-variant loopback HTTP comparison through a five-connection PostgREST pool measured **44.13 / 145.53 / 287.92 ms** and 2,386 mean response bytes for two requests, versus **30.82 / 145.72 / 305.94 ms** and 2,555 bytes for one versioned request. Median request time improved in this fixture while tail latency was comparable or higher. The versioned read is retained for coherent recovery. The canonical accepted fix still writes one ephemeral row per active trip. The previous GPS, Redis and fan-out component benchmarks remain available. [SQL benchmark](../../scripts/profiling/trip-recovery-snapshot-baseline.sql), [PostgREST benchmark](../../scripts/profiling/trip-recovery-postgrest.ts)

Next.js still hosts the authenticated driver HTTP entry point and calls the canonical pipeline. A direct Node.js ingress comparison requires the same verified Firebase and device-binding path through both entries with a production-like NGINX setup. The current route remains in place pending parity and timing evidence. The browser check establishes marker convergence under the test journey. It does not establish sustained browser render percentiles, fleet polling cost, deployed egress or a final operating budget.

The local authenticated load fixture started 50 drivers and joined 500 student WebSockets. It targeted a three-second GPS cadence for 35 seconds. All 450 location HTTP attempts and 559 student status requests returned 2xx. GPS HTTP p50/p95/p99 were 1,800 / 3,363 / 3,738 ms. Student snapshot p50/p95/p99 were 1,161 / 2,553 / 3,621 ms. The harness correlated 846 of 4,500 expected deliveries, with 1,599 / 4,426 / 8,864 ms receive percentiles and zero wrong-bus deliveries. All test traffic shared one loopback source, which produced 2,949 relay rate-limit blocks under the default configuration. The pickup workload also found that its agent still used a retired endpoint and recorded 50 HTTP 410 failures. The agent now uses the current student pickup contract. This failed run establishes a constrained baseline. It used real authenticated development processes and emulator identities, without browser render timing at load or TLS. [Load harness](../../scripts/staging/orchestrator.ts), [agents](../../scripts/staging/agents.ts)

With the corrected pickup agent and the relay's existing local staging limits, the second run started the same 50 buses and 500 authenticated simulation subscribers. It completed one GPS wave, 50 of 50 accepted, with p50/p95/p99 of **19,686 / 28,297 / 28,465 ms**. The relay recorded zero rate-limit blocks in that interval. It correlated **482/500 deliveries**, with **48 duplicate deliveries**, zero wrong-bus deliveries and receive p50/p95/p99 of **18,690 / 29,840 / 29,957 ms**. All 551 student snapshot requests succeeded, with p50/p95/p99 **2,881 / 11,125 / 12,486 ms**. Forty-eight pickups were created and acknowledged. Two creates returned `PICKUP_RUNTIME_UNAVAILABLE` (503). The isolated 50-point Redis burst subsequently passed all 50 creates and reads, with about 1.90 seconds for the shared create batch. The 503 cause and duplicate-delivery cause require instrumentation in an isolated load run. Both application load runs failed qualification. Their configurations and realized cadences differ, so their latencies do not establish a before/after speedup.

### C · Offline route learning and route repository

- Fresh installation omitted `routes.total_stops`, `estimated_time` and `status`, which caused authenticated route details to return 500 and could break route administration. Fresh schema and incremental migration now provide those fields. The count falls back to the stops array for existing rows. [Route migration](../../supabase/migrations/20261228_route_repository_schema.sql), [repository](../../src/domains/route/repositories/route.repository.pg.ts)
- The offline learner validates bounded traces, rejects gaps and incomplete journeys, determines direction from the observed campus and opposite endpoint, compares independent trips and reports candidate variants relative to the existing route version. Collection now carries accepted bus metadata and runs after the GPS HTTP response. The learner correlates repeated dwell with approved stops and optional operational evidence. Two synthetic tests verified separate direction geometries, variant clustering, an incomplete trace, repeated dwell and the offline matcher contract. A stop candidate always requires human review. [Batch script](../../scripts/gps/learn-fixed-routes.ts), [synthetic replay](../../scripts/gps/__tests__/learn-fixed-routes.test.ts)
- Existing per-route WGS84 arrays and the PMTiles basemap remain in use. No representative field dataset or routable road extract was present. `fastmm`, `gorouter`, OSRM Match, FMM and Valhalla were reviewed. The TypeScript road graph option supports routing and would require a separate matcher. The offline adapter accepts road and matcher provenance when a single matcher is evaluated. Shared approved direction variants, accuracy on intersecting paths, a single live and display projection, and stop approval remain open. [Route review and export procedure](./10-gps-audit-and-route-alignment-reports.md)

### D · Verification and role coverage

| Level | Evidence |
| --- | --- |
| Unit | Focused selection returned **239 passed, five failed**. The five named assertions remain the corridor, behind, ahead, quota and rejected-attempt tests in the decision register. A separately selected payment, refund, notification and route-learning run returned **165 passed, zero failed**, using mocks where the suites do so. The late GPS, trace, notification and snapshot selection returned **49 passed**, and the worker plus FCM selection returned **13 passed**. The selections overlap and are reported independently. |
| PostgreSQL | Local canonical schema and repository-base upgrade through `20261228` loaded. The trip-end and heartbeat smoke passed on the upgraded fixture. Notification leases, prior-worker fencing, superseded-trip suppression and recipient scope passed on PostgreSQL 17, and repeated after the upgraded clone applied `PRODUCTION_SYNC.sql`. |
| Real Redis | Private-point scope, cleanup and trace-cap fixtures passed. Before and after a server-side disconnect, 25 concurrent commands shared one socket. |
| Authenticated browser and HTTP | The first seven-case run exposed fixture and configuration defects. After correcting demo authentication, registration cleanup, canonical bus casing and pickup contract fixtures, **7 passed, 0 failed**. Two tests used Chromium and five exercised authenticated HTTP and SQL with the same harness. After removing the second startup pickup read, the separate relay-process restart check passed **1 of 1**. The marker resumed from a non-regressing timestamp and cleared on termination. |
| Student and driver | Demo student sign-in, moving marker, reconnect and marker clearing passed. Driver device registration, start, GPS, role-scoped acknowledgement and end passed. Payments and receipts in an authenticated student browser, boarding after Redis restart and driver UI coverage remain open. |
| Moderator and administrator | Two additional demo Chromium smoke checks passed. Each role signed in, rendered its dashboard and received successful fleet and route API responses. Prior independent-session dispatch and assignment evidence remains available. Complete administrative, dispatch, fees, payments, override and audit browser workflows remain unverified. |
| Static checks and production build | TypeScript, focused ESLint and the final Next.js 16.5.1 production build passed on Node 22.24.0. The final build generated 229 static pages. The intentional loopback-only configuration produced fallback messages for manifest, privacy and terms settings. |
| Deployment | Base and production Compose configuration parsed. NGINX 1.27 syntax passed with a disposable certificate and host aliases. The existing HTTP/2 directive deprecation and fixture certificate stapling warning were observed. The isolated Node relay, Next.js, PostgREST, PostgreSQL and private and ordinary Redis started and served the combined qualification run. Authenticated route details returned 200 with 14 fixture stops after the schema repair. Both new Docker builds were stopped after more than eight minutes without progress in dependency installation or image assembly. The source-mounted relay smoke against the previous image timed out before liveness. Docker image readiness, deployed topology and live provider workflows remain open. |

The demo browser fixture uses a `demo-` Firebase project, loopback-only Auth Emulator and disposable identities, a separate persona output file, isolated PostgREST and Redis, and a non-production Next.js app and relay. Run the three Playwright specs listed above with `STAGING_APP_URL`, `STAGING_WS_URL`, `NEXT_PUBLIC_SUPABASE_URL` and the emulator endpoint set to that fixture. Seed at least two drivers and two students using `scripts/staging/personas.ts`. For a production-like sign-off, apply both incremental migrations to isolated staging before updating the two services. Repeat behind the deployed reverse proxy with provider test credentials and all four roles. Restart a relay during a shared-address and multi-node load run, verify browser recovery while a successor trip starts, then complete pickup, receipt, refund and notification scenarios with provider and audit evidence.

### Repository changes in this run

| Area | Files |
| --- | --- |
| Notification and relay | `src/domains/trip/services/trip-notification.service.ts`, `src/domains/trip/services/trip-orchestrator.ts`, `src/domains/trip/__tests__/trip-notification-job.test.ts`, `src/lib/services/fcm-notification-service.ts`, `src/lib/services/__tests__/fcm-notification-service.test.ts`, `server/index.ts`, `server/health-service.ts` |
| Tracking and private state | `src/app/student/track-bus/page.tsx`, `src/lib/services/trip-snapshot-cache.ts`, `src/lib/services/__tests__/trip-snapshot-cache.test.ts`, `src/domains/gps/services/pickup-runtime.ts` |
| GPS capture and offline analysis | `src/app/api/location/update/route.ts`, `src/domains/gps/services/gps-pipeline.service.ts`, `src/domains/gps/services/gps.service.ts`, `src/domains/gps/services/route-trace-capture.ts`, `scripts/gps/learn-fixed-routes.ts`, `scripts/gps/__tests__/learn-fixed-routes.test.ts`, `scripts/profiling/trip-recovery-postgrest.ts` |
| Schema and live fixtures | `supabase/COMPLETE_SCHEMA.sql`, `supabase/migrations/20261227_trip_notification_jobs.sql`, `supabase/migrations/20261228_route_repository_schema.sql`, `tests/live-integration/route-trace-capture.mjs`, `tests/live-integration/trip-notification-recovery.sql` |
| Qualification harness and configuration | `scripts/staging/lib.ts`, `scripts/staging/personas.ts`, `scripts/staging/agents.ts`, `scripts/staging/orchestrator.ts`, `e2e/live-marker.spec.ts`, `e2e/reconnect-recovery.spec.ts`, `e2e/waiting-flag-lifecycle.spec.ts`, `next.config.ts`, `.dockerignore` |
| Documentation | `01-architecture-and-dataflow.md`, `10-gps-audit-and-route-alignment-reports.md` and this ledger under `docs/01-trip-lifecycle/` |

This run added no dependencies, kept production untouched, and created no commits or pushes.

The institutional decision register above remains open. Provider-facing release gates include ambiguous notification outcomes, deployed scheduling and topology, payment and receipt verification, and operator readiness. Field release requires independently labeled journeys, an approved road extract, and university approval of route directions and candidate stops.

## Phase 1 reliability assurance

**Alpha freeze remains on hold.** The patch was applied to the existing remediation tree based on `c75519edb756655c8f687362c4427057f3984063`. The new migrations build on the earlier GPS generation, pickup reconciliation, trip snapshot, notification queue and route schema changes.

### Correctness changes

| Area | Defect and correction |
| --- | --- |
| Current GPS and browser ordering | The client could reapply a frame with the same trip, generation and timestamp. The location reducer and marker now require a strictly newer timestamp for the same active generation. The authenticated snapshot still establishes or reconciles the active generation and clears a terminated trip. PostgreSQL verifies the trip, bus, driver, registered device and generation at canonical fix acceptance. The relay verifies that the published fix is still current before fan-out. Once the browser establishes a successor or observes terminal state, an older frame cannot restore the outgoing marker. A frame checked before a concurrent transition commits can reach a client that has yet to learn of that transition. That client reconciles through lifecycle events and authenticated snapshots. [Reducer](../../src/domains/realtime/location-packet-guard.ts), [student marker](../../src/app/student/track-bus/page.tsx), [browser boundary fixture](../../e2e/trip-successor-location.spec.ts), [independent processes](../../tests/live-integration/trip-location-fencing.mjs) |
| Registered start and driver reassignment | A driver could pass the application preflight, wait behind an assignment edit and acquire with the earlier assignment. Migration `20261230` revalidates the driver profile inside registered acquisition and rolls back any provisional handover or notification job when the assignment or device check fails. The HTTP API reports the assignment conflict with status 409. The existing ordered bus locks precede active-trip, driver profile and registered device locks. Older service callers using the existing acquisition contract keep their separate compatibility path. [Migration](../../supabase/migrations/20261230_registered_trip_assignment_fence.sql), [service](../../src/lib/services/trip-lock-service.ts), [independent transaction test](../../tests/live-integration/trip-lifecycle-concurrency.mjs) |
| Pickup Redis and route traces | A Redis command-level error used to close the shared connection and reject unrelated pickup operations. Waiters awaiting connection readiness also escaped the command queue cap. The client now rejects the failing command in FIFO order, caps in-flight commands at 256 across connection wait and execution, times out and reconnects after a lost connection, and coalesces concurrent persistence checks on the same socket. Connection wait, command round trip and failures have separate metrics. A timeout can leave an operation's outcome unknown. The client reconnects for the next operation, and existing idempotent reconciliation owns cleanup retries. Failed lookup propagates as 503, while a confirmed missing point follows the existing missing-point recovery. [Client](../../src/domains/gps/services/pickup-runtime.ts), [recovery fixture](../../tests/live-integration/private-pickup-resilience.mjs), [terminal cleanup](../../src/domains/gps/services/reconcile-pickup-cleanup.ts) |
| Historical boarding | Trip teardown deletes live pickup flags. Migration `20261229` records the pickup ID, trip ID, student ID and record time in the committed boarding transaction. The archive lookup requires the exact pickup and student and a corresponding archived trip. The table has no direct grants to app roles and the lookup is restricted to the service role. The migration can backfill still-live recorded boardings. Previously deleted outcomes are unavailable. Private coordinates remain in ephemeral storage. Reader eligibility and retention still require university approval. [Migration](../../supabase/migrations/20261229_pickup_boarding_outcomes.sql), [SQL fixture](../../tests/live-integration/pickup-boarding-outcome.sql) |
| Direct device writes | Hosted legacy grants allowed authenticated users to edit their own device session rows outside the registered-driver transaction. The final migration keeps the scoped own-session read and routes device changes through authorized server operations. [Device grants migration](../../supabase/migrations/20270102_registered_device_grants.sql), [role assertions](../../tests/live-integration/trip-role-boundaries.sql) |
| Wait response | The compatibility route checked driver ownership alone before publishing an advisory response. It now requires an unexpired driver trip and a student currently assigned to that bus. The event includes the validated trip ID. The tracking page ignores responses outside its current bus and trip. Authoritative pickup actions continue through the transactional pickup service. [Wait response](../../src/app/api/driver/respond-wait/route.ts), [pickup transition](../../src/domains/gps/services/pickup-transition.ts) |
| Legacy pickup acknowledgement | The old ACK endpoint could update a flag using the driver's static bus assignment and could report success without a confirmed transition. It now calls the same transaction as the current ACK endpoint and preserves the legacy input and result fields. Both endpoints use the committed transition to publish realtime state. The old background push used the Firebase Auth object as a Messaging client and could not send. [Legacy acknowledgement](../../src/app/api/ack-waiting/route.ts), [authenticated regression](../../e2e/waiting-flag-lifecycle.spec.ts) |
| Notification accounting | Multicast responses now carry a stable trip event ID. Token cleanup deletes only the confirmed invalid recipient's own token and counts a deletion only after PostgreSQL confirms it. A cleanup failure leaves provider acceptance and rejection counts intact. The durable job and the legacy claim still fence handoff. A worker can recover preparation after lease expiry. Once a provider call may have started, an unknown outcome is held without automatic replay. Provider acceptance and recoverable current state leave delivery unconfirmed. The relay now loads the token repository without importing Next.js-only identity handlers at startup. [Sender](../../src/lib/services/fcm-notification-service.ts), [token repository](../../src/domains/identity/repositories/fcm-token.repository.pg.ts), [queue tests](../../tests/live-integration/trip-notification-recovery.sql), [multicast mocks](../../src/lib/services/__tests__/fcm-notification-service.test.ts) |
| Session activation | Successful activation previously invalidated assignment and pickup state twice. The assignment invalidation now starts on successful activation and completes once before the result returns. The concurrency test isolates the payment and assignment dependencies and confirms one activation, one payment record attempt and one invalidation. [Activation service](../../src/lib/services/session-activation.service.ts), [concurrency test](../../src/lib/services/__tests__/session-activation-concurrency.test.ts) |
| Proxy and rate limits | The relay now keys IP limits by the socket peer, or by a single validated real-IP header from an explicitly configured proxy that overwrites the header. Default limits are 100 per IP, 200 per user and 60 per socket per ten seconds. Removed implicit staging bypasses and the default Compose HTTP bypass credentials. The local harness binds actual distinct source addresses per fixture bus without changing the limits. Deployment must provision a stable relay-facing NGINX IP and verify shared-address traffic. [Relay address](../../server/client-ip.ts), [rate limits](../../server/rate-limiter.ts), [NGINX](../../nginx/nginx.conf), [proxy header documentation](https://nginx.org/en/docs/http/ngx_http_proxy_module.html) |
| Route progress | The server and browser route-alignment adapters now share one Haversine function while preserving their existing route arrays, public units and projection behavior. Deterministic parity cases cover distance and reverse traversal on a loop. Redis replay verified opt-in and route scope, slot sampling and retention caps. Field accuracy across crossings, parallel roads, drift, direction changes and approved stops remains an open qualification requirement. [Shared geodesy](../../src/lib/maps/geodesy.ts), [geometry fixtures](../../src/lib/maps/__tests__/geodesy-parity.test.ts), [trace fixture](../../tests/live-integration/route-trace-capture.mjs) |
| Service images and operations | Both service builds now install from the existing package lock. The web runtime includes Chromium and fonts for existing receipt generation, and points Puppeteer at the installed executable. Environment documentation identifies the non-persistent pickup Redis requirement. The relay scheduler polls notification jobs every 15 seconds. The checked-in deployment schedule invokes stale-trip reaping and pickup cleanup daily at 04:00 UTC. The worker processes at most 48 cleanup rows in groups of eight per invocation. A ten-minute stale threshold is not an effective ten-minute recovery time with a daily invocation. The deployed scheduler and dedicated private Redis configuration remain unverified. [Web image](../../Dockerfile), [relay image](../../server/Dockerfile), [environment](../../.env.example), [scheduled jobs](../../vercel.json), [Puppeteer configuration](https://pptr.dev/api/puppeteer.configuration) |

### Local qualification

| Layer | Result |
| --- | --- |
| Vitest and static checks | The complete Vitest run returned **773 passed, five failed, zero skipped**. The failing assertions are the five previously recorded pickup policy decisions. The separately selected 72-test regression passed, including notification outcomes, activation contention and invalidation, relay limits, location order and route parity. The location guard selection with the final duplicate-fix assertion passed 16 of 16. The sets overlap. TypeScript and focused ESLint passed, and the host production build generated 229 static pages. |
| PostgreSQL 17 | Fresh canonical schema and repository baseline through migrations `20261218`–`20261230` passed. `PRODUCTION_SYNC.sql` applied twice to the upgraded clone. Trip end/heartbeat, notification recovery and historical boarding SQL suites all passed on both databases. Local roles verified service-only boarding access and denied direct access. The role fixtures model Supabase grants and do not verify deployed policies. |
| Final schema and roles | A fresh install through `20270102` passed trip end and heartbeat, notification recovery, archived boarding, and all four role visibility cases. The same role assertions passed after applying the updated `PRODUCTION_SYNC.sql`. The hosted-schema clone passed the equivalent migration and SQL checks. Hosted grants were separately checked through PostgreSQL and PostgREST. |
| Independent sessions and Redis | Eight PostgreSQL concurrency groups passed, including start/end/handover, concurrent reapers, boarding versus dismissal and trip end, competing dispatch decisions, bus configuration, reassignment and legacy notification claims. The independent GPS fixture passed registered ownership, paused-process fencing, end/reap/successor, Redis restart and device revocation. Private Redis checks passed command error isolation, capped queue, command timeout, concurrent mixed operations and recovery, targeted trip cleanup and bounded route traces. These forced failure modes were reproduced locally. The original two application 503s lacked sufficient telemetry to attribute them to a specific cause. |
| Authenticated end-to-end | Eight passed in the disposable Firebase Auth Emulator, PostgreSQL, PostgREST, Redis, Next.js and Node relay fixture. Three Chromium cases covered MapLibre marker motion and clearing, network reconnect, and the outgoing socket frame released after the successor marker rendered. Five authenticated HTTP and SQL cases covered pickup creation, idempotent retry, role and bus isolation, concurrent creation, cancellation and teardown. The previous checkpoint separately passed a real relay-process restart browser check and moderator/admin read-only dashboard smoke. Full staff and driver mutation journeys and student financial UI remain open. |
| Late authenticated checks | Six overlapping cases passed after applying the final trip access and notification migrations to the browser database. Five overlapping pickup cases passed after the legacy ACK and wait-response changes. They verified the authorized driver, rejection of a student or a driver assigned elsewhere, canonical idempotency, and committed state. |
| Provider | Eighteen sandbox and local receipt assertions passed. The run created and fetched a Razorpay test-mode order and exercised the receipt signature contract. Payment capture, provider-originated webhooks, refunds, and authenticated receipt retrieval remain open. No designated FCM sandbox device or recipient was available for a live handoff. Provider mocks and the local notification job tests cover internal outcome semantics. |
| Containerized relay | The revised standalone relay image built successfully. The final image returned readiness HTTP 200 and completed authenticated WSS through the checked-in NGINX configuration with an ephemeral TLS certificate. A source-mounted run of the same fix regained HTTP 200 readiness and WSS authentication after restarting the relay and Redis. The first image boot failed because the notification worker imported Next.js via the identity barrel, which the standalone relay image intentionally excludes. |
| Containerized web | The final web image built and its dependency health reported healthy against the isolated backend. The checked-in NGINX configuration forwarded web liveness with HTTP 200. Puppeteer rendered a PDF using the installed Chromium as the container user. On the combined fixture, both images regained readiness after restarting the relay and both Redis services. NGINX again upgraded to WSS and the relay authenticated the fixture connection. A prior attempt hit an Alpine package extraction I/O error, and a concurrent attempt stalled. The successful run built the images sequentially. |

### Fleet capacity

Stage 4 seeds 50 real demo driver identities, 500 assigned student identities and 50 buses. It uses a separate 30-second warm-up, 300-second measurement and socket recovery phase. GPS submission uses an independent bounded worker per driver. Student snapshots are staggered, and private pickup activity runs independently. A missed slot is counted and skipped. The report distinguishes canonical HTTP acceptance and raw student socket receipt, counts only acknowledged assigned subscribers, excludes connection snapshots from live frame measurements, and reports request timestamps and HTTP outcomes. The five-minute profile requires 5,000 GPS submissions, approximately 16.67 per second.

| Local development run | GPS accepted / submitted | Actual cadence | Expected / observed live deliveries | Missing / duplicate / wrong bus | GPS HTTP P50 / P95 / P99 | Student snapshot P50 / P95 / P99 |
| --- | ---: | ---: | ---: | ---: | --- | --- |
| 12:35 UTC artifact | 1,516 / 1,516 | 5.05/s | 15,160 / 15,160 | 0 / 0 / 0 | 7,131 / 16,337 / 18,849 ms | 8,986 / 16,114 / 23,334 ms |
| 17:41 UTC artifact | 4,261 / 4,261 | 14.20/s | 42,610 / 42,610 | 0 / 0 / 0 | 467 / 4,703 / 11,945 ms | 721 / 5,602 / 11,673 ms |

The first complete run missed 3,484 GPS slots. It completed 8,865 student snapshots, raised and acknowledged 50 pickups, and reconnected one driver and ten students. The original harness counted subscription snapshots as live deliveries and used a serial wave barrier. Those defects invalidate a direct comparison with the earlier 48-duplicate aggregate, which lacks individual packet data. Slow development samples attributed 23.5–23.6 seconds of selected 24.2–24.5-second request times to Next.js development processing. The result establishes neither production capacity nor a before-and-after speed improvement. The Next.js GPS ingress remains the supported authenticated path.

The repeat missed 739 GPS slots and recorded 122 student polls that failed to complete. Its successful snapshot count of 9,888 included ten recovery polls. The harness now excludes recovery samples from steady-state results and records transport error categories and elapsed time. It received all expected live frames, raised and acknowledged 50 pickups, and reconnected one driver and ten students in 180 ms. Driver submission to raw student socket receipt measured 426 / 4,623 / 11,898 ms at P50 / P95 / P99. A single mid-run database sample showed six idle PostgREST sessions. The sample cannot establish peak pool pressure. Transport timings from this single relay do not establish browser render or multi-node performance. [First report](../../reports/staging/2026-12-20T12-35-37/stage-4.report.json), [repeat report](../../reports/staging/2026-12-20T17-41-39/stage-4.report.json)

### Hosted Supabase upgrade

The requested migration used the database credentials already configured for project `fidjbujyzfprpcgsjozc`. The preflight authenticated over TLS with the Supabase CA. The recorded baseline was `20261023000000`. A schema-only copy of the hosted public schema was rehearsed in PostgreSQL 17 with disposable role and identity fixtures. This exposed two differences from the repository baseline. The hosted stop-dwell table retained a permissive policy alongside the scoped policy, and its legacy notification columns had no defaults. A newly inserted trip with a null claim flag could never enter notification handoff. [Trip access migration](../../supabase/migrations/20261231_trip_access_policy_parity.sql), [notification defaults migration](../../supabase/migrations/20270101_trip_notification_legacy_defaults.sql), [Supabase TLS guidance](https://supabase.com/docs/guides/platform/ssl-enforcement)

- Applied and recorded **20** migrations. The first 19 ran in one transaction and the separately rehearsed device-grant fix ran in a second transaction. Each reconfirmed zero active trips and raised pickups before applying. The hosted migration history contains 32 records and ends at `20270102`. The two previously unrecorded December 16 files now have distinct migration versions. Application services still require separate deployment.
- Hosted catalog checks verified canonical GPS, versioned snapshots, pickup cleanup, notification jobs, boarding history, provider claim defaults, and the intended grants. Hosted PostgREST denied anonymous trip, pickup, boarding and device-session reads. It allowed the service role to read canonical locations, notification jobs and device sessions, and denied direct reads of private boarding records. The service-only boarding RPC remained available. No end-user fixture accounts or test trips were created in the hosted database.
- On the hosted-schema clone, student reads stayed on the assigned bus, drivers saw their own trip and dwell history, dispatch-review pickups were hidden from drivers, and moderator and administrator reads followed the staff scope. Anonymous table access and direct authenticated pickup mutations were denied. The trip end, notification lease and boarding archive tests passed on the upgraded clone. [Role fixture](../../tests/live-integration/trip-role-boundaries.sql)

### Remaining release gates

- Qualify sustained GPS cadence and tail latency in a production-like staging runtime with designated test identities. Capture database operation and pool pressure, relay publication and backpressure, per-fix browser application, shared-address behavior and recovery under the actual proxy and Redis deployment.
- Complete the driver, dispatch, moderator and administrator mutation journeys, authenticated payment capture/refund/receipt and FCM handoff tests, and confirm the deployed maintenance schedule and private Redis readiness.
- Resolve the five retained pickup rules, the 10-minute reaper versus the 30-minute explicit and two-hour GPS expiry windows, boarding retention and authorized readers, live student transfers and rollback, field-approved route and stop definitions, and route trace retention and approval.

Simplification candidates include the advisory wait event alongside durable pickup actions, legacy GPS ingress and cache helpers retained for compatibility, route projection differences beyond the shared distance formula, raw and alias subscription listeners, and direct reads repeated by snapshot and dashboard polling. Revisit them after consumer inventory and equivalent recovery measurements.

## Final Phase 1 closure

Intake on December 21 found `main` at `c75519edb756655c8f687362c4427057f3984063`, with 166 porcelain entries, 98 paths in Git's tracked diff, 81 untracked paths, and no staged changes. The previous checkpoint's container images, Auth Emulator, isolated database and Redis fixtures, load artifacts and hosted migration evidence remained available.

### Operations and correctness

| Area | Implementation and evidence |
| --- | --- |
| Maintenance cadence | The existing relay can invoke the authenticated trip scope immediately and every 60 seconds. A process skips overlapping ticks. The daily route also handles abandoned application locks and device housekeeping. The ten-minute trip threshold and pickup expiry criteria remain intact. Relay configuration requires a reachable `TRIP_MAINTENANCE_ORIGIN` and the web worker's cron secret. The change requires the bounded maintenance migration before rollout. [Scheduler](../../server/trip-maintenance.ts), [route](../../src/app/api/cron/cleanup-stale-locks/route.ts), [migration](../../supabase/migrations/20270103_bounded_trip_maintenance.sql) |
| Bounded durable maintenance | A sweep claims at most 48 pickup cleanup rows in age order, expires at most 48 waiting flags and reaps at most 32 stale trips. Pickup work is acknowledged against its lease after both Redis operations succeed. An abandoned lease becomes eligible after two minutes. The cleanup worker runs eight jobs concurrently. The legacy reaper signature remains callable. [SQL fixture](../../tests/live-integration/trip-maintenance.sql), [independent workers](../../tests/live-integration/trip-maintenance-concurrency.mjs), [cleanup service](../../src/domains/gps/services/reconcile-pickup-cleanup.ts) |
| Effective reaping delay | The disposable relay invoked the signed maintenance endpoint without an operator request. PostgreSQL recorded `completed_stale` **34.62 seconds** after one synthetic trip became eligible. This is a single observed delay. Backlog, locks, failed requests and dependency downtime can extend it. Metrics cover reaping delay, last successful invocation, duration, selected/confirmed/retry counts and the oldest pickup cleanup. |
| Container health | The previous web image's Docker healthcheck used `localhost`, which selected IPv6 while Next.js bound IPv4. The updated Dockerfile and Compose relay probes use IPv4 loopback and the liveness endpoints. Dependency readiness remains a separate check. Compose no longer enables the browser sign-in fixture by default. [Web image](../../Dockerfile), [relay image](../../server/Dockerfile), [Compose](../../docker-compose.yml) |
| Pickup dispatch UI | The staff unblock action now shows authorization, application and network errors. The browser fixture exercises moderator approval and administrator unblock, plus driver boarding and an authorized archived lookup. [Dispatch panel](../../src/components/maps/DispatchReviewPanel.tsx), [workflow fixture](../../e2e/dispatch-pickup-review.spec.ts) |
| Telemetry access | The text metrics route trusted forwarded addresses and compared secret lengths before UTF-8 encoding. It now requires the configured scraper bearer secret or an authenticated administrator. The Prometheus Compose configuration already supplies the bearer credentials. Three tests cover credentialed scraping, anonymous denial and clean denial of a wrong-length encoded credential. [Metrics API](../../src/app/api/metrics/route.ts), [scraper configuration](../../prometheus/prometheus.yml) |
| Browser fixture credentials | The disposable sign-in pages now read their test token from a URL fragment and clear it before signing in. Browser test tokens stay out of HTTP request URLs. Compose requires explicit build-time opt-in for the fixture. [Fixture sign-in](../../src/app/e2e-signin/page.tsx) |
| Receipt ownership | The student download route accepted an enrollment match even when the payment stored a different Firebase owner. The immutable ledger UID now determines student self-service access, and payment status is checked after scope authorization. Historical payments without an owner UID remain available to authorized staff. [Receipt download](../../src/app/api/payment/receipt/%5BpaymentId%5D/route.ts) |
| Receipt schema parity | The canonical schema and sync script omitted the payment `purpose` column already present in hosted Supabase. The payment detail projection selected it, so receipt retrieval reported 404 for a committed payment on the fresh local database. Migration `20270104` adds the column idempotently. Fresh install, two sync runs, incremental repair and the local hosted-schema clone passed. [Migration](../../supabase/migrations/20270104_payment_purpose_schema_parity.sql) |
| Trip-start error responses | The registered driver assigned to another bus correctly failed preflight, but the route returned HTTP 500. Assignment denial now returns 403, request validation returns 400, known conflicts remain 409, and failed database preflight reads return 503. The browser suite submits the active device identity to the supported APIs and verifies the other bus retains its original trip. [Trip start](../../src/app/api/driver/initiate-trip/route.ts), [authorization fixture](../../e2e/driver-authorization.spec.ts) |

### Shared-address performance

The first shared-address diagnostic proved a relay bottleneck. All 500 student sockets opened, but zero assigned location subscriptions had been acknowledged when measurement began. The relay counted 450 shared-IP blocks during the measurement window. The GPS endpoint received the same 334 requests before and after the correction because its Firebase-authenticated HTTP path is separate from the relay's post-authentication message limits.

The relay now limits handshakes and verified subscription/presence/heartbeat control traffic independently. The control budget accounts for up to 2,100 normal initial control frames from the 550 identities and a 550-frame heartbeat burst in the same window. Other message classes retain the original coarse IP budget. Every non-server session still has a 200-message user limit and 60-message socket limit per ten seconds. The proxy still needs the exact configured relay-facing trusted IP for header attribution. [Limiter](../../server/rate-limiter.ts), [budget regression](../../server/rate-limiter.test.ts)

| 50-bus shared-address diagnostic | Students acknowledged | GPS accepted / submitted | Student polls completed | Live frames observed / expected | Steady relay limit blocks |
| --- | ---: | ---: | ---: | ---: | ---: |
| Before, 20 seconds | 0 / 500 | 334 / 334 | 667 | 0 / 0 | 450 |
| After, 20 seconds | 500 / 500 | 334 / 334 | 667 | 3,340 / 3,340 | 0 |

Both diagnostic runs used a 10-second warm-up and the same local Auth Emulator topology. The second had zero missing, duplicate or wrong-bus deliveries. These short runs measure the subscription fix and leave production capacity unqualified. [Before report](../../reports/staging/2026-12-21T00-20-35/stage-4.report.json), [after report](../../reports/staging/2026-12-21T00-22-31/stage-4.report.json)

The full 300-second shared-address development run achieved **5,000 of 5,000 scheduled fixes**, or **16.67/sec**, after a 30-second warm-up. It correlated all **50,000 live deliveries** with no omissions, duplicates or wrong-bus frames. All **10,000** steady student polls and 50 pickup raises and acknowledgements completed. The recovery sample reconnected one driver and ten students in 132 ms.

| Full development run measurement | P50 | P95 | P99 |
| --- | ---: | ---: | ---: |
| GPS HTTP round trip | 24 ms | 38 ms | 52 ms |
| Driver submission to raw student socket receipt | 26 ms | 39 ms | 54 ms |
| Student snapshot round trip | 14 ms | 25 ms | 36 ms |
| Generator scheduling drift | 6.49 ms | 14.16 ms | 15.24 ms |

The generator's event-loop delay P99 was 34.93 ms. A mid-run sample showed six idle PostgREST sessions. Relay metrics recorded 9.828 CPU seconds during the window, and sample histograms captured the current-fix check and local fan-out. These are steady local measurements without peak database pool, application scrape or load-wide marker-render evidence. The prior 122 poll failures were not reproduced, and their original transport causes remain unconfirmed. [Full report](../../reports/staging/2026-12-21T00-28-17/stage-4.report.json)

A second 300-second development run bound WebSocket traffic to 50 distinct loopback source addresses, one per bus. All 500 location subscriptions were acknowledged. The run again submitted and accepted all 5,000 GPS fixes at 16.67/sec, delivered all 50,000 expected frames, completed all 10,000 student polls, and raised and acknowledged 50 pickups. It recorded zero missed slots, missing frames, duplicates, wrong-bus frames and transport errors. One driver and ten student connections recovered in 155 ms. The earlier attempt had obsolete mapped Redis ports after the container restart and left 50 disposable trips active. Its results are invalid for qualification. The refreshed run used the current port mappings and all 50 trips cleaned up. [Independent-address report](../../reports/staging/2026-12-21T00-54-54/stage-4.report.json), [discarded fixture run](../../reports/staging/2026-12-21T00-46-17/stage-4.report.json)

| Independent-address development run | P50 | P95 | P99 |
| --- | ---: | ---: | ---: |
| GPS HTTP round trip | 40 ms | 708 ms | 1,769 ms |
| Driver submission to raw student socket receipt | 41 ms | 670 ms | 1,736 ms |
| Student snapshot round trip | 24 ms | 614 ms | 1,682 ms |
| Generator scheduling drift | 4.44 ms | 14.09 ms | 15.79 ms |

The refreshed run collected authorized app and relay scrapes. Representative totals across 305 GPS samples were 2.02 seconds for auth, 2.32 seconds for trip and device lookup, 3.35 seconds for durable acceptance, 2.00 seconds for pickup automation, 1.28 seconds for relay current-fix checks, and 0.10 seconds for local fan-out. The app used 178.19 CPU seconds and the relay used 12.48 CPU seconds over the window. Generator event-loop delay P99 was 34.64 ms. Fifteen pressure samples observed six PostgREST connections, up to two active queries, zero sampled lock waits and a 3.65 ms maximum sampled active query age. Sampled ordinary and private Redis rates peaked at 155 and 49 commands/sec. The highest sampled web and relay resident memory was 599 MB and 131 MB. These samples cover part of the window and do not establish database pool wait or peak concurrency. The metrics registry exports bounded sample sums and counts without Prometheus buckets. Per-stage percentiles, GC pressure, and the cause of the slower tail in the independent-address run remain unverified.

Provisional engineering budgets for staging are P95 GPS acceptance under 750 ms, raw location receipt and student snapshot under 1 second, and P99 GPS-to-socket latency within the 3-second update interval. Proposed browser application is within 250 ms of receipt in a foreground tab, authorized reconnection within 5 seconds after transport recovery, and pickup operations within 2 seconds at P95. University approval and representative staging evidence are pending.

The harness records scheduling drift and correlates accepted HTTP requests with the server request ID. It now treats failures reading HTTP bodies as incomplete requests. GPS service timing samples Firebase verification, role and driver lookup, ownership/device lookup, Redis admission, durable acceptance, conditional heartbeat, pickup automation, optional trace capture and relay publication. The relay times its current-fix check and local fan-out on the same sampled request. Metric labels contain stage names only, and routine accepted GPS logging omits coordinates. The current PostgreSQL ownership and Next.js ingress remain authoritative. [GPS timing](../../src/lib/observability/gps-timing.ts), [load generator](../../scripts/staging/orchestrator.ts)

The production-built web image returned HTTP 401 for a real disposable Auth Emulator identity. The configured production runtime requires a signed token from a Firebase project, and the available emulator credentials are for local non-production processes. No dedicated signed-token test project or hosted deployment origin was identified. The requested three authenticated production-image runs remain blocked by this fixture gap. Container readiness and the emulator-backed diagnostics provide separate evidence. [Firebase Auth Emulator token behavior](https://firebase.google.com/docs/emulator-suite/connect_auth#id_tokens)

### Hosted schema and compatibility

The hosted connection was read-only during this checkpoint. Hosted history still contained 32 records and ended at `20270102`. The 20 December/January migration records matched the repository SQL exactly after normalizing line endings and transaction delimiters. The earlier records use a different version format and the repository is not a complete copy of the old hosted ledger. The December 20 UTC migration logs show that the January-looking versions were ordered migration identifiers used by the earlier patch. The hosted server does not track transaction commit timestamps. The active deployment's application revision could not be established from the configured environment. The hosted migration sequence retains the earlier trip RPC signatures, and the new maintenance RPC remains local. The earlier authenticated schema-only snapshot already contained the payment `purpose` column, so `20270104` was also verified on the local clone with the column present. Device and pickup privilege changes require supported HTTP clients that use the existing authenticated server routes.

### Simplification dispositions

| Candidate | Disposition and reason |
| --- | --- |
| Advisory wait versus pickup | **COMPATIBILITY REQUIRED.** The driver page sends advisory responses and the student page displays them. Durable pickup is the source of truth for boarding and dismissal. Keep the scoped advisory event until callers can migrate together. [Driver](../../src/app/driver/live-tracking/page.tsx), [student](../../src/app/student/track-bus/page.tsx) |
| Legacy GPS and ACK paths | **COMPATIBILITY REQUIRED.** The previous ACK handler now delegates to canonical pickup. The Next.js driver endpoint still owns HTTP authorization. Reject legacy socket GPS frames and retain the service-call compatibility signatures pending consumer inventory. [GPS route](../../src/app/api/location/update/route.ts), [legacy ACK](../../src/app/api/ack-waiting/route.ts) |
| Route projection | **KEEP** the shared Haversine function. **DEFER** merging the projection adapters until parity is established on approved outbound and return traces. [Geometry](../../src/lib/maps/geodesy.ts) |
| Subscription aliases and no-op bridge | **KEEP** socket-level alias deduplication and canonical snapshot recovery. **REMOVE** the unused cross-node broadcast no-op and its unused initialization callbacks. Compose supports one relay, while Redis still carries authorization and assignment invalidations across processes. Registrations now survive Redis being unavailable when the relay starts. **DEFER** alias removal until mobile and relay regressions cover the affected subscriptions. [Relay](../../server/websocket-server.ts), [Redis listener](../../server/redis-broadcast.ts) |
| Snapshot and dashboard polling | **KEEP** the coherent trip snapshot. **DEFER** trimming dashboard and dispatch reads until per-route latency and response measurements identify redundant work. [Snapshot service](../../src/lib/services/trip-snapshot-cache.ts), [fleet API](../../src/app/api/fleet/live-status/route.ts) |
| Redis clients and persistence | **KEEP** one bounded private Redis client for pickup and optional route traces, separate from ordinary Redis and its pub/sub sockets. **MERGE** duplicate expiry cleanup into the durable queue for expired flags. The legacy cache and private point are both acknowledged by the leased job. [Private client](../../src/domains/gps/services/pickup-runtime.ts), [queue worker](../../src/domains/gps/services/reconcile-pickup-cleanup.ts) |
| Notifications | **KEEP** the durable event identity, preparation lease and previous claim fence during rollout. Provider-confirmed outcomes and actual client delivery remain distinct. [Worker](../../src/domains/trip/services/trip-notification.service.ts) |
| Ownership reads and package footprint | **KEEP** the in-transaction canonical fix check and relay current-fix read. They protect separate race boundaries. **DEFER** unverified dependency removals. This checkpoint added no runtime dependency or process. [GPS pipeline](../../src/domains/gps/services/gps-pipeline.service.ts), [relay router](../../server/socket-router.ts) |

### Final verification and open coverage

| Boundary | Verified on disposable infrastructure | Open coverage |
| --- | --- | --- |
| Database and authorization | Fresh canonical schema, two successive production-sync runs, and incremental upgrade on the hosted-schema clone. SQL regressions covered scoped role reads, direct-write grants, notifications, boarding history, reaping and heartbeat. The two-worker cleanup fixture claimed 72 jobs in disjoint batches of 48 and 24, verified lease recovery and rejected a superseded acknowledgement. The GPS fixture passed registered start and rollback, canonical acceptance fencing, Redis restart, reaping, revocation and pickup authority. | Deployed application/schema compatibility and a live staging role matrix with signed tokens. |
| Redis and container recovery | Private Redis passed command error and reply isolation, queue caps, classified timeout and mixed-operation recovery. The built web and relay images reached Docker health and dependency readiness. Checked-in NGINX forwarded HTTP liveness and authenticated WSS over TLS. The web image rendered a PDF using installed Chromium, and the signed maintenance route returned HTTP 200. Two requests to the refreshed development fixture reaped 32 and 18 stale synthetic trips, including runtime cleanup, with zero remaining. Restarting both disposable Redis services and the relay restored readiness and authenticated WSS. A separate cold-start check reported live HTTP 200 and readiness 503 until Redis appeared. The final relay waits for every required subscription acknowledgement, and a disposable Redis test confirmed recovery after two consecutive subscriber disconnects. | Staging maintenance cadence after rollout, varied-duration provider/dependency outages, and slow-client behavior and frontend convergence under sustained staging fleet load. The supported Compose topology has one relay. |
| Student | Chromium showed a moving MapLibre marker, marker recovery on reconnect, and rejection of delayed outgoing-trip packets. Authenticated waiting-flag cases covered idempotency, missing trip, cross-bus denial, concurrent requests, cancellation and cleanup. | Full payment, receipt and notification journeys. |
| Driver | Authenticated API evidence covers start, GPS, acknowledgement, block, boarding and trip end. PostgreSQL verified device ownership and revocation and the committed archived boarding outcome. | Complete driver UI interactions across device replacement, outages, dismissal and repeated termination. |
| Dispatch and moderator | The moderator completed a held-pickup approval in the fleet browser. The student was denied the staff route. The decision and actor were verified in the database. A prior independent-transaction test covered competing reviewers. | Full dispatch dismissal and audit/history UI, stale-state reconciliation, and a four-role staging workflow. |
| Administrator | The administrator cleared a driver-created block in the fleet browser. The database recorded the actor and outcome. The previous admin dashboard smoke and SQL configuration contention test provide separate evidence. | Full admin CRUD, bulk assignment/transfer and rollback, payments configuration and audit UI. |
| Payment and receipt | Earlier test-mode order creation and fetch plus 18 sandbox/local assertions. The revised local replay fixture passed eight assertions covering five concurrent in-process callbacks, one durable completed row and a late retry. The old fixture omitted the academic session and claimed deletion of an immutable ledger entry. The corrected test verifies identity cleanup and keeps the synthetic ledger record in the disposable database. Chromium in the web image rendered a disposable PDF. The authenticated development API separately served a completed owner's PDF, denied another student and a pending receipt, and returned the same stored document signature after web restart. [Replay fixture](../../tests/live-integration/06-payment-idempotency.spec.ts) | Provider-confirmed capture, provider-originated webhook and full UI reconciliation. |
| Refund and FCM | Twenty-one local PostgreSQL financial checks passed, including immutable values, anonymous refund denial, partial and full refunds, repeat identity, over-refund denial and a competing refund race. Notification outcome/lease tests exercise internal transitions. [Database fixture](../../tests/live-integration/07-native-postgres-payments.spec.ts) | Provider-confirmed sandbox refund and designated FCM test recipient or device. |

The fleet utilization dashboard has a separate measurement defect. Both the Next.js and relay exporters publish a fixed fleet size of 50, and the dashboard sums both series. This gauge cannot verify actual fleet utilization. It was excluded from capacity conclusions. Correcting it requires an authoritative fleet count and a dashboard query with one source for the denominator. [Web exporter](../../src/app/api/metrics/route.ts), [relay exporter](../../server/metrics-service.ts), [dashboard](../../grafana/dashboards/04-fleet-operations-dashboard.json)

The final Docker build also prerendered the Terms and Privacy error states with the placeholder Supabase credentials. The built fixture served HTTP 200 containing “Sync Failed” on both pages. The manifest logged the same build-time lookup failure and used defaults. This is an application release defect outside the trip and financial workflows. It requires a runtime config read or a build-time content source that works without runtime credentials. [Terms](../../src/app/(marketing)/terms-and-conditions/page.tsx), [Privacy](../../src/app/(marketing)/privacy-policy/page.tsx), [manifest](../../src/app/manifest.ts)

The final Vitest run completed in about 23 seconds and passed **786**, failed **five**, and skipped **zero**. The five failures are the retained pickup policy assertions. TypeScript, ESLint, both image builds and Git whitespace checking passed. The nine-case authenticated workflow run passed. Eight additional cases covered bus isolation, driver authorization and the integrated trip lifecycle. The broader suite initially used retired pickup GPS fields and left a disposable trip active after its first failed assertion. Updated tests use fresh GPS input, require the actual role rejection and check authoritative trip state. Three strengthened scope cases passed on rerun. Those repeats overlap the eight-case count.

### Open decisions and release status

The earlier university decision register remains open. The corridor/cross-track tolerance, behind and upstream thresholds, per-trip pickup quota and whether rejected attempts count against it account for the five red policy assertions. Boarding history still needs reader and retention approval. The ten-minute stale reaper, thirty-minute explicit expiry and two-hour GPS expiry need a unified policy decision. Live reassignment and rollback, field-approved route and stops, and optional trace collection and retention also remain open. The worktree remains uncommitted and unpushed. Migrations `20270103` and `20270104`, the application changes, and the maintenance schedule require separate rollout approval.

**QUALIFICATION BLOCKED.** Signed staging Firebase identities and the corresponding production-built workload environment are required for the three comparable fleet runs. Provider receipt, refund and FCM evidence and the identified role and policy coverage remain open.

## 2026-12-21 — Final alpha closure checkpoint

### Retained evidence

The preceding checkpoint remains the evidence for canonical PostgreSQL ownership, device registration and revocation, fenced GPS acceptance, relay authority and browser ordering, private pickup Redis, bounded maintenance, and notification leases. The prior disposable database and concurrency runs, 17 authenticated checks, production-container component checks, and two development fleet measurements retain their original scope. The working branch is `main` at `c75519e` with a substantial existing working diff, including the earlier release work.

### Corrections

| Defect and consequence | Correction and evidence | Remaining limit |
| --- | --- | --- |
| Two exporters published fixed fleet counts and Grafana added both. Operators could see incorrect utilization. | The web scraper reads counts from a single PostgreSQL snapshot via `20270105`. Registered inventory includes inactive and maintenance buses. Operational inventory is the subset with active inventory status. The numerator counts operational buses whose exact trip pointer owns an unexpired active trip. The exporter coalesces refreshes for 30 seconds, exposes sample age, and omits counts after a failed refresh. Grafana divides by operational inventory and requires a fresh sample from a healthy web scrape. A zero operational fleet has no utilization percentage. SQL and HTTP regressions cover inventory, expiry, removals, grants and scraper behavior. [Migration](../../supabase/migrations/20270105_fleet_utilization_counts.sql), [scraper tests](../../src/app/api/metrics/route.test.ts), [SQL test](../../tests/live-integration/fleet-utilization.sql), [dashboard](../../grafana/dashboards/04-fleet-operations-dashboard.json) | Confirm staging scrapes and time-series continuity after deployment. |
| Legal pages prerendered with build credentials and could serve a permanent error page. The manifest queried the database for branding and advertised a mismatched image type or size. | Terms and Privacy now read managed content at request time. Missing content displays explicit unavailability and can recover on reload. The manifest uses repository app branding and existing correctly sized PNGs. The production container rendered synthetic records for both documents and served a valid manifest with retrievable images. [Terms](../../src/app/(marketing)/terms-and-conditions/page.tsx), [Privacy](../../src/app/(marketing)/privacy-policy/page.tsx), [manifest](../../src/app/manifest.ts) | The hosted read-only settings lookup returned zero Terms or Privacy records. Archived copies in the repository have no verified university approval. Approved text and effective dates remain required. |
| Start retries could replay a mutation after an interrupted response. End required the UI to receive the original response to clear its state. The list could display another driver's buses or an empty list during an outage. | Both start screens share a one-attempt request followed by authoritative reconciliation of an uncertain result. A recovered start must match bus, shift and device. Pending click guards prevent concurrent submissions in the same view. End sends the exact device and trip and checks current state after response loss. The bus list applies the existing assignment rules and reports dependencies as unavailable. The registered acquisition returns its committed generation through the start API using `20270106`. [Client](../../src/lib/driver-trip-client.ts), [browser case](../../e2e/driver-trip-browser.spec.ts), [generation migration](../../supabase/migrations/20270106_registered_start_generation.sql) | Authentic production-built browser interactions and all competing-device, termination and handover cases remain release gates. |
| The incident runbook advised manual Redis operations based on a retired trip-lock contract. | The runbook uses authenticated snapshot and exact-trip checks and gives operators instructions for maintenance outages, backup, rehearsed rollback and participant support. [Runbook](../05-operations-and-observability/02-incident-runbooks.md) | The university must assign the pilot and support owners and rehearse the rollback on the designated environment. |
| The optional SQL sync script referenced a notification deletion column absent in the hosted-schema clone. | The sync script now creates the canonical compatibility column before applying the existing notification read policy. The ordered incremental upgrade passed independently of the sync script. [Sync script](../../supabase/PRODUCTION_SYNC.sql) | Hosted rollout uses the approved incremental migrations. |

### Workflow evidence and remaining coverage

| Journey | Browser | HTTP and PostgreSQL | Coverage still due |
| --- | --- | --- | --- |
| Driver sign-in and device | Chromium restored a disposable Firebase user and displayed the driver's trip controls. | Device registration succeeded and the committed session ID matched the submitted start device. The initial fixture attempt hit an expired PostgREST credential, which was refreshed locally. | Signed staging sign-in through the regular login UI, token refresh and authenticated competing-device recovery. |
| Start and end | Chromium activated the real start and end controls and recovered from interrupted responses. It refreshed the tracking page with the trip active and returned to the start screen after end. | One start request and one end request reached the application. PostgreSQL verified the exact trip and device, the API generation matched the committed generation, and no active trip remained. | Full production browser matrix and a complete four-role lifecycle. |
| GPS and student display | The local integrated test passed with 12 correlated driver-to-student deliveries and 12 MapLibre marker target positions, continued after reconnect and cleared the marker at end. The earlier successor fencing test provides separate evidence. | Authenticated HTTP sent 32 GPS updates in that run and the late fix after trip end was rejected. | Driver device permission, background and resume cases, and receipt-to-marker latency at load. |
| Pickup and boarding | Prior student pickup and moderator held-request surfaces. | Prior authenticated acknowledgements, cancellation and committed archived boarding. | Full browser boarding, dismissal, expiry and private Redis failure workflows and the open pickup rules. |
| Dispatch and administration | The disposable moderator approval and administrator block removal passed again through their fleet screens. | Database evidence identifies the actor and committed outcome. | Dispatch dismissal and history UI, admin inventory and route mutations, assignments, bulk transfer and rollback, and financial configuration. |
| Payment and receipt | No provider-confirmed browser journey. | Prior local concurrency fixture, immutable financial records, authenticated owner PDF, cross-student denial and receipt integrity after restart. | Provider-originated webhook, capture, refund, and student and staff UI reconciliation. |
| Notification | No designated device receipt. | Prior local multicast mocks and durable notification lease, cleanup and outcome accounting. | Approved recipient, real FCM acceptance and actual delivery where observable. |

### Production fleet qualification

Primary shared-address repetitions 1, 2 and 3 have no measurements. There was no approved signed Firebase staging identity set and target for the built services. The production evidence in this checkpoint is limited to component checks. An independent-address production control also has no measurements.

| Prior development run | GPS accepted | Live frames | Polls | Pickups raised and acknowledged | GPS HTTP P50/P95/P99 | Raw socket P50/P95/P99 | Snapshot P50/P95/P99 |
| --- | ---: | ---: | ---: | ---: | --- | --- | --- |
| Shared address | 5,000/5,000 | 50,000/50,000 | 10,000/10,000 | 50/50 | 24/38/52 ms | 26/39/54 ms | 14/25/36 ms |
| Independent addresses | 5,000/5,000 | 50,000/50,000 | 10,000/10,000 | 50/50 | 40/708/1,769 ms | 41/670/1,736 ms | 24/614/1,682 ms |

Both earlier runs sustained 16.67 GPS submissions per second and reported zero missing, duplicate and wrong-bus live frames. Their CPU, memory and relay recovery evidence is limited to the original samples above. Browser application times and full resource pressure under the intended production proxy remain open.

### Payments and notifications

Prior evidence covers sandbox order creation and fetch, disposable payment persistence, local callback replay and receipt access, and local atomic refund accounting. Provider-confirmed capture, provider-originated webhook, provider-confirmed refund, FCM handoff acceptance and recipient receipt remain unverified. Qualification requires designated payment test-mode credentials and webhook delivery, plus an approved staging notification recipient, or written scope approval with both frontend and backend enforcement of the exclusions.

### Hosted schema and operations

Read-only TLS inspection verified the hosted migration head at `20270102`, canonical location, notifications and boarding relations, and enabled RLS on key trip, pickup, identity and device tables. The active hosted application revision remains unknown. There were no hosted writes or deployments in this checkpoint.

Rehearse `20270103` bounded maintenance, `20270104` receipt purpose parity, `20270105` fleet counts and `20270106` acquisition generation in that order against a clone. Check compatibility with the currently deployed app and the rollback pair on the upgraded schema. After backup and separately approved staging migration, deploy the web and relay together, verify exact digests, readiness, 60-second maintenance scheduling, scoped WSS and the four-role smoke. Keep additive schema changes during application rollback unless an approved restore procedure is required.

Vitest passed 790 and failed the same five pickup policy assertions, with zero skipped. TypeScript, scoped ESLint and whitespace checks passed. Promtool confirmed 50% for three out of six operational buses, 100% for one out of one, 0% for an idle operational fleet, and no sample for zero operational inventory, a stale observation or a down scrape. The test includes an unrelated relay series. The final fresh schema passed role, fleet and maintenance SQL checks. The hosted-schema clone replayed the complete ordered incremental sequence through `20270106`. Local SQL role checks cover student and driver visibility, staff reads and direct device and pickup privileges. Production checks cover health, legal content rendering from a fixture, manifest assets, protected web metrics and denial of the test sign-in route. Signed staging RBAC, webhook and WSS checks, proxy behavior at campus NAT load and sustained operational recovery remain open. No runtime dependencies or new services were added.

The fresh schema passed two sync repetitions. The upgraded clone also passed two sync repetitions after the notification-column correction and passed subsequent fleet and maintenance assertions. Synthetic authentication and role grants used for the fresh-schema test model Supabase defaults. The hosted metadata inspection was read-only.

The two latest production builds used web image `sha256:7c4b247454248f5ec2fa6a97dd760b169a758cef05fc0be6970e54c287fb31e5` and relay image `sha256:6f3cacc7ea157ccd1a9b4d731c0c3d6872828a9e24b97b05f22392e5b2d4d5f5`. In the disposable local topology, the checked-in NGINX configuration passed TLS web liveness and relay readiness, and the internal service client authenticated over WSS using the fixture certificate. Two successive scheduled maintenance requests completed about 60 seconds apart. PostgreSQL/PostgREST and ordinary Redis were reachable and the private Redis confirmed AOF disabled and no save schedule. The web image rendered both synthetic documents and then rendered the unavailable state in a separate instance after the synthetic records were removed. Manifest image types and sizes matched the files served. The built artifact scan found zero occurrences of the previous error label, placeholder Supabase hostname or the synthetic Docker builder key body. Signed user WSS and deployed certificate trust remain staging checks. [Dashboard PromQL test](../../tests/live-integration/fleet-dashboard.mjs)

Firebase verifies client-issued ID tokens for the designated project. Provider webhook qualification requires delivery from Razorpay's test-mode environment. [Firebase ID token verification](https://firebase.google.com/docs/auth/admin/verify-id-tokens), [Firebase Auth Emulator documentation](https://firebase.google.com/docs/emulator-suite/connect_auth), [Razorpay webhook testing](https://razorpay.com/docs/webhooks/validate-test).

### Institutional decisions

| Required approval | Current behavior and consequence |
| --- | --- |
| Pickup corridor | Dynamic pickup from the `20261218` revision replaced the historical 120 m cross-track or 200 m stop rule. A student in a nearby parallel lane can enter the dynamic flow. Approve the acceptable stop/corridor rule or exclude roadside pickup server-side. |
| Passed bus | The former 150 m behind check remains a failing assertion. Approve whether a bus that already passed must reject the request or permit review and a later stop. |
| Upstream limit | The former 4 km upstream check remains a failing assertion. Approve the maximum distance or a dispatch-controlled alternative and define the student response. |
| Pickup quota | Current dynamic flow permits one active request and uses a 30-second cooldown. The earlier two-per-trip assertion remains red. Decide whether a student can request again after cancellation or dismissal. |
| Rejected attempts | Decide whether an attempt outside the corridor or too far from the bus counts toward any trip quota. Preserve the existing red assertion until an approved rule and tests agree. All five failing assertions are in [geofence validation](../../src/app/api/student/waiting-flag/__tests__/geofence-validation.test.ts). |
| Trip liveness | The ten-minute stale reaper, 30-minute explicit expiry and two-hour GPS expiry policies are separate. Decide how long a bus can be offline before dispatch takes over, when a driver can reopen safely, and whether each authoritative activity should extend expiry. |
| Boarding retention and access | Approve the retention period, exact authorized readers, and dispute and operational-report uses for the minimal boarding outcome. Private pickup coordinates remain ephemeral. |
| Student transfer and field routes | Decide whether a live reassignment takes effect immediately or on the next trip, who may override, how the pickup resolves and what rollback does. Provide the pilot routes and stops approved by field staff. Any optional route trace requires approval for scope and retention. |
| Legal and pilot scope | Supply approved Terms and Privacy content, payment and notification scope, the pilot cohort, operator, support contact, release target and rollback owner. |

### Simplification disposition

Compatibility required for advisory wait events and legacy GPS/ACK callers. Keep the shared Haversine helper, socket alias deduplication, coherent trip snapshots, bounded private Redis client, separate command and pub/sub sockets, durable notification identity and lease, and both canonical GPS and relay authority checks. Keep the merged durable expiry cleanup. Defer the projection merge and dashboard query trimming until real route parity and query measurements exist. The unused cross-node data broadcast is already absent. The Redis role and assignment invalidation listeners remain in use. The fixed duplicate fleet count was removed and its only Grafana consumer now uses the authoritative series.

### Release decision

**QUALIFICATION BLOCKED.** Required external inputs are a designated alpha staging target with a signed Firebase identity set for 50 drivers, 500 students and the necessary staff, the active deployment revision and rollback target, approved Terms and Privacy text, provider test access or approved enforced exclusions, and the institutional policy decisions above. The three production fleet runs and full production workflow qualification remain outstanding. The working changes have not been released, pushed or committed for release.

## 2026-12-21 — Domain 05 incident operations validation

[Current SRE-01 through SRE-06 runbook](../05-operations-and-observability/02-incident-runbooks.md)

### Source-of-truth inventory

| Runbook claim reviewed | Actual implementation | Verified status | Correction |
| --- | --- | --- | --- |
| Incident declaration automatically pages named channels or leaders | The tracker accepts severity from its caller, keeps process-local active/history state and emits a structured log. The admin/moderator API is read-only. | External paging unsupported. P0–P3 impact classification and the manual escalation payload passed locally. | Removed fictional channels and paging flags. Record P0–P3 impact and escalation separately. The 5/15/60/480 minute acknowledgement and 15/30/60/480 minute update targets are proposals. There is no approved containment or recovery target. Assign the commander, acknowledgement, next update and closure in the institutional incident record. |
| Alert severity automatically establishes operational P0/P1 | Alertmanager routes Prometheus labels to a webhook which persists targeted in-app administrator notifications. Both built-in severity routes use the same receiver path. The in-app receiver can return HTTP 200 without delivery and its receiver labels are independent of incident severity. | A disposable Alertmanager warning produced one PostgreSQL notification for a synthetic admin. Missing authorization was denied. A staffed external channel, operator acknowledgement and production end-recipient delivery remain unverified. | Verify actual notification persistence/visibility and escalate manually through the university-designated channel. |
| Trip conflict or old marker should be cleared manually | Current state is the exact PostgreSQL trip, bus pointer, generation, device binding and ephemeral accepted fix. Scoped maintenance reaps eligible records and frontends reconcile snapshots. | Old history and manual cache eviction instructions obsolete. Exact diagnostic query, interrupted-response browser test and stale predecessor regression verified. | Use the authenticated fleet snapshot, approved exact-trip driver actions, bounded cleanup and dispatch fallback. |
| Start Redis with persistence/eviction flags and restart an assumed systemd unit | Ordinary Compose `redis` is separate from private Redis supplied through `PICKUP_REDIS_URL`. Relay service is `ws1`; no systemd unit or private service name is declared. | Old advice unsafe/unsupported. Private recovery, Redis configuration and Compose service discovery verified locally. | Diagnose separately and use the approved deployment control plane. Preserve non-persistence and no eviction of private points. |
| Confirm a payment or refund by editing SQL or manually activating a pass | Signed webhook, scoped owner recovery and admin review transitions exist. The cron sweep is cross-record and scheduled in Vercel config. Admin refund confirmation records a provider outcome. | Previous ad hoc instructions unsupported. Local mock and immutable ledger evidence retained. Provider test delivery still blocked. | Match provider and ledger identity, amount and academic context. Use existing authorized, audited actions and verify receipt entitlement. |
| Terminate all sessions older than 30 seconds and assume port 6543 | The app talks to Supabase/PostgREST over HTTP. PostgreSQL provides session, wait and blocker statistics. Actual hosted pool details remain deployment-specific. | Bulk termination unsafe. Diagnostic SQL verified on PostgreSQL 17 with a real disposable blocker. | Identify exact request and owner, then use scoped approved cancellation or separately approved termination. |
| Sentinel drains ingress and blocks writes for a timed duration | GET is public status and POST is admin-gated. The advisory manager stores local memory/files; no server write guard, shared enforcement, expiry, rollback coordination or NGINX integration consumes it. | Partially implemented advisory status. System-wide maintenance unsupported. | Document approved deployment traffic isolation and separate internal writers. Keep bounded trip maintenance distinct from a maintenance window. |

### Disposable exercises and outstanding operations

| Exercise | Evidence | Remaining qualification |
| --- | --- | --- |
| Stranded trip | Chromium passed committed start/end response interruption, device and generation matching and final cleanup. | Signed staging identity, approved dispatch fallback and exact field coverage. |
| Redis | The private Redis fixture passed bounded timeout, queue cap and reconnect. Disposable Redis restart testing passed canonical GPS/ownership fencing, reaping, revocation and pickup authority. Private configuration reported no AOF, no save schedule and `noeviction`. | Confirm ownership and deployment mechanism for private Redis on the intended target, then exercise real production-topology dependency loss. |
| Stale marker | Chromium passed rejection of delayed predecessor frames after a successor came online. The documented trip diagnostic ran on disposable PostgreSQL. Prior browser and relay reconnect coverage remains in the preceding checkpoint. | Field device loss/resume and signed production workload checks on the actual target. |
| Delayed capture | Tabletop decision reviewed against provider IDs, owner and order binding, signed webhook, recovery and reconciliation route. Existing mocked reconciliation regressions covered duplicate handling and pending entitlements. | Authorized Razorpay test-mode capture, authentic webhook delay/redelivery, refund and receipt. |
| Database pressure | Read-only queries identified a real disposable advisory-lock waiter and exact blocker by application and PID/backend-start. Both disappeared after the fixture transactions rolled back. No backend was terminated. | Confirm hosted pool endpoint/dashboard and operational owner. |
| Emergency maintenance | Local maintenance manager transitions passed. Current Compose service inventory and NGINX config validated; separate proxy and internal web returned HTTP 200 in the disposable stack. Reviewed the isolation/reopen sequence as a tabletop. | Live stop/reopen and complete writer-quiescence drill in an approved environment. The local sentinel does not qualify this path. |

The security review compared the existing role/RLS, pickup and historical boarding access, trip and device fencing, receipt scopes, provider signature verification, Redis and WebSocket trust boundaries, monitoring credentials and cron authorization. Earlier authenticated and disposable database evidence remains at its original scope. No authentication bypass, force-end operation, Redis key override or financial write shortcut was added.

### Administrator inventory correction

The add and edit forms advertised driver and color mutations that the inventory APIs did not persist. A status-only edit also omitted status from the change summary, and the fleet mapper dropped shift on read and write. Inventory forms now link to the existing guarded Driver Assignment workflow, omit unsupported color editing, initialize the add form after auth/data load, and show status changes in confirmation. Bus creation persists the selected route, shift and per-shift loads through the fleet mapper. Edit initializes from persisted fields without clearing its required route during initialization.

The disposable [admin browser regression](../../e2e/admin-bus-inventory.spec.ts) verified the real add form, committed route/capacity/shift with no assigned driver, API read-back and a confirmed status-only transition to Maintenance. It removed the synthetic records afterwards. Driver reassignment itself, bulk and individual student transfers, rollback, fee configuration, operational overrides and audit visibility still require an end-to-end pass.

### Regression and working tree

The full Vitest result remains **797 passed, five failed, zero skipped** after the seven new incident tests. The red assertions are the five unchanged pickup policy cases. TypeScript, scoped ESLint, whitespace, production Compose config and disposable NGINX syntax checks passed. The two targeted Chromium trip tests and the administrator inventory test passed on the disposable Auth Emulator stack. Local provider simulation covered the delayed-capture response decision. It did not generate a Razorpay test event. The production-image and signed-workload status remains at the preceding checkpoint because no deployment topology or credential was changed here.

This checkpoint changes the incident runbook and ledger, the incident framework and tests, the admin bus add/edit forms, bus create handler and PostgreSQL fleet mapper, and adds the administrator inventory browser test. The rest of the existing worktree was preserved.

### Release decision

**QUALIFICATION BLOCKED — EXTERNAL OR INSTITUTIONAL INPUT REQUIRED.** The remaining staging access includes a designated production-built target, signed Firebase project identities for 50 drivers, 500 students and staff, and three comparable shared-address fleet runs. Supply the running revision and rehearsed rollback pair, and approved Terms and Privacy text with effective dates. Razorpay test-mode key configuration is present and the prior checkpoint covered order creation and fetch. Capture, webhook delivery, refund and receipt now need the authorized sandbox checkout, reachable staging webhook and provider verification. FCM needs an approved project and test recipient. Alternative exclusions require university approval and frontend/backend enforcement. University decisions remain due for the five pickup assertions, trip liveness/expiry, boarding retention and allowed history readers, live transfers and rollback, pilot routes and stops, and optional trace collection and retention. Confirm the pilot owner, dispatch lead, technical on-call and backup, commander and emergency contact, support process and hours, pilot window, bus cohort and rollback owner. Full administrator reassignment, bulk operations, rollback, fees, overrides and audit workflows require further qualification.

Branch `main`, HEAD `c75519e`. Final Git status shows 133 modified tracked paths, two deleted tracked paths, 87 untracked entries and no staged changes. Existing working-tree changes were retained. No migrations were applied to hosted Supabase and no changes were committed, pushed or deployed. Hosted migration head `20270102` is carried from the prior read-only checkpoint.

## 2026-12-21 — Full-application acceptance and trip freeze review

### Traceability and role acceptance

| Domain / action | Browser surface and API | Authority and downstream result | Existing verified evidence | Remaining acceptance |
| --- | --- | --- | --- | --- |
| Driver session and trip start | Driver start and live tracking, `driver/device-session`, `driver/initiate-trip`, `driver/check-active-trip` | Driver profile and registered device, `acquire_registered_trip_lock`, `active_trips` and owner generation. Start informs relay and prepares distinct notification work. | Driver browser test confirms start despite lost response, database trip/device identity and generation. | Approved signed-user environment, device replacement and full mobile background workflow. |
| Driver GPS and student tracking | Driver live tracking, `location/update`, student Track Bus and `student/trip-status` | PostgreSQL accepted fix scoped to active trip, plus Redis admission and relay authority checks. Student marker is fed by authorized live frames and snapshots. | Local integrated and successor browser cases confirm movement and reject delayed predecessor data. PostgreSQL/Redis fixture previously verified reboot and ownership fencing. | Field routes in both directions, permission revocation/suspension and load in production-built staging. |
| Student pickup, driver actions | Student waiting flag, driver cockpit and `driver/ack-flag`, `driver/mark-boarded`, dismissal and block APIs | `waiting_flags`, private Redis point, transactional pickup changes, queued cleanup and boarding history. Events carry metadata and propagate committed changes. | Prior authenticated creation, cancellation, role separation, boarding and archival tests. Fresh SQL repeated boarding archive and role checks. | Full browser failure matrix, five policy assertions, and confirmed privacy and history controls on deployment. |
| Moderator and dispatch | Moderator fleet map, dispatch pickup review API and fleet snapshot | Held pickup action commits through PostgreSQL and records the acting moderator. Snapshot and relay reconcile source state. | Prior browser approval, denial to students, actor audit and dispatcher visibility. | Dispatch dismissal, failed review and conflict presentation, manual support fallback and field freshness review. |
| Driver termination | Live tracking End Trip, `driver/end-journey-v2` | Exact registered end transaction, archived trip and boarding, cleanup of current location and pickup state. Relay signals and snapshots clear affected displays. | Browser end response loss and refresh, database duplicate and race cases, student marker clearance. | Signed staging and complete outage/restart coverage. |
| Administrator inventory and routes | Admin buses and routes, bus create/update and route edit APIs | PostgreSQL inventory and route tables. Guarded bus update applies capacity, status and route under a bus lock. | Prior browser create and maintenance edit with read-back. | Route/stop create-edit-delete suite, active-trip conflict in browser, and field geometry. |
| Administrator/dispatch assignments | Driver Assignment, Smart Allocation and reassignment APIs | Driver reassignment uses `assign_drivers_atomically`. Student profile and allocation writes require scoped assignment and rollback tests. Audit history identifies the actor. | Prior transaction fixtures cover active-trip contention and previous reports record staff block-unblock audit. | Separate browser proof of driver reassignment, individual/bulk student transfers, rollback, and cross-role queue convergence. Live transfer policy is unapproved. |
| Student financial and administrator fees | Registration/account payment and receipt pages, settings and payment APIs, signed `payment/webhook/razorpay` | Immutable payment and entitlement records, academic context, restricted receipt access, server-owned provider transitions. | Prior test-mode order/readback, local receipt RBAC, callback replay and refund-ledger evidence. | Test-mode capture, provider-originated webhook and refund, fee update trail and student financial UI proof. |
| Notifications and technical operations | In-app notifications, cron, readiness/metrics, NGINX/relay and runbooks | Durable notification lease and outcome accounting, ordinary and private Redis, bounded maintenance. Alertmanager persists in-app admin alerts. | Prior production-image readiness and 60-second schedule, verified disposable alert recipient, fresh/upgraded schema and bounded cleanup. | FCM authorized recipient and delivery, designated target and backup/restore/rollback and ingress isolation drills. |

### Defects corrected in this checkpoint

| Severity | Finding and impact | Correction and evidence |
| --- | --- | --- |
| High for operational interpretation | `driver/live-tracking` displayed a green live label merely because a trip was active. Permission, transport or acceptance failure could appear live to the driver. | The display uses the last accepted capture time for the exact trip, then expires it at the existing 30-second display threshold. Network interruption and server rejection have explicit states. This changes the display only. Ownership and GPS acceptance stay in the existing transaction and relay path. |
| Moderate | The student waiting-flag toast and card asserted driver notification without confirmation, including held requests. The browser also logged acquired pickup coordinates and full pickup responses. | Show saved/active or saved for dispatch review, with a distinct confirmed acknowledgement state. Removed coordinate and full response logs. PostgreSQL/Redis privacy and dispatch routing remain intact. |

### Simplification and resilience

| Decision | Scope and evidence |
| --- | --- |
| Keep | Compatibility GPS/ACK entry points, coherent snapshots, shared Haversine, relay alias deduplication, bounded private Redis and separate command/pub-sub connections. Existing consumers or recovery guarantees remain. |
| Keep | Separate canonical and relay authority checks, durable notification leases, exact-trip pickup cleanup, transactional audit and bus lock ordering. They protect different commit and recovery boundaries. |
| Change | Correct the two browser status claims and remove private pickup console payloads. Preserve existing GPS policy and projection. |
| Defer | Projection consolidation and root-polyline redesign require field route parity. Legacy endpoint removal requires an external consumer inventory. |

Fresh-schema role, bounded-maintenance and boarding checks passed on disposable PostgreSQL 17.12 and were repeated after recreating the local Compose fixture. The private Redis resilience exercise used Redis 7.2.16. The rebuilt fixture used separate ordinary and private Redis instances, with AOF disabled, no save schedule and `noeviction` on private Redis. The local toolchain used Node v26.2.0. Prior production-image exercises used the packaged Node runtime.

### Integrated browser run and evidence boundary

Added [four-role acceptance](../../e2e/four-role-acceptance.spec.ts) for the loopback Auth Emulator, Next.js development server, relay, PostgREST and private Redis fixture. It retains the pre-assigned synthetic bus and route. The test is designed to exercise the real driver and student controls, rejected and accepted GPS, wrong-bus isolation, private Redis storage, moderator review, admin unblock/audit, boarding, trip end and browser refresh. It uses normal app operations and observes committed database state alongside browser state.

The first run reached the admin inventory read and registered driver start before the local Docker engine stopped. Docker Desktop recovered and the fixture was rebuilt. Retries progressed through GPS, pickup and staff review. One retry timed out waiting for the injected error, one received HTTP 400 when raising the flag, and another read the unblock audit before the asynchronous mutation committed. The passing run gives Chromium fresh positions for the driver and student and waits for the block mutation to commit before reading its audit.

The combined Chromium journey passed on loopback using the Firebase Auth Emulator, Next.js 16.5.1 development server, PostgREST 13.0.8, the standalone Node relay, PostgreSQL 17.12 and Redis 7.2.16. The administrator read the assigned bus. The driver's real start flow registered its device and acquired the exact bus and generation. A browser-injected GPS HTTP 503 produced the interrupted state and no current-fix row. Restoring the request path produced a real HTTP acceptance, a current-fix row and an applied marker in the assigned student's browser. The other student stayed on its own inactive bus.

The student raised a pickup through the UI. PostgreSQL stored request metadata and private Redis held the point. The unrelated student and driver received HTTP 403 from staff review and pickup acknowledgment respectively. The driver blocked the pickup, the moderator approved it from the dispatch panel and the administrator unblocked it. The audit rows recorded each staff actor. The driver's acknowledgment and boarding were reflected in the student browser. Boarding deleted the private point. The driver ended the trip, the active lock cleared, the student marker cleared, the driver still saw Start Trip after reload, and the boarding outcome was returned from the archive. This exercise used synthetic browser geolocation and a simulated GPS request interruption. It verified application convergence with the relay and snapshots available. Earlier browser recovery, actual local Redis restart and PostgreSQL contention exercises remain separate evidence.

Fixture read-back found zero active trips and zero temporary staff accounts after the pass. Start and end notification jobs stayed pending without an FCM provider in this fixture. One development retry also reported the GPS guard's in-memory fallback for ordinary Redis. The combined browser result does not establish production Redis fail-closed behavior, provider handoff or device delivery.

| Command or fixture | Result recorded on December 21 |
| --- | --- |
| `node node_modules/vitest/vitest.mjs run --maxWorkers=2` | 798 passed, five failed, zero skipped across 99 files. All five failures are the existing unapproved pickup-policy assertions in `geofence-validation.test.ts`. An earlier higher-concurrency run also timed out in two activation tests, which passed in this rerun. |
| `node node_modules/typescript/bin/tsc --noEmit` and `node node_modules/eslint/bin/eslint.js --quiet` scoped to the changed TypeScript | Passed. |
| `psql -v ON_ERROR_STOP=1` on `trip-role-boundaries.sql`, `trip-maintenance.sql`, `pickup-boarding-outcome.sql` | Passed against the disposable fresh schema. |
| `node --import tsx tests/live-integration/private-pickup-resilience.mjs itms-trip-test-phase1-private` | Passed reply isolation, bounded queued commands, classified timeouts and recovery. |
| `node tests/live-integration/trip-lifecycle-concurrency.mjs itms-trip-test-acceptance-pg` | Eight scenarios passed on a fresh isolated PostgreSQL 17 container. They cover handover/end, duplicate reapers, cleanup and boarding races, dispatch audit and expiry, concurrent route changes, cancellation/ACK, driver blocks, terminal snapshots, notification claims and profile reassignment. |
| `node node_modules/@playwright/test/cli.js test e2e/four-role-acceptance.spec.ts --config=e2e/playwright.config.ts` | One passed with Playwright 1.62.1 and loopback services. See the tested path and earlier attempts above. |
| `docker compose -f docker-compose.prod.yml config --quiet` | Configuration validated. Previous production-image and proxy component evidence still applies to those exercises. Signed-user, provider and three 50-bus/500-student workload trials remain outstanding. |

### Freeze and release gates

**Trip domain remains unfrozen.** Local ownership, generation, device binding, exact end, archive, snapshot reconciliation and the previous independent-process results support the current design. Full signed browser and role coverage, approved pickup, expiry and retention rules, representative pilot routes and recovery coverage on the designated target remain unmet.

| Owner | Evidence needed to clear the hold |
| --- | --- |
| Engineering | Complete the administrator route/stop and assignment browser workflows, independent dispatch and failure matrix. Verify permissions, incremental schema and signed-user role journeys on the designated target. Complete the three production-built 50-bus/500-student trials. |
| University | Approve pickup corridor, passed-bus and upstream distances, quota and rejected-attempt treatment, expiry/reaper, boarding privacy and retention, live transfers and rollback, routes/stops, trace retention, legal text, support and cohort admission. Record concrete decisions to resolve the five pickup-policy failures. |
| Operations | Designate the staging target and name pilot, dispatch, support and rollback owners. Record the deployed revision and rollback pair, then exercise scoped ingress isolation, monitoring delivery and acknowledgement, backup and restore, and rollback. Hosted schema head remains at the previous read-only checkpoint `20270102`. The planned upgrade continues through `20270103`–`20270106` after authorization. |
| Provider owners | Supply Firebase-signed staging personas, Razorpay checkout/capture, originating webhook, refund and receipt evidence, and an authorized FCM recipient. An exclusion requires university approval and enforced scope in both the frontend and backend. |

**QUALIFICATION BLOCKED — EXTERNAL OR INSTITUTIONAL INPUT REQUIRED.** Engineering and operations acceptance remains partial. University approval and signed staging/provider qualification remain outstanding.

### Git and deployment record

Branch `main` at `c75519edb756655c8f687362c4427057f3984063`. Initial worktree was 133 modified tracked paths, two deleted tracked paths, and 87 untracked entries. Final inventory is 136 modified tracked paths, two deleted tracked paths, and 88 untracked entries, with zero staged changes. Changes are the driver/student UI, one display helper and its test, one integrated browser test, and updates to established trip documentation. Baseline status, tracked binary diff and staged inventory were captured under the local temporary directory `itms-acceptance-20261221-124235`. Logs and Playwright output were directed outside the repository. No commit, tag, push or deployment was performed and no hosted files or database records were changed.

## 2026-12-21 — Engineering closure and test integrity

The intake matched the preceding checkpoint at `c75519edb756655c8f687362c4427057f3984063` on `main`. The original status, 796,374-byte binary-capable tracked patch, deletion and untracked inventories, numstat and empty staged patch are under the workstation's temporary `itms-engineering-closure-20261221-164414` directory. The dependency lockfile matched HEAD. Both image Dockerfiles, CI and the package engine specify Node 22. Qualification in this checkpoint uses Node 22.24.0 for Windows commands. Earlier Node 26 measurements remain attributed to their original exercises.

### Test evidence and mutation audit

Read these categories with the boundary in the last column. Mocked tests can pass when the substituted dependency fails in deployment. SQL and independent-process tests can pass with a broken UI or HTTP handler. Browser assertions that observe committed rows can detect a broken application write. Browser convergence can come from either relay events or the authenticated snapshot, so a converged view alone does not prove individual WebSocket delivery.

| Changed file or fixture | Production code and assertion review | Evidence and boundary |
| --- | --- | --- |
| `e2e/four-role-acceptance.spec.ts` | Real registered driver start, PostgreSQL device and generation comparison, live GPS, student save, staff review, pickup transitions, end and archive. SQL inserts temporary users/profiles and reads state. The success path calls the application. Failure cleanup ends only the created trip by API. | Authenticated development Chromium. Only location HTTP 503 is fulfilled by Playwright, with real ingress restored for success. Positions are synthetic and Auth Emulator supplies identities. Browser marker is an application debug read-back plus visible UI. No provider handoff proved. |
| `e2e/admin-bus-inventory.spec.ts` | Real add/edit routes and guarded bus update, persisted assignment-free bus, route, capacity, shift and Maintenance. Direct SQL creates staff and cleans the synthetic bus. | Authenticated development Chromium and real PostgreSQL read-back. |
| `e2e/admin-route-management.spec.ts` | Existing admin route create, update, delete APIs with ordered stop assertions, an invalid-coordinate rejection, and reload/read-back. An existing geocoded route is seeded only as an edit precondition. | Authenticated development Chromium with real PostgreSQL. No field accuracy or cross-role assignment implied. |
| `e2e/dispatch-pickup-review.spec.ts` | Browser moderator approval and administrator unblock with persisted action and actor. Driver start, block, boarding and end use authenticated APIs. | Authenticated development Chromium plus real HTTP and PostgreSQL. The driver operations in this case are API evidence. |
| `e2e/driver-trip-browser.spec.ts` | Real device, start/end and reconciliation operations. Playwright gives the real server the mutation, then drops the browser response. Committed trip, device and generation are checked. | Authenticated development Chromium with simulated response loss after server handling. |
| `e2e/trip-successor-location.spec.ts` | Student browser, authoritative trip snapshot and application of a delayed predecessor event. The predecessor and successor are driven through authenticated API agents. | Development Chromium and real relay. Delayed frame is deliberately injected. Browser scope depends on the observed successor state. |
| `e2e/bus-isolation.spec.ts` | Scoped student snapshots and channels. Replaced a redacted foreign-bus expectation with HTTP 403 plus no trip data. | Authenticated HTTP and real relay. Explicit denial is stronger than accepting a response that happens to lack a marker. |
| `e2e/driver-authorization.spec.ts` | Real start and GPS routes with the other driver's bus. Exact authorization code accompanies the HTTP denial. | Authenticated HTTP. This does not qualify the driver form's conflict state. |
| `e2e/failure-injection.spec.ts` | Real GPS, lifecycle, relay and PostgreSQL state. Uses controlled stale, invalid, delayed or competing input. | Authenticated HTTP/WS and DB where asserted. Injected input is synthetic. |
| `e2e/live-marker.spec.ts` | Signed-in fixture browser, GPS agent and MapLibre marker. Sign-in token moved out of the query string. | Development Chromium and live HTTP/WS. Browser/marker state is the observation. |
| `e2e/multi-user-browser.spec.ts` | Multiple isolated browser users and actual marker application. Uses the real HTTP agent for driver telemetry. | Development Chromium with real relay, synthetic identity and GPS. |
| `e2e/reconnect-recovery.spec.ts` | Real browser transport interruption and recovery, marker rendering. First-sample polling changed from a manual loop to bounded Playwright polling. | Development Chromium. Initial acquisition allowance increased, so it is a correctness check and cannot support the former shorter deadline. |
| `e2e/trip-lifecycle-integrated.spec.ts` | Driver/student agents, actual routes, cross-role authorization denials, committed rows and realtime recovery. Existing wrong-role ACK checks retained. | Authenticated HTTP/WS and PostgreSQL. API-driven steps are not browser actions. |
| `e2e/trip-resilience.spec.ts` | Authenticated transport and trip agents with recovery, stale end and delayed location cases. | Real application boundaries where asserted. Persona, location and injected faults are synthetic. |
| `e2e/waiting-flag-lifecycle.spec.ts` | Real pickup creation, ACK and end. Same active request now returns HTTP 200 on retry. All responses must give the same ID and match the single committed row. The no-active-trip test now requires HTTP 409 instead of an unconditional pass. | Authenticated HTTP and PostgreSQL. This tests idempotent identity, which replaced the original duplicate-conflict response contract. |
| `e2e/helpers.ts`, `scripts/staging/lib.ts`, `personas.ts` | Database read-back, Firebase token setup, fixture seeding and local target guards. Emulator requires a demo project and loopback services. Removed default load-test bypass header for emulated requests. | Fixtures provide identity and preconditions. Test-only sign-in uses Firebase's token exchange and the normal app guards. Signed staging needs separate real identities and the intended rate-limit config. |
| `scripts/staging/agents.ts`, `orchestrator.ts`, `master-simulation.ts`, `ws-agent.ts`, `pace.ts` | Driver GPS uses the normal HTTP route, student agents consume snapshots and WS, load metrics and pacing are collected separately, durable DB data must be checked independently. | Load harness. Synthetic schedules and route coordinates. No signed production-capacity claim. |
| `.dockerignore`, `Dockerfile`, `server/Dockerfile`, `docker-compose.yml`, `docker-compose.prod.yml`, `docker-compose.integration.yml`, `next.config.ts` | Standalone web and relay manifests, dependency and build configuration, emulator/production boundaries, selected Docker exclusions and local service ports. Supabase SQL stays outside the web image. | Configuration review and local runtime checks. Staging schema is separately applied. No changed Playwright or Vitest runner configuration in the captured diff. |
| `server/privileged-guard.test.ts`, `server/client-ip.test.ts`, `server/rate-limiter.test.ts` | Privileged frame guard, trusted peer handling and socket/user limits. Simulated environment or address inputs. | Unit evidence. No ingress, Firebase or network proof. |
| `server/websocket-server.test.ts` | Runs the relay socket server with test identity/dependency boundaries. The wrong-frame assertion now checks what the student actually receives rather than just an internal mocked publisher. | Real local WS transport with substituted authorization/storage dependencies. No persistence or cross-process Redis proof. |
| `server/offline-queue.test.ts`, `server/websocket-backpressure.test.ts`, `server/trip-maintenance.test.ts` | Queue replay policy, current authority and backpressure routing, maintenance scheduling and configured target checks. Controlled sockets, clock or fetch in these fixtures. | Unit/mock. Real socket saturation and worker scheduling have separate fixtures. |
| `ack-flag-auth.test.ts`, `mark-boarded-expiry.test.ts` | Actual ACK/boarding handler maps `transition_pickup` output and emits only on committed change. The older read-before-write handler assertions were replaced. | Unit/mock. Security wrapper, RPC, Redis and publication are substituted. These can pass despite broken DB authorization or expiry. SQL and browser evidence below own those checks. |
| `device-session.test.ts` | Actual route maps `register_driver_location_session` conflicts, never returns the other device ID, retains generic feature upsert and rejects empty heartbeat updates. | Unit/mock DB and identity. Real registration races are covered by isolated SQL/worker evidence. |
| `waiting-flag/__tests__/concurrency.test.ts`, `cancellation-ownership.test.ts` | Actual waiting-flag handlers assert idempotent reuse without insert/event and scoped cancellation outcomes. | Unit/mock DB, identity, runtime or publication. API concurrency and committed metadata must be checked with real services. |
| `waiting-flag/__tests__/geofence-validation.test.ts` | Actual POST handler with mocked auth, database and private runtime. The Redis mock removes a fixture dependency. The corridor, passed-bus, upstream, quota and rejected-attempt assertions remain visible and failing. | Unit/mock. No university-approved rule or skip was introduced. |
| `architecture-verification.test.ts`, `gps-persistence.test.ts` | GPS process and current snapshot/persistence roles. Switched read-back from local cache to the authoritative view where intended. | Unit/mock with simulated database/repository behavior. Durable authority and crashes require the separate DB/process tests. |
| `stop-dwell.service.test.ts`, `trip-24h-chaos-endurance.test.ts` | Actual stop-dwell and trip modules. The replaced unscoped GPS auto-ACK assertions now prohibit legacy GPS-triggered pickup writes. | Unit/mock clock/DB/runtime. The endurance name does not establish a 24-hour deployment run. Transactional auto-ACK is covered in the fenced SQL fixture. |
| `reconcile-pickup-cleanup.test.ts`, `recover-pickup-point.test.ts` | Actual reconciliation and missing-point services. Confirm classified Redis outage, exact DB scope, stale lease and duplicate-event behavior. | Unit/mock PostgREST, Redis and event publisher. Independently verify deletion and retry against actual Redis. |
| `location-packet-guard.test.ts`, `transport-concurrency.test.ts`, `ws-reliability-transport.test.ts` | Actual packet guards and client transport logic, generation and duplicate rules, pre-auth send ordering and queued event handling. | Unit/mock dependency or socket. No authenticated relay connection proof. |
| `cleanup-trip-ordering.test.ts`, `end-trip-atomicity.test.ts` | Actual cleanup/end services publish committed changes, preserve rejection and require a successful atomic RPC. Replaced direct table-delete assumptions with assertions against committed payloads. | Unit/mock RPC, cleanup and publication. SQL integration covers the actual delete/archive transaction. |
| `cross-pillar-lifecycle-integration.test.ts`, `fcm-notification-service.test.ts`, `trip-notification-job.test.ts` | Real orchestration and FCM service code verifies claims, target selection, duplicate versus unavailable, partial acceptance and lease ordering. Token repository adapted to the current implementation. | Unit/mock even when named integration. Database, Firebase provider and sends are substituted. |
| `sre-observability.test.ts`, `api/metrics/route.test.ts` | Production observability and metrics code tests structured escalation/status and request access. Spies, synthetic requests and dependency fixtures. | Unit/mock. Alertmanager notification persistence and protected runtime scrape are separate checks. |
| `location-display-guards.test.ts`, `geodesy-parity.test.ts`, `firebase-emulator-config.test.ts`, `learn-fixed-routes.test.ts` | Actual pure GPS display, coordinate calculations, emulator restrictions and route-learning helpers. | Unit. Date, policy settings and geometry are fixture inputs. No persistence or field GPS proof. |
| `session-activation-concurrency.test.ts`, `trip-snapshot-cache.test.ts`, `payment/receipt/[paymentId]/route.test.ts` | Actual activation, snapshot and receipt code with simulated service/database boundaries. Assert deduplication, scoped snapshots, payment access and appropriate errors. Snapshot query count now describes the actual recovery view. | Unit/mock. These do not establish transactional safety, a real receipt or provider delivery. |
| `06-payment-idempotency.spec.ts` | Real capture service and disposable PostgREST. Five calls in one process share the result, immutable ledger must contain one row and a later replay reports already processed. Old separate-worker and webhook labels were unsupported by this harness. | Real PostgreSQL and service call. It accesses neither the HTTP signature boundary nor the external provider. Existing native SQL/provider scenarios have separate evidence. |
| `fleet-utilization.sql`, `pickup-boarding-outcome.sql`, `trip-end-and-heartbeat.sql`, `trip-maintenance.sql`, `trip-notification-recovery.sql`, `trip-role-boundaries.sql` | Canonical views, grants, archive, exact-end and reaper effects, notification claims. Synthetic rows, explicit roles and SQL statements exercise real functions and assert state. | SQL integration. Direct SQL exercises the DB contract and does not prove frontend or HTTP handler behavior. |
| `trip-lifecycle-concurrency.mjs`, `trip-maintenance-concurrency.mjs`, `trip-location-fencing.mjs`, `trip-location-postgres-crash.mjs` | Real parallel sessions and independent workers prove locks, current-fix acceptance, device fencing, reaping, conflicts and process-crash behavior. Updated fencing exercises predecessor before as well as after a successor's first fix. | Real PostgreSQL and independent processes. Fencing invokes Redis plus the same SQL RPCs directly, independent of the HTTP route. |
| `private-pickup-resilience.mjs`, `private-pickup-runtime.mjs`, `pickup-redis-race.spec.ts`, `trip-gps-generation.mjs`, `gps-redis-readiness.mjs`, `route-trace-capture.mjs` | Production Redis implementations under actual private runtime, cleanup, GPS generation, ordinary Redis outage and trace workloads. Worker or wire fault is explicitly induced. | Real Redis or independent clients as applicable. Private runtime and ordinary GPS admission are separate dependencies. No provider or field location evidence. |
| `realtime-slow-socket.mjs`, `relay-redis-subscriptions.mjs`, `fleet-dashboard.mjs` | Actual sockets, relay Redis subscriptions or dashboard/PromQL expression checks, using synthetic traffic and labels. | Independent process, real WS/Redis or monitoring rule evidence as applicable. |

The four-role source audit verified that the application uses `acquire_registered_trip_lock` for driver startup, `processUpdate` and `accept_trip_live_location` for restored GPS, the actual waiting flag/Redis path for the student, and transaction-backed dispatch and driver pickup routes. Only synthetic fixture identities and preconditions are inserted directly. The accepted GPS UI derives freshness from a successful current-trip HTTP capture and expires at 30 seconds. The student saved/held text does not claim driver acknowledgment. Committed outcomes are obtained through the student snapshot, and private coordinate and full-response console logs were removed. The test remains a development-browser fixture. It provides neither signed-project auth nor FCM delivery evidence.

| Additional test mutation | Actual coverage |
| --- | --- |
| `academic-allocation-chaos-integrity.test.ts` | Node 22 timed out in the activation unit before its ledger assertions. The activation dynamically imported the whole capacity API solely to clear its local cache. The test now mocks that side effect with all existing payment, applicant, amount, purpose and academic-year assertions intact. An isolated run passed all 19 cases and the full Node 22 run returned to the original five failures. The activation and ledger fixture remain unit/mock evidence. |
| `e2e/admin-fee-configuration.spec.ts` | The real admin form and settings routes persist amount, version and staff actor, create an in-app announcement and expose it through the student notifications API. The authenticated student fee mutation returned 403 and left the configuration unchanged. Browser reload read back the fee. The synthetic fixture restores its configuration and removes its announcement and admin identity. |
| `e2e/trip-successor-location.spec.ts` | The test now observes an authenticated successor snapshot with no accepted fix, then releases the real predecessor frame delayed by Playwright. The browser history remains unchanged. It also verifies the predecessor frame after the successor fix. The live relay and the browser's real application code run throughout. |

### Engineering defects addressed

| Finding | Correction and verification |
| --- | --- |
| Production readiness could report healthy when ordinary Redis was absent. The GPS process memory branch also applied to unspecified runtimes. | Limit memory admission to explicit development and test. An unavailable or missing Redis dependency is an error on production readiness. Readiness and admission were exercised in independent Node processes using live Redis. The ordinary Redis guard protects cross-worker spatial and replay state. PostgreSQL can independently reject duplicates, expired or superseded ownership, but its checks do not reproduce cross-worker jump and speed history. Private Redis configuration stays separate. |
| Browser connectivity could drop while the driver still saw a live fix. Replaying a queued fix could succeed without improving the displayed status. | Offline events immediately suppress live status. Restoration requires successful GPS acceptance. Current-trip responses update the display monotonically across the live and replay paths. The augmented four-role Chromium case passed with browser network loss, real GPS recovery and student acknowledgment and boarding read-back after reload. |
| The route create form could overwrite a typed ID/name when its suggested default arrived late. The edit form exposed an unsaved ID field and discarded stored stop properties. | Preserve manual identity input, display the persisted edit ID read-only, and preserve stop properties when editing the list. Two real admin browser cases passed against PostgreSQL, including an empty form, rejected coordinates, ID/read-back, ordered insert and delete, stop replacement and retained coordinates after edit and refresh. |
| A fee update asserted that all active users had been notified even when the notice was unavailable. | Announce a confirmed in-app publication only when the API confirms it. A real admin update stored the staff actor and the in-app notification reached the student API. Signed push delivery remains a separate provider test. |
| NGINX's camera-deny header overrode the application policy and prevented the QR scanner from requesting the camera. | Permit same-origin camera requests at the proxy while retaining microphone denial. Chromium evaluated camera policy as false before the fix and true after it on the disposable TLS proxy. This verifies the browser permission policy. Mobile camera capture and QR boarding on a device remain separate. |

### Closure checks from the restored fixture

| Command or fixture | Evidence and result |
| --- | --- |
| Node 22.24.0, `node node_modules/vitest/vitest.mjs run --maxWorkers=2` | 798 passed, five failed, zero skipped, 99 files. The five failures are corridor, passed bus, upstream, per-trip quota, and rejected-attempt quota in `geofence-validation.test.ts`. An earlier run had one additional activation timeout before the unit dependency correction. The isolated 19-test count overlaps the full run. |
| `node --import tsx tests/live-integration/gps-redis-readiness.mjs` | Passed with Redis 7.2.16 on a fixed loopback port. Production workers returned a shared stale/duplicate result, rejected admission with Redis stopped and at cold start, and recovered after restarting Redis. A development worker could admit via memory with degraded health. Unspecified mode failed closed. Earlier dynamic-port and Docker CLI timeout attempts are excluded. |
| `node --import tsx tests/live-integration/trip-location-fencing.mjs itms-trip-test-acceptance-pg` | Passed in independent Node/PostgreSQL sessions. The outgoing driver was rejected before and after the successor's first fix. Redis restart, exact end, reaper, replacement conflict, device revocation, generation rebinding and scoped pickup authority passed. The fixture directly calls the Redis and PostgreSQL components. |
| `psql -X -v ON_ERROR_STOP=1` on `trip-role-boundaries.sql`, `trip-maintenance.sql`, `trip-end-and-heartbeat.sql`, `pickup-boarding-outcome.sql`, `trip-notification-recovery.sql`, `fleet-utilization.sql` | All six passed in a clean PostgreSQL 17.12 database initialized from `COMPLETE_SCHEMA.sql`. Modeled Supabase claims included the JSON claim field and fixture role grants. Isolated first attempts exposed an incorrect fixture auth helper and existing queue data. |
| `pg_dump -Fc` and `pg_restore --exit-on-error`, then `trip-role-boundaries.sql` | Disposable fresh-schema backup restored successfully. Role assertions passed on the restored clone. The ordered `20270103`–`20270106` replay, two `PRODUCTION_SYNC.sql` executions and the final role assertions passed on that clone. The true baseline-to-target migration was exercised in the preceding checkpoint. |
| `node node_modules/@playwright/test/cli.js test <spec> --config=e2e/playwright.config.ts` | Development Chromium passed the updated four-role spec, two route-management cases, the fee case and the versioned successor case. These runs used real app/service operations with the loopback Auth Emulator, PostgREST 13.0.8, PostgreSQL 17.12, and ordinary/private Redis 7.2.16. |
| `node --import tsx tests/live-integration/06-payment-idempotency.spec.ts` | Eight assertions passed against disposable PostgREST with five concurrent callbacks sharing one successful result, one immutable ledger entry and an already-processed late replay. Provider-originated webhook and signature transport remain gated. This is a separate service-level fixture. |
| `docker compose -f docker-compose.prod.yml config --quiet` and `nginx -t` | Passed. Compose warns about the retained `version` key. NGINX warns about the legacy HTTP/2 directive and stapling with a self-signed certificate. |

## 2026-12-21 — Final driver assignment and pickup policy audit

### Driver assignment correction

The authenticated browser workflow initially showed no drivers because `moderator/driver-assignment` called the protected driver, bus, and route APIs without the Firebase bearer token. Those reads now use `authApiFetch`; a failed response now surfaces an error instead of an empty directory. Chromium confirmed all three reads return 200 and the fixture driver and buses render.

The same browser case found that `assign_drivers_atomically` updated the destination bus and driver profile but left the previous bus assigned to the moved driver. The RPC now locks the driver rows first, locks all current and destination buses in sorted order, checks source and target trip conflicts, validates destinations before changing any rows, clears the previous bus aliases, and updates both driver profile assignment aliases. It includes all affected buses in the cache invalidation result. `20270107_atomic_driver_assignment_consistency.sql` carries the correction forward, and `PRODUCTION_SYNC.sql` and `COMPLETE_SCHEMA.sql` match it.

The real browser regression exercises an invalid destination and confirms it preserves the original assignment, then completes the move and verifies both bus aliases, both driver profile aliases, committed audit history, the unsupported rollback response and driver page reload. It passed on the disposable Auth Emulator and PostgreSQL stack. The migration ran twice on the disposable database; privilege checks returned `anon=false`, `authenticated=false`, and `service_role=true`. Current `PRODUCTION_SYNC.sql` ran twice on the restored schema and `trip-role-boundaries.sql` passed afterwards.

### Five pickup assertions still fail

The test file and its five expected outcomes remain unchanged. The latest full run reports 798 passed, five failed, zero skipped across 99 files. The isolated geofence file reports six passed and the same five failures.

| Failing assertion | Current observation | Classification and gate |
| --- | --- | --- |
| Off-corridor student must receive `403 OUT_OF_ROUTE_CORRIDOR` | The endpoint accepts the fix and returns 200. There is no route-corridor check in the current POST path. | Engineering gap plus institutional policy input. The corridor geometry source, allowed offset, by-lane handling and regional scope need an approved rule. |
| Bus more than 150 m past the student must receive `409 BUS_ALREADY_PASSED` | The endpoint accepts the fix and returns 200. The request path does not compare the pickup point with current trip progress. | Engineering gap plus institutional policy input. Approve what “passed” means for direction, route shape and GPS uncertainty. |
| Bus more than 4 km upstream must receive `400 BUS_TOO_FAR_UPSTREAM` | The endpoint accepts the fix and returns 200. The request path has no upstream-distance check. | Engineering gap plus institutional policy input. The 4 km approach rule remains unapproved. |
| A third request must receive `429 FLAG_COOLDOWN_ACTIVE` for a limit of two flags per trip | The route now returns the machine-readable code on a database `PT429`. The message and schema implement a 30 second per-student cooldown; they do not implement the test's two-flags-per-trip rule. | Policy and test-contract mismatch. The numeric per-trip quota is unresolved; the expectation remains visible. |
| Failed corridor and upstream attempts must not consume quota | The first request is accepted because the corridor check is absent, so the combined assertion fails before it reaches the upstream request. | Depends on the two unresolved approach-policy rules above. No quota claim is made for requests the current route accepts. |

No pickup threshold was inferred from these assertions. They remain release gates. The 30 second cooldown response includes `FLAG_COOLDOWN_ACTIVE` for the current SQL `PT429`, but the separate per-trip maximum remains unimplemented pending policy confirmation.

### Final evidence and status

The Node 22.24.0 full unit run completed with 798 passed, five failed, and zero skipped. The failures above are the only red tests. The isolated 19-test academic allocation suite passed after its unrelated cache-import mock was corrected; its assertions were preserved. The Node 22 TypeScript check passed and scoped ESLint passed. The restored PostgreSQL fixture passed `trip-maintenance.sql` and the role boundary script. An earlier maintenance run against the populated fixture failed the bounded-claim check; the clean restored clone passed without a test or function change.

The driver assignment browser case passed in 8.0 seconds after the RPC correction. Route management passed two cases, fee configuration one, and versioned successor location one. The augmented four-role offline and recovery case passed in the preceding checkpoint. These runs use loopback services and synthetic identities; they are not a signed institutional staging workload.

**TEST-INTEGRITY: PASS WITH FIVE VISIBLE FAILURES.**

**CORE TRIP IMPLEMENTATION FREEZE: FAIL.** The pickup endpoint still accepts off-route, already-passed and over-distance requests. The institutional thresholds and the per-trip quota remain unknown.

**TRIP OPERATIONAL QUALIFICATION: BLOCKED — EXTERNAL OR INSTITUTIONAL INPUT REQUIRED.** Obtain approval for corridor geometry and offset, direction and “passed” semantics, upstream approach distance, per-trip request quota, boarding retention and history access.

**FULL APPLICATION ENGINEERING: INCOMPLETE.** Local trip and administrator regressions passed, including the final driver assignment path. The pickup checks and signed-provider, field-device and institutional role matrix remain open.

**ALPHA RELEASE: QUALIFICATION BLOCKED — EXTERNAL OR INSTITUTIONAL INPUT REQUIRED.** Provider-originated Razorpay capture, webhook and refund evidence, signed Firebase staging identities, FCM delivery, approved Terms and Privacy content, target deployment and rollback rehearsal, and named on-call and pilot ownership remain open.

## 2026-12-22 — Production-image runtime closure

The current working tree built as local image `itms-engineering-closure-web:closure-final` (`sha256:60955c3403efbbeebf85afb76b712191f95649929fe742742b9f9f4713abf5b8`). The Next.js production compile, TypeScript check, and static generation of 229 pages completed. The Docker build reported warnings for an unset optional Cloudinary cloud name and secret-named values supplied through Dockerfile `ENV`; this run used only disposable demo values.

The image ran on the local disposable Docker network with the Auth Emulator, PostgreSQL/PostgREST, Redis, relay and TLS NGINX. `/api/health` returned `healthy`, with app, Supabase, Firebase, environment, Redis and memory checks all `ok`. The HTTP smoke passed for fixture-backed Terms and Privacy pages, manifest identity and installed icon content types/dimensions, unauthenticated metrics denial, authenticated fleet metrics, and disabled `/e2e-signin` returning 404. The TLS WSS probe authenticated the internal service and received role `server`. Scoped ESLint passed for the driver-assignment page and regression, rollback surfaces, and waiting-flag route/tests. These checks used Node 26.2.0; the full unit suite result above was collected separately on Node 22.24.0.

The expired JWT observed on the first runtime attempt belonged to the disposable local PostgREST fixture. Its tokens were regenerated with the local signer, and the same image then passed readiness and HTTP/WSS smokes. No hosted database was written and no deployment, commit or push occurred. `git diff --check` found no whitespace errors; Git printed only its LF-to-CRLF working-copy notices.

The final local Git inventory after this checkpoint is 147 modified tracked paths, two deleted tracked paths, 93 untracked entries and zero staged paths. The branch remains `main` at `c75519edb756655c8f687362c4427057f3984063`. The five pickup failures and the qualification decisions above are unchanged; local production-image success does not clear the institutional policy, signed-provider, field-device or deployment gates.

## Private-alpha waiting-flag eligibility implementation

The endpoint now checks the student's persisted bus and route assignment, the assigned named stop on the active database route, the student's fresh GPS fix and the current PostgreSQL trip-location snapshot before writing a pickup point or flag. Static route polylines are not used to admit roadside points or calculate approach distance because their road accuracy has not been field-qualified. The student must be within 200 m of the assigned named stop after accounting for reported GPS accuracy. The current bus fix must be no more than 30 seconds old, have usable accuracy, and be located at an unambiguous named stop. The route's ordered stop sequence and the trip's Morning/Evening direction are required.

The provisional internal policy is **two accepted requests per student per active trip**, with a **30-second cooldown**. An idempotent active-request retry reuses the existing flag. A cancelled, dismissed, boarded or expired accepted request still consumes one of the two request slots; invalid location, assignment, corridor, direction, approach, route, GPS or infrastructure checks do not create a row and do not consume quota. PostgreSQL serializes insert checks on the active-trip row. `PT430` reports the per-trip limit separately from the existing `PT429` cooldown.

Where ordered named-stop state proves that a bus has passed the pickup by more than 150 m or is more than 4 km upstream, the endpoint rejects it. A bus between named stops, or an approach whose road distance cannot be proven from a straight-line lower bound, receives `ROUTE_GEOMETRY_UNAVAILABLE`. This is an explicit restricted mode, not evidence that the route road network is accurate. Students can still track the bus independently.

The browser callers on the student bus and waiting pages now send fresh coordinates, accuracy and capture time. The retained route tests cover assigned-stop acceptance, off-stop rejection, passed/upstream rejection from named-stop fixes, trip quota, and no quota consumption for ineligible attempts. The former synthetic “mid-route polyline” acceptance assertion was replaced with an explicit acceptance test at the assigned named stop; a separate regression asserts that between-stop admission fails closed. These are unit/mocked handler tests. The SQL quota regression was added to the disposable pickup integration script, but it still requires execution on a local PostgreSQL fixture. All radius, approach, quota and cooldown values are provisional private-alpha settings and have no university approval.

## 2026-12-22 — Final engineering verification and release decision

This addendum supersedes the earlier test counts and statements in this ledger where the work below completed them. It does not change the earlier documented historical evidence.

The final source tree passed the complete Node 22.24.0 Vitest suite: 100 files, 809 passed, zero failed, zero skipped. `npx tsc --noEmit`, full `npm run lint`, and `git diff --check` passed. The Vite config now uses `vitest.config.mts`; no nested `vi.mock` or Vite module-format warning remained. Node 22.24.0 Docker builds completed for the web, relay and test-builder images. The web image's home page and liveness endpoint returned HTTP 200 in a network-isolated runtime smoke. Its dependency-readiness check was unavailable by design because no database was attached. The relay liveness endpoint returned HTTP 200; Redis was intentionally unreachable in that isolated smoke. No provider, authenticated browser, or current-image WSS qualification is inferred from these checks.

On disposable local PostgreSQL 17, `supabase/COMPLETE_SCHEMA.sql` installed against minimal local Supabase auth/role fixtures; migration `20270108_private_alpha_pickup_eligibility_quota.sql` ran twice; `supabase/PRODUCTION_SYNC.sql` ran twice; and `pickup-boarding-outcome.sql`, `trip-notification-recovery.sql`, `trip-maintenance.sql`, `trip-end-and-heartbeat.sql`, `fleet-utilization.sql`, and `trip-role-boundaries.sql` passed. A schema-only dump restored successfully into a second database. RLS presence and the tested RPC role grants were checked. This is fresh canonical schema plus the new migration, not a replay of the full historical incremental migration chain from a production-like prior version. Independent-process quota concurrency, hosted migration head and hosted behavior remain unverified. No hosted database was contacted or modified.

The waiting-flag endpoint now admits only a fresh student fix within the provisional 200 m named-stop boundary when assigned route, direction, ordered named-stop state and a fresh, sufficiently accurate bus fix can establish eligibility. Static polyline geometry is not treated as field-approved road distance. Ambiguous between-stop state fails closed. The provisional limit is two accepted requests per student per active trip with a 30-second cooldown; idempotent retries reuse the active request, and failed eligibility checks do not consume quota. SQL serializes quota checks on the active trip. These thresholds are documented as unapproved private-alpha policy. This safe restricted mode does not satisfy general roadside pickup or establish the driver pickup flow with authenticated users in every role.

The NGINX syntax and Compose configuration passed. NGINX retains one local certificate-chain warning: OCSP stapling is ignored because the disposable certificate has no issuer certificate. Production full-chain configuration remains to be verified. Build-time Docker validation was changed to name missing public configuration variables without echoing their values; removed builder-only Cloudinary and Razorpay key-ID env entries and secret-shaped env declarations. During an earlier temporary Docker validation attempt, two public browser-configuration values were briefly echoed into local tool output. These are publishable client-side settings; no private server credential was passed to that validation. The echoing instruction was removed and later builds did not print configuration values. No values are repeated here.

The current endpoint and test changes correct the previous five pickup failures under the documented fail-closed policy; the final full suite is green. This does not establish private-alpha readiness: authenticated student/driver/dispatch/admin end-to-end workflows on this exact final image, independent-process pickup quota races, actual Firebase identities, real FCM delivery, provider payment/webhook/refund flows, and current-image authenticated WSS were not qualified. The required 1/1 through 50/500 controlled performance workload and its latency/delivery/resource measurements were not run. Real route field accuracy is unavailable. The full historical migration upgrade chain and hosted migration metadata were not qualified.

**PRIVATE ALPHA: BLOCKED — BOTH ENGINEERING AND EXTERNAL INPUT REQUIRED.** Before a two-person alpha, complete an authenticated end-to-end run against the final images and disposable but representative services for student tracking, driver start/GPS/pickup/boarding/end, cross-role denial and recovery; prove quota under independent concurrent requests; verify current-image authenticated WSS and readiness with Redis/PostgreSQL; and complete the actual migration upgrade path plus restore rehearsal. Resolve any failures before use. Then obtain safe field-reviewed routes/stops and explicit owner-approved provisional pickup settings. Institutional/public use remains separately blocked by university policy approval, field validation, provider evidence or enforced exclusions, approved legal text, deployment/rollback approval, and named operational ownership.

### Final Git preservation inventory

Branch: `main`. HEAD: `c75519edb756655c8f687362c4427057f3984063`. The historical ledger checkpoint listed 147 modified tracked paths, 2 deleted tracked paths and 93 untracked entries. The final working tree has 166 modified tracked paths, 3 deleted tracked paths, 115 untracked entries and zero staged paths (284 status entries total). Existing work was preserved. No commit, push, tag, deployment, hosted migration or hosted database write occurred. No package manifest or lockfile was changed in this mission.

Exact final `git status --short --untracked-files=all` output:

```text
 M .dockerignore
 M .env.example
 M Dockerfile
 M docker-compose.prod.yml
 M docker-compose.yml
 M docs/01-trip-lifecycle/01-architecture-and-dataflow.md
 M docs/01-trip-lifecycle/05-state-machine-and-cleanup.md
 M docs/01-trip-lifecycle/10-gps-audit-and-route-alignment-reports.md
 M docs/01-trip-lifecycle/README.md
 M docs/05-operations-and-observability/02-incident-runbooks.md
 M docs/06-evidence-and-verification/06-alpha-reliability-review.md
 M e2e/bus-isolation.spec.ts
 M e2e/driver-authorization.spec.ts
 M e2e/failure-injection.spec.ts
 M e2e/helpers.ts
 M e2e/live-marker.spec.ts
 M e2e/multi-user-browser.spec.ts
 M e2e/reconnect-recovery.spec.ts
 M e2e/trip-lifecycle-integrated.spec.ts
 M e2e/trip-resilience.spec.ts
 M e2e/waiting-flag-lifecycle.spec.ts
 M grafana/dashboards/04-fleet-operations-dashboard.json
 M next-env.d.ts
 M next.config.ts
 M nginx/nginx.conf
 M scripts/staging/agents.ts
 M scripts/staging/lib.ts
 M scripts/staging/master-simulation.ts
 M scripts/staging/orchestrator.ts
 M scripts/staging/personas.ts
 M scripts/staging/ws-agent.ts
 M server/Dockerfile
 M server/health-service.ts
 M server/index.ts
 M server/metrics-service.ts
 M server/offline-queue.ts
 M server/privileged-guard.test.ts
 M server/rate-limiter.ts
 M server/redis-broadcast.ts
 M server/redis-client.ts
 M server/redis-pubsub.ts
 M server/socket-router.ts
 M server/websocket-server.test.ts
 M server/websocket-server.ts
 M src/app/(marketing)/privacy-policy/page.tsx
 M src/app/(marketing)/terms-and-conditions/page.tsx
 M src/app/admin/buses/add/page.tsx
 M src/app/admin/buses/edit/[id]/page.tsx
 M src/app/admin/fleet-map/page.tsx
 M src/app/admin/routes/add/page.tsx
 M src/app/admin/routes/edit/[id]/page.tsx
 M src/app/admin/settings/page.tsx
 M src/app/api/ack-waiting/route.ts
 M src/app/api/admin/reassign-students/route.ts
 M src/app/api/admin/rollback-reassignment/route.ts
 M src/app/api/buses/[id]/route.ts
 M src/app/api/buses/capacity/route.ts
 M src/app/api/buses/create/route.ts
 M src/app/api/buses/route.ts
 M src/app/api/buses/update/route.ts
 M src/app/api/cron/cleanup-stale-locks/route.ts
 M src/app/api/driver/ack-flag/__tests__/ack-flag-auth.test.ts
 M src/app/api/driver/ack-flag/route.ts
 M src/app/api/driver/available-buses/route.ts
 M src/app/api/driver/check-active-trip/route.ts
 M src/app/api/driver/dashboard-data/route.ts
 M src/app/api/driver/device-session/__tests__/device-session.test.ts
 M src/app/api/driver/device-session/route.ts
 M src/app/api/driver/end-journey-v2/route.ts
 M src/app/api/driver/handle-profile-update/route.ts
 M src/app/api/driver/heartbeat/route.ts
 M src/app/api/driver/initiate-trip/route.ts
 M src/app/api/driver/mark-boarded/__tests__/mark-boarded-expiry.test.ts
 M src/app/api/driver/mark-boarded/route.ts
 M src/app/api/driver/respond-wait/route.ts
 M src/app/api/feedback/[id]/mark-forwarded/route.ts
 M src/app/api/feedback/[id]/mark-read/route.ts
 M src/app/api/fleet/assign-drivers/route.ts
 M src/app/api/fleet/assign-routes/route.ts
 M src/app/api/fleet/live-status/route.ts
 M src/app/api/health/route.ts
 M src/app/api/location/update/route.ts
 M src/app/api/metrics/json/route.ts
 M src/app/api/metrics/route.ts
 M src/app/api/moderator/handle-profile-update/route.ts
 M src/app/api/payment/receipt/[paymentId]/route.ts
 M src/app/api/reassignment-logs/rollback/route.ts
 M src/app/api/settings/deadline-config/route.ts
 M src/app/api/student/check-active-trip/route.ts
 M src/app/api/student/dashboard-data/route.ts
 M src/app/api/student/trip-status/route.ts
 M src/app/api/student/waiting-flag/__tests__/concurrency.test.ts
 M src/app/api/student/waiting-flag/__tests__/geofence-validation.test.ts
 M src/app/api/student/waiting-flag/route.ts
 M src/app/driver/layout.tsx
 M src/app/driver/live-tracking/page.tsx
 M src/app/driver/trip/start/page.tsx
 M src/app/e2e-signin/page.tsx
 M src/app/manifest.ts
 M src/app/moderator/driver-assignment/page.tsx
 M src/app/moderator/fleet-map/page.tsx
 M src/app/student/bus/page.tsx
 M src/app/student/track-bus/page.tsx
 M src/app/student/waiting/page.tsx
 M src/components/assignment/ReassignmentHistoryModal.tsx
 M src/components/maps/FleetMap.tsx
 M src/domains/admin/services/config.service.ts
 M src/domains/application/__tests__/academic-allocation-chaos-integrity.test.ts
 M src/domains/application/__tests__/cross-pillar-lifecycle-integration.test.ts
 M src/domains/fleet/repositories/fleet.repository.pg.ts
 M src/domains/gps/__tests__/architecture-verification.test.ts
 M src/domains/gps/__tests__/gps-persistence.test.ts
 M src/domains/gps/__tests__/stop-dwell.service.test.ts
 M src/domains/gps/services/gps-persistence.service.ts
 M src/domains/gps/services/gps-pipeline.service.ts
 M src/domains/gps/services/gps-redis-guard.ts
 M src/domains/gps/services/gps.service.ts
 M src/domains/gps/services/stop-dwell.service.ts
 M src/domains/gps/services/types.ts
 M src/domains/identity/repositories/fcm-token.repository.pg.ts
 M src/domains/identity/services/identity.service.ts
 M src/domains/realtime/__tests__/location-packet-guard.test.ts
 M src/domains/realtime/__tests__/transport-concurrency.test.ts
 M src/domains/realtime/__tests__/ws-reliability-transport.test.ts
 M src/domains/realtime/location-packet-guard.ts
 M src/domains/realtime/transport/websocket.ts
 M src/domains/realtime/ws-client.ts
 M src/domains/route/services/route-alignment-engine.ts
 M src/domains/trip/__tests__/cleanup-trip-ordering.test.ts
 M src/domains/trip/__tests__/cross-pillar-lifecycle-integration.test.ts
 M src/domains/trip/__tests__/end-trip-atomicity.test.ts
 M src/domains/trip/__tests__/trip-24h-chaos-endurance.test.ts
 M src/domains/trip/services/trip-cleanup.service.ts
 M src/domains/trip/services/trip-notification.service.ts
 M src/domains/trip/services/trip-orchestrator.ts
 M src/domains/trip/services/trip-validation.service.ts
 M src/hooks/useBusLocation.ts
 M src/lib/__tests__/forensic-remediation-10-fixes.test.ts
 M src/lib/__tests__/observability.test.ts
 M src/lib/__tests__/sre-observability.test.ts
 M src/lib/cleanup-helpers.ts
 M src/lib/firebase-admin.ts
 M src/lib/firebase.ts
 M src/lib/maps/__tests__/location-display-guards.test.ts
 M src/lib/maps/location-display-guards.ts
 M src/lib/maps/route-alignment-engine.ts
 M src/lib/observability/health.ts
 M src/lib/observability/sre/incident-framework.ts
 M src/lib/secure-api-client.ts
 M src/lib/security/api-security.ts
 M src/lib/security/cron-auth.ts
 M src/lib/security/receipt-security.service.ts
 M src/lib/security/validation-schemas.ts
 M src/lib/services/__tests__/fcm-notification-service.test.ts
 M src/lib/services/__tests__/session-activation-concurrency.test.ts
 M src/lib/services/__tests__/trip-snapshot-cache.test.ts
 M src/lib/services/admin-reconcile-bus-loads.ts
 M src/lib/services/fcm-notification-service.ts
 M src/lib/services/location-write-throttle.ts
 M src/lib/services/session-activation.service.ts
 M src/lib/services/trip-lock-service.ts
 M src/lib/services/trip-snapshot-cache.ts
 M supabase/COMPLETE_SCHEMA.sql
 M supabase/PRODUCTION_SYNC.sql
 M supabase/migrations/20261214_forensic_audit_remediation.sql
 D supabase/migrations/20261216_atomic_student_update.sql
 D supabase/migrations/20261216_guard_soft_block.sql
 M tests/live-integration/06-payment-idempotency.spec.ts
 D vitest.config.ts
?? doc-test/01-architecture-map.md
?? doc-test/02-auth-to-trip-lifecycle.md
?? doc-test/03-gps-flow.md
?? doc-test/04-student-tracking-map.md
?? doc-test/05-waiting-flag-pickup-boarding.md
?? doc-test/06-database-sql.md
?? doc-test/07-gps-navigation-optimisations.md
?? doc-test/08-notifications-driver-workload.md
?? doc-test/09-failure-recovery-matrix.md
?? doc-test/10-security-privacy.md
?? doc-test/11-performance-responsibility.md
?? doc-test/12-file-by-file-source-index.md
?? doc-test/13-verified-defects-gaps-uncertainties.md
?? doc-test/14-investigation-coverage.md
?? docker-compose.integration.yml
?? docs/01-trip-lifecycle/11-alpha-release-audit.md
?? docs/01-trip-lifecycle/12-alpha-remediation-ledger.md
?? e2e/admin-bus-inventory.spec.ts
?? e2e/admin-driver-reassignment.spec.ts
?? e2e/admin-fee-configuration.spec.ts
?? e2e/admin-route-management.spec.ts
?? e2e/dispatch-pickup-review.spec.ts
?? e2e/driver-trip-browser.spec.ts
?? e2e/four-role-acceptance.spec.ts
?? e2e/trip-successor-location.spec.ts
?? scripts/gps/__tests__/learn-fixed-routes.test.ts
?? scripts/gps/learn-fixed-routes.ts
?? scripts/profiling/redis-trip-baseline.ts
?? scripts/profiling/trip-fanout-baseline.ts
?? scripts/profiling/trip-gps-acceptance-baseline.sql
?? scripts/profiling/trip-ownership-baseline.sql
?? scripts/profiling/trip-recovery-postgrest.ts
?? scripts/profiling/trip-recovery-snapshot-baseline.sql
?? scripts/staging/pace.ts
?? server/client-ip.test.ts
?? server/client-ip.ts
?? server/offline-queue.test.ts
?? server/rate-limiter.test.ts
?? server/trip-maintenance.test.ts
?? server/trip-maintenance.ts
?? server/websocket-backpressure.test.ts
?? src/app/api/dispatch/pickup-review/route.ts
?? src/app/api/driver/dismiss-flag/route.ts
?? src/app/api/driver/pickup-blocks/route.ts
?? src/app/api/driver/pickup-point/route.ts
?? src/app/api/metrics/route.test.ts
?? src/app/api/payment/receipt/[paymentId]/route.test.ts
?? src/app/api/student/waiting-flag/__tests__/cancellation-ownership.test.ts
?? src/components/maps/DispatchReviewPanel.tsx
?? src/domains/driver/services/profile-update-review.service.ts
?? src/domains/fleet/services/capacity-cache.ts
?? src/domains/gps/__tests__/reconcile-pickup-cleanup.test.ts
?? src/domains/gps/__tests__/recover-pickup-point.test.ts
?? src/domains/gps/services/current-trip-location.ts
?? src/domains/gps/services/pickup-runtime.ts
?? src/domains/gps/services/pickup-transition.ts
?? src/domains/gps/services/reconcile-pickup-cleanup.ts
?? src/domains/gps/services/recover-pickup-point.ts
?? src/domains/gps/services/route-trace-capture.ts
?? src/domains/route/__tests__/pickup-eligibility.test.ts
?? src/domains/route/services/pickup-eligibility.ts
?? src/domains/trip/__tests__/trip-notification-job.test.ts
?? src/lib/__tests__/firebase-emulator-config.test.ts
?? src/lib/client/waiting-flag-location.ts
?? src/lib/driver-trip-client.ts
?? src/lib/firebase-emulator-config.ts
?? src/lib/maps/__tests__/geodesy-parity.test.ts
?? src/lib/maps/geodesy.ts
?? src/lib/observability/gps-timing.ts
?? src/lib/services/deadline-config-sync.ts
?? src/lib/services/driver-display-cache.ts
?? supabase/migrations/20261216010000_atomic_student_update.sql
?? supabase/migrations/20261216020000_guard_soft_block.sql
?? supabase/migrations/20261218_dynamic_pickup.sql
?? supabase/migrations/20261219_trip_end_and_expired_heartbeat.sql
?? supabase/migrations/20261220_trip_lifecycle_order_and_recovery.sql
?? supabase/migrations/20261221_atomic_pickup_actions.sql
?? supabase/migrations/20261222_guarded_bus_configuration.sql
?? supabase/migrations/20261223_pickup_reconciliation.sql
?? supabase/migrations/20261224_gps_ownership_generation.sql
?? supabase/migrations/20261225_trip_notification_claims.sql
?? supabase/migrations/20261226_trip_snapshot_recovery.sql
?? supabase/migrations/20261227_trip_notification_jobs.sql
?? supabase/migrations/20261228_route_repository_schema.sql
?? supabase/migrations/20261229_pickup_boarding_outcomes.sql
?? supabase/migrations/20261230_registered_trip_assignment_fence.sql
?? supabase/migrations/20261231_trip_access_policy_parity.sql
?? supabase/migrations/20270101_trip_notification_legacy_defaults.sql
?? supabase/migrations/20270102_registered_device_grants.sql
?? supabase/migrations/20270103_bounded_trip_maintenance.sql
?? supabase/migrations/20270104_payment_purpose_schema_parity.sql
?? supabase/migrations/20270105_fleet_utilization_counts.sql
?? supabase/migrations/20270106_registered_start_generation.sql
?? supabase/migrations/20270107_atomic_driver_assignment_consistency.sql
?? supabase/migrations/20270108_private_alpha_pickup_eligibility_quota.sql
?? tests/live-integration/fleet-dashboard.mjs
?? tests/live-integration/fleet-utilization.sql
?? tests/live-integration/gps-redis-readiness.mjs
?? tests/live-integration/pickup-boarding-outcome.sql
?? tests/live-integration/pickup-redis-race.spec.ts
?? tests/live-integration/private-pickup-resilience.mjs
?? tests/live-integration/private-pickup-runtime.mjs
?? tests/live-integration/realtime-slow-socket.mjs
?? tests/live-integration/relay-redis-subscriptions.mjs
?? tests/live-integration/route-trace-capture.mjs
?? tests/live-integration/trip-end-and-heartbeat.sql
?? tests/live-integration/trip-gps-generation.mjs
?? tests/live-integration/trip-lifecycle-concurrency.mjs
?? tests/live-integration/trip-location-fencing.mjs
?? tests/live-integration/trip-location-postgres-crash.mjs
?? tests/live-integration/trip-maintenance-concurrency.mjs
?? tests/live-integration/trip-maintenance.sql
?? tests/live-integration/trip-notification-recovery.sql
?? tests/live-integration/trip-role-boundaries.sql
?? vitest.config.mts
```

## Final production engineering and private alpha decision — 23 December 2026

**Disposition: NO-GO for private alpha.** Local source checks are green, but cycle-scoped academic policy revisions are not implemented, the production bundle check is warning-bearing, and no authenticated browser, provider, database-upgrade, or multi-instance runtime qualification was possible in this environment.

This addendum records the final state for this pass. It preserves the earlier audit history and the in-progress pickup corrections. No files were staged; no commit, push, deployment, hosted database write, or external payment was performed.

### A — Payment integrity and recovery

- Fee and payment amounts use positive INR values with paise-safe precision. Online order creation persists an authoritative amount, duration, session, and fee snapshot before checkout. It now requires an explicit duration. Capture processing rejects absent or inconsistent trusted session/duration facts into `Captured_Pending_Review` and does not grant an entitlement from them.
- Offline approval requires a matching recorded fee snapshot and session, writes the stable offline ledger entry before activating identity/seat state, and fails closed if that durable write fails. Approval no longer creates a synthetic completed online transaction or substitutes ₹50,000, zero, a current year, or a one-year duration.
- Payment transaction and analytics readers reject incomplete completed rows. Reporting paginates beyond the PostgREST default page and refuses partial revenue. Refund webhooks reject absent, zero, unsafe, or non-paise refund amounts. Migration `20270109_payment_analytics_reject_invalid_completed_rows.sql` makes the aggregate RPC reject invalid completed ledger rows.
- Unit coverage includes snapshot validation, provider-owner/session matching, completed-online approval rejection, payment races, capture review states, and reporting aggregates. Razorpay test-mode capture, delayed webhooks, provider refunds, receipts, and hosted ledger behavior were not exercised.

### B — Academic lifecycle and policy revisions

- Direct global deadline changes now return a revision-required conflict while active student or in-flight application records depend on the policy. The retroactive cascade function is disabled in migration `20270108_disable_retroactive_academic_cascade.sql`; a failed settings read/write no longer appears as a successful update.
- **Release blocker:** the requested cycle-scoped, effective-dated academic policy revision model is still absent. The live setting remains global; there is no durable policy revision identity on each application/payment/student, nor one atomic transaction that selects the revision for a cycle and protects the submission-versus-revision race. The conflict guard reduces accidental retroactive rewrites but does not satisfy the revision requirement.

### C — Bus-fee revisions and immutable snapshots

- Fee history is no longer truncated to three entries. Fee writes validate positive paise-safe amounts and retain revision metadata. Online orders carry immutable fee snapshots with amount, duration, revision, effective timestamp, and capture time; snapshot readers reject malformed timestamps.
- **Release blocker:** fee writes still pass through multiple global settings endpoints backed by read/merge/upsert. They do not share a database compare-and-swap or lock, and the fee revision is not scoped to an effective academic cycle. Concurrent administrator updates can race. Historical transaction snapshots remain the authority for an existing order, but the complete fee revision model is not production-qualified.

### D — Identity, application, and staff workflows

Application submit/approval paths check the exact payment owner, provider identifiers, amount, fee snapshot, and session before they change entitlement state. Staff authorization and lifecycle behavior have unit coverage in the repository suite. Authenticated student, driver, moderator, and administrator browser journeys were not executed, so role isolation, actual Firebase claims, notifications, document access, and staff-facing correction flows remain unverified in a running application.

### E — Fleet, transport allocation, and trip lifecycle

The preserved worktree contains the prior bus, driver, assignment, trip start/end, cleanup, migration, and pickup-transition corrections. The final unit suite passes across those source paths. No local PostgreSQL engine/client was available to apply the forward migrations or exercise lock ordering, capacity changes, reassignment, idempotent end, and rollback against a real schema. Hosted migration ordering and effective grants remain unverified.

### F — GPS, pickup, and realtime operation

The preserved GPS, waiting-flag, pickup-review, and realtime changes remain in place and are included in the green unit suite. No local Redis/WebSocket-backed browser run or two-application-instance race test was performed. This does not qualify handover fencing, stale marker recovery, pickup recovery after publication failure, slow-socket behavior, device shift changes, or field GPS behavior.

### G — Verification record and environment limits

| Check | Result |
| --- | --- |
| Full unit suite | `npm run test:run`: **102 files passed, 811 tests passed**. |
| ESLint | `npm run lint`: passed. |
| TypeScript | `npx tsc --noEmit`: passed. |
| Production build | Default Turbopack build stopped before compilation because the sandbox denied creation of a junction under `.next`. `npx next build --webpack` exited 0 and compiled, type-checked, and generated 229 static pages using local-only backend placeholders. It logged unavailable local academic settings and a missing `(landing)` client-reference manifest during standalone trace copying. Treat this as a warning-bearing build, not a clean packaged deployment result. |
| Browser suite | `npm run test:e2e -- --list` discovered **86 tests**. Execution was not attempted: no app was listening at `127.0.0.1:3000` (connection refused), and starting the live suite against the repository's external service configuration would not be a safe local verification. |
| Database/migrations | Docker client exists but its daemon is unavailable; `psql` and `supabase` CLIs are absent. SQL migrations were not executed locally or against hosted Supabase. |
| Runtime | Host Node is **26.2.0**, while `package.json` requires **Node 22.x**. No Node 22 runtime manager or installation was available. The build result therefore does not qualify the declared production runtime. |
| Worktree handling | Branch `main`, baseline HEAD `c75519edb756655c8f687362c4427057f3984063`. Final tracked/untracked inventory: **0 staged** (194 modified, 3 deleted, 118 untracked). Existing work was preserved; no commit, push, deployment, or hosted mutation occurred. |

The following gates remain open before any private alpha: implement and migrate the effective-dated academic revision model with atomic cycle selection; introduce one concurrency-safe fee revision write path; apply and verify all migrations on fresh and upgraded local PostgreSQL; build and run under Node 22; resolve the standalone trace warning; execute authenticated four-role browser journeys against isolated local services; and complete Razorpay test-mode, Redis/WebSocket, and multi-instance handover qualification. Until those checks produce evidence, the application is **not approved for alpha use**.

## Final scope correction and verification addendum

This addendum supersedes the pickup-policy conclusions in the prior final alpha-gate entries above. Those entries are retained as historical record; they no longer describe the current pickup implementation. The user’s final scope correction removed the named-stop-only rule, the cumulative two-request-per-trip quota, and `PT430`.

### Corrected pickup behavior

- `src/app/api/student/waiting-flag/route.ts` again uses the existing continuous route-corridor projection and direction-aware approach window. Student eligibility is checked with `projectPointToRouteCorridor`; approach, already-passed and upstream decisions use `checkApproachingBusWindow`. Stop proximity remains the existing helper’s fallback when route geometry is unavailable; named stops are not mandatory admission points. The route engine and its canonical geometry were not redesigned.
- The reliability work remains: a current-trip-owned database GPS fix is used, stale or implausibly future bus fixes are rejected, and the private pickup point is removed if its database request cannot be saved. Retry of an already active request reuses the persisted request. Database uniqueness and trip-row serialization protect one active request per student/trip.
- `supabase/COMPLETE_SCHEMA.sql` and `supabase/PRODUCTION_SYNC.sql` implement the existing 30-second cooldown (`PT429`) and active-request checks. The new per-trip counter and `PT430` behavior were removed. Historical migrations were preserved rather than rewritten.
- Student bus and waiting-page request payloads again use their prior selected-stop/route-stop metadata behavior; these names do not gate server eligibility. Pickup tests again accept a valid between-stop corridor position and cover stale GPS, direction/approach, retry, and the 30-second cooldown.
- Removed the scope-only named-stop evaluator, its dedicated test, and the new quota migration. Updated source files include the waiting-flag handler and tests, the two student page callers, canonical/final SQL snapshots, and the pickup integration SQL. No route-alignment engine or static route geometry file was changed for this correction.

### Verification on the corrected worktree

- Full Vitest suite, Node 22.24.0 disposable builder: **99 files passed; 804 tests passed; 0 failed; 0 skipped**. Command: `node node_modules/vitest/vitest.mjs run --config vitest.config.mts --maxWorkers=2 --reporter=dot --silent` in the isolated builder with the current concurrency test mounted read-only.
- Focused pickup suite, Node 26.2.0: **3 files and 23 tests passed** (geofence validation, concurrency, and cancellation ownership).
- `npm run lint`: passed. `npx tsc --noEmit`: passed. `git diff --check`: passed (Git printed only its configured LF-to-CRLF normalization warnings).
- Production Next.js builder image, Node 22.24.0: compilation and TypeScript checks passed; 229 static pages generated. The disposable web image reported healthy; `GET /api/health?liveness=1` and `GET /` returned HTTP 200. The relay image built successfully. No authenticated current-image WSS test with Redis was completed.
- Disposable local PostgreSQL 17 checks: `COMPLETE_SCHEMA.sql` installed; corrected `PRODUCTION_SYNC.sql` ran twice; `pickup-boarding-outcome.sql`, `trip-role-boundaries.sql`, `trip-maintenance.sql`, `trip-end-and-heartbeat.sql`, `trip-notification-recovery.sql`, and `fleet-utilization.sql` passed. A schema dump restored to a second local database. A two-client database race ended with exactly one active request; this verifies uniqueness/serialization, not a cumulative quota. No hosted database was contacted or changed.
- Authenticated browser role workflows were not rerun against the corrected final images: the local Firebase Auth emulator, local persona file, and required E2E environment were unavailable. Actual FCM delivery and payment/webhook/refund provider workflows were not exercised. The final relay was build-checked but not qualified with live Redis/PostgreSQL readiness and authenticated WSS. The controlled 1-to-50 bus / 1-to-500 student workload and route field-accuracy review also remain unverified.

### Alpha decision

**NO-GO — critical engineering verification remains.** The corrected pickup contract and local unit, SQL, build, and web liveness checks pass. Release qualification still needs authenticated student/driver/dispatch/admin workflows on the final images with representative local services, final relay/WSS readiness, the actual migration upgrade path and restore rehearsal, and measured load/recovery checks. Provider-backed flows need evidence or enforced exclusions before they are represented as qualified. This decision does not depend on future route-engine redesign; field validation and institutional route approval are separately outstanding operational inputs.

### Git state at this addendum

Branch: `main`. HEAD: `c75519edb756655c8f687362c4427057f3984063`. Exact current worktree inventory: **166 modified, 3 deleted, 112 untracked, 0 staged (281 status entries)**. The inventory includes the broader existing in-progress worktree, not only this scope correction. No commit was created, and no hosted data or schema was changed.

```text
 M .dockerignore
 M .env.example
 M Dockerfile
 M docker-compose.prod.yml
 M docker-compose.yml
 M docs/01-trip-lifecycle/01-architecture-and-dataflow.md
 M docs/01-trip-lifecycle/05-state-machine-and-cleanup.md
 M docs/01-trip-lifecycle/10-gps-audit-and-route-alignment-reports.md
 M docs/01-trip-lifecycle/README.md
 M docs/05-operations-and-observability/02-incident-runbooks.md
 M docs/06-evidence-and-verification/06-alpha-reliability-review.md
 M e2e/bus-isolation.spec.ts
 M e2e/driver-authorization.spec.ts
 M e2e/failure-injection.spec.ts
 M e2e/helpers.ts
 M e2e/live-marker.spec.ts
 M e2e/multi-user-browser.spec.ts
 M e2e/reconnect-recovery.spec.ts
 M e2e/trip-lifecycle-integrated.spec.ts
 M e2e/trip-resilience.spec.ts
 M e2e/waiting-flag-lifecycle.spec.ts
 M grafana/dashboards/04-fleet-operations-dashboard.json
 M next-env.d.ts
 M next.config.ts
 M nginx/nginx.conf
 M scripts/staging/agents.ts
 M scripts/staging/lib.ts
 M scripts/staging/master-simulation.ts
 M scripts/staging/orchestrator.ts
 M scripts/staging/personas.ts
 M scripts/staging/ws-agent.ts
 M server/Dockerfile
 M server/health-service.ts
 M server/index.ts
 M server/metrics-service.ts
 M server/offline-queue.ts
 M server/privileged-guard.test.ts
 M server/rate-limiter.ts
 M server/redis-broadcast.ts
 M server/redis-client.ts
 M server/redis-pubsub.ts
 M server/socket-router.ts
 M server/websocket-server.test.ts
 M server/websocket-server.ts
 M src/app/(marketing)/privacy-policy/page.tsx
 M src/app/(marketing)/terms-and-conditions/page.tsx
 M src/app/admin/buses/add/page.tsx
 M src/app/admin/buses/edit/[id]/page.tsx
 M src/app/admin/fleet-map/page.tsx
 M src/app/admin/routes/add/page.tsx
 M src/app/admin/routes/edit/[id]/page.tsx
 M src/app/admin/settings/page.tsx
 M src/app/api/ack-waiting/route.ts
 M src/app/api/admin/reassign-students/route.ts
 M src/app/api/admin/rollback-reassignment/route.ts
 M src/app/api/buses/[id]/route.ts
 M src/app/api/buses/capacity/route.ts
 M src/app/api/buses/create/route.ts
 M src/app/api/buses/route.ts
 M src/app/api/buses/update/route.ts
 M src/app/api/cron/cleanup-stale-locks/route.ts
 M src/app/api/driver/ack-flag/__tests__/ack-flag-auth.test.ts
 M src/app/api/driver/ack-flag/route.ts
 M src/app/api/driver/available-buses/route.ts
 M src/app/api/driver/check-active-trip/route.ts
 M src/app/api/driver/dashboard-data/route.ts
 M src/app/api/driver/device-session/__tests__/device-session.test.ts
 M src/app/api/driver/device-session/route.ts
 M src/app/api/driver/end-journey-v2/route.ts
 M src/app/api/driver/handle-profile-update/route.ts
 M src/app/api/driver/heartbeat/route.ts
 M src/app/api/driver/initiate-trip/route.ts
 M src/app/api/driver/mark-boarded/__tests__/mark-boarded-expiry.test.ts
 M src/app/api/driver/mark-boarded/route.ts
 M src/app/api/driver/respond-wait/route.ts
 M src/app/api/feedback/[id]/mark-forwarded/route.ts
 M src/app/api/feedback/[id]/mark-read/route.ts
 M src/app/api/fleet/assign-drivers/route.ts
 M src/app/api/fleet/assign-routes/route.ts
 M src/app/api/fleet/live-status/route.ts
 M src/app/api/health/route.ts
 M src/app/api/location/update/route.ts
 M src/app/api/metrics/json/route.ts
 M src/app/api/metrics/route.ts
 M src/app/api/moderator/handle-profile-update/route.ts
 M src/app/api/payment/receipt/[paymentId]/route.ts
 M src/app/api/reassignment-logs/rollback/route.ts
 M src/app/api/settings/deadline-config/route.ts
 M src/app/api/student/check-active-trip/route.ts
 M src/app/api/student/dashboard-data/route.ts
 M src/app/api/student/trip-status/route.ts
 M src/app/api/student/waiting-flag/__tests__/concurrency.test.ts
 M src/app/api/student/waiting-flag/__tests__/geofence-validation.test.ts
 M src/app/api/student/waiting-flag/route.ts
 M src/app/driver/layout.tsx
 M src/app/driver/live-tracking/page.tsx
 M src/app/driver/trip/start/page.tsx
 M src/app/e2e-signin/page.tsx
 M src/app/manifest.ts
 M src/app/moderator/driver-assignment/page.tsx
 M src/app/moderator/fleet-map/page.tsx
 M src/app/student/bus/page.tsx
 M src/app/student/track-bus/page.tsx
 M src/app/student/waiting/page.tsx
 M src/components/assignment/ReassignmentHistoryModal.tsx
 M src/components/maps/FleetMap.tsx
 M src/domains/admin/services/config.service.ts
 M src/domains/application/__tests__/academic-allocation-chaos-integrity.test.ts
 M src/domains/application/__tests__/cross-pillar-lifecycle-integration.test.ts
 M src/domains/fleet/repositories/fleet.repository.pg.ts
 M src/domains/gps/__tests__/architecture-verification.test.ts
 M src/domains/gps/__tests__/gps-persistence.test.ts
 M src/domains/gps/__tests__/stop-dwell.service.test.ts
 M src/domains/gps/services/gps-persistence.service.ts
 M src/domains/gps/services/gps-pipeline.service.ts
 M src/domains/gps/services/gps-redis-guard.ts
 M src/domains/gps/services/gps.service.ts
 M src/domains/gps/services/stop-dwell.service.ts
 M src/domains/gps/services/types.ts
 M src/domains/identity/repositories/fcm-token.repository.pg.ts
 M src/domains/identity/services/identity.service.ts
 M src/domains/realtime/__tests__/location-packet-guard.test.ts
 M src/domains/realtime/__tests__/transport-concurrency.test.ts
 M src/domains/realtime/__tests__/ws-reliability-transport.test.ts
 M src/domains/realtime/location-packet-guard.ts
 M src/domains/realtime/transport/websocket.ts
 M src/domains/realtime/ws-client.ts
 M src/domains/route/services/route-alignment-engine.ts
 M src/domains/trip/__tests__/cleanup-trip-ordering.test.ts
 M src/domains/trip/__tests__/cross-pillar-lifecycle-integration.test.ts
 M src/domains/trip/__tests__/end-trip-atomicity.test.ts
 M src/domains/trip/__tests__/trip-24h-chaos-endurance.test.ts
 M src/domains/trip/services/trip-cleanup.service.ts
 M src/domains/trip/services/trip-notification.service.ts
 M src/domains/trip/services/trip-orchestrator.ts
 M src/domains/trip/services/trip-validation.service.ts
 M src/hooks/useBusLocation.ts
 M src/lib/__tests__/forensic-remediation-10-fixes.test.ts
 M src/lib/__tests__/observability.test.ts
 M src/lib/__tests__/sre-observability.test.ts
 M src/lib/cleanup-helpers.ts
 M src/lib/firebase-admin.ts
 M src/lib/firebase.ts
 M src/lib/maps/__tests__/location-display-guards.test.ts
 M src/lib/maps/location-display-guards.ts
 M src/lib/maps/route-alignment-engine.ts
 M src/lib/observability/health.ts
 M src/lib/observability/sre/incident-framework.ts
 M src/lib/secure-api-client.ts
 M src/lib/security/api-security.ts
 M src/lib/security/cron-auth.ts
 M src/lib/security/receipt-security.service.ts
 M src/lib/security/validation-schemas.ts
 M src/lib/services/__tests__/fcm-notification-service.test.ts
 M src/lib/services/__tests__/session-activation-concurrency.test.ts
 M src/lib/services/__tests__/trip-snapshot-cache.test.ts
 M src/lib/services/admin-reconcile-bus-loads.ts
 M src/lib/services/fcm-notification-service.ts
 M src/lib/services/location-write-throttle.ts
 M src/lib/services/session-activation.service.ts
 M src/lib/services/trip-lock-service.ts
 M src/lib/services/trip-snapshot-cache.ts
 M supabase/COMPLETE_SCHEMA.sql
 M supabase/PRODUCTION_SYNC.sql
 M supabase/migrations/20261214_forensic_audit_remediation.sql
 D supabase/migrations/20261216_atomic_student_update.sql
 D supabase/migrations/20261216_guard_soft_block.sql
 M tests/live-integration/06-payment-idempotency.spec.ts
 D vitest.config.ts
?? doc-test/01-architecture-map.md
?? doc-test/02-auth-to-trip-lifecycle.md
?? doc-test/03-gps-flow.md
?? doc-test/04-student-tracking-map.md
?? doc-test/05-waiting-flag-pickup-boarding.md
?? doc-test/06-database-sql.md
?? doc-test/07-gps-navigation-optimisations.md
?? doc-test/08-notifications-driver-workload.md
?? doc-test/09-failure-recovery-matrix.md
?? doc-test/10-security-privacy.md
?? doc-test/11-performance-responsibility.md
?? doc-test/12-file-by-file-source-index.md
?? doc-test/13-verified-defects-gaps-uncertainties.md
?? doc-test/14-investigation-coverage.md
?? docker-compose.integration.yml
?? docs/01-trip-lifecycle/11-alpha-release-audit.md
?? docs/01-trip-lifecycle/12-alpha-remediation-ledger.md
?? e2e/admin-bus-inventory.spec.ts
?? e2e/admin-driver-reassignment.spec.ts
?? e2e/admin-fee-configuration.spec.ts
?? e2e/admin-route-management.spec.ts
?? e2e/dispatch-pickup-review.spec.ts
?? e2e/driver-trip-browser.spec.ts
?? e2e/four-role-acceptance.spec.ts
?? e2e/trip-successor-location.spec.ts
?? scripts/gps/__tests__/learn-fixed-routes.test.ts
?? scripts/gps/learn-fixed-routes.ts
?? scripts/profiling/redis-trip-baseline.ts
?? scripts/profiling/trip-fanout-baseline.ts
?? scripts/profiling/trip-gps-acceptance-baseline.sql
?? scripts/profiling/trip-ownership-baseline.sql
?? scripts/profiling/trip-recovery-postgrest.ts
?? scripts/profiling/trip-recovery-snapshot-baseline.sql
?? scripts/staging/pace.ts
?? server/client-ip.test.ts
?? server/client-ip.ts
?? server/offline-queue.test.ts
?? server/rate-limiter.test.ts
?? server/trip-maintenance.test.ts
?? server/trip-maintenance.ts
?? server/websocket-backpressure.test.ts
?? src/app/api/dispatch/pickup-review/route.ts
?? src/app/api/driver/dismiss-flag/route.ts
?? src/app/api/driver/pickup-blocks/route.ts
?? src/app/api/driver/pickup-point/route.ts
?? src/app/api/metrics/route.test.ts
?? src/app/api/payment/receipt/[paymentId]/route.test.ts
?? src/app/api/student/waiting-flag/__tests__/cancellation-ownership.test.ts
?? src/components/maps/DispatchReviewPanel.tsx
?? src/domains/driver/services/profile-update-review.service.ts
?? src/domains/fleet/services/capacity-cache.ts
?? src/domains/gps/__tests__/reconcile-pickup-cleanup.test.ts
?? src/domains/gps/__tests__/recover-pickup-point.test.ts
?? src/domains/gps/services/current-trip-location.ts
?? src/domains/gps/services/pickup-runtime.ts
?? src/domains/gps/services/pickup-transition.ts
?? src/domains/gps/services/reconcile-pickup-cleanup.ts
?? src/domains/gps/services/recover-pickup-point.ts
?? src/domains/gps/services/route-trace-capture.ts
?? src/domains/trip/__tests__/trip-notification-job.test.ts
?? src/lib/__tests__/firebase-emulator-config.test.ts
?? src/lib/client/waiting-flag-location.ts
?? src/lib/driver-trip-client.ts
?? src/lib/firebase-emulator-config.ts
?? src/lib/maps/__tests__/geodesy-parity.test.ts
?? src/lib/maps/geodesy.ts
?? src/lib/observability/gps-timing.ts
?? src/lib/services/deadline-config-sync.ts
?? src/lib/services/driver-display-cache.ts
?? supabase/migrations/20261216010000_atomic_student_update.sql
?? supabase/migrations/20261216020000_guard_soft_block.sql
?? supabase/migrations/20261218_dynamic_pickup.sql
?? supabase/migrations/20261219_trip_end_and_expired_heartbeat.sql
?? supabase/migrations/20261220_trip_lifecycle_order_and_recovery.sql
?? supabase/migrations/20261221_atomic_pickup_actions.sql
?? supabase/migrations/20261222_guarded_bus_configuration.sql
?? supabase/migrations/20261223_pickup_reconciliation.sql
?? supabase/migrations/20261224_gps_ownership_generation.sql
?? supabase/migrations/20261225_trip_notification_claims.sql
?? supabase/migrations/20261226_trip_snapshot_recovery.sql
?? supabase/migrations/20261227_trip_notification_jobs.sql
?? supabase/migrations/20261228_route_repository_schema.sql
?? supabase/migrations/20261229_pickup_boarding_outcomes.sql
?? supabase/migrations/20261230_registered_trip_assignment_fence.sql
?? supabase/migrations/20261231_trip_access_policy_parity.sql
?? supabase/migrations/20270101_trip_notification_legacy_defaults.sql
?? supabase/migrations/20270102_registered_device_grants.sql
?? supabase/migrations/20270103_bounded_trip_maintenance.sql
?? supabase/migrations/20270104_payment_purpose_schema_parity.sql
?? supabase/migrations/20270105_fleet_utilization_counts.sql
?? supabase/migrations/20270106_registered_start_generation.sql
?? supabase/migrations/20270107_atomic_driver_assignment_consistency.sql
?? tests/live-integration/fleet-dashboard.mjs
?? tests/live-integration/fleet-utilization.sql
?? tests/live-integration/gps-redis-readiness.mjs
?? tests/live-integration/pickup-boarding-outcome.sql
?? tests/live-integration/pickup-redis-race.spec.ts
?? tests/live-integration/private-pickup-resilience.mjs
?? tests/live-integration/private-pickup-runtime.mjs
?? tests/live-integration/realtime-slow-socket.mjs
?? tests/live-integration/relay-redis-subscriptions.mjs
?? tests/live-integration/route-trace-capture.mjs
?? tests/live-integration/trip-end-and-heartbeat.sql
?? tests/live-integration/trip-gps-generation.mjs
?? tests/live-integration/trip-lifecycle-concurrency.mjs
?? tests/live-integration/trip-location-fencing.mjs
?? tests/live-integration/trip-location-postgres-crash.mjs
?? tests/live-integration/trip-maintenance-concurrency.mjs
?? tests/live-integration/trip-maintenance.sql
?? tests/live-integration/trip-notification-recovery.sql
?? tests/live-integration/trip-role-boundaries.sql
?? vitest.config.mts
```
