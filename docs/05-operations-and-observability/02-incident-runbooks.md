# Domain 05 — Incident response and controlled alpha operations

## Classification and escalation

Assess affected roles and fleet scope, duration, integrity, and whether dispatch has a safe fallback. Reclassify when those facts change.

| Level | Operational impact | Proposed acknowledgement | Proposed update interval |
| --- | --- | ---: | ---: |
| P0 | Widespread loss of core transport without safe fallback, serious privacy breach, fleet-scale ownership or journey-accounting failure, or significant confirmed financial corruption. | 5 min | 15 min |
| P1 | Major fleet, trip start/end or dispatch impairment, including widespread location loss with a safe fallback. | 15 min | 30 min |
| P2 | Limited functional degradation while transport continues safely, including limited financial, reporting or messaging failure with integrity intact. | 60 min | 60 min |
| P3 | Cosmetic, informational or low-impact anomaly. | 8 hours | 8 hours while open |

The university has yet to approve these targets and coverage hours. Record start and detection times separately. Acknowledgement records receipt and ownership. Assign an incident commander for P0/P1 and record them in the approved incident system. The commander sets containment and recovery objectives and records mitigation, recovery, resolution and post-incident review separately.

Dispatch contacts the university-designated technical on-call through the approved channel and uses the designated backup if acknowledgement is missed. Dispatch uses the approved emergency escalation contact when transport safety requires it. Before the pilot, record the actual pilot owner, dispatch lead, technical on-call and backup, commander assignment, emergency contact, support channel and hours.

The incident tracker accepts caller-supplied severity. Its impact helper classifies operator-assessed facts, and the declaration logs manual escalation metadata. The admin/moderator endpoint reads process-local records. Prometheus critical and warning alerts go through Alertmanager to the authenticated in-app administrator notification receiver. Verify that the notification appears, as the receiver can return HTTP 200 with zero processed or a forwarding failure. Incident declarations and alert labels do not automatically page people or assign severity. [Incident framework](../../src/lib/observability/sre/incident-framework.ts), [incident endpoint](../../src/app/api/sre/incidents/route.ts), [Alertmanager configuration](../../alertmanager/alertmanager.yml), [receiver](../../src/app/api/admin/alerts/route.ts)

## Pilot intake and deployment

Record the pilot window and bus cohort, support and fallback procedures, deployment and rollback owners, actual deployed revision, both image digests, rollback image pair and database head. Prove backup restore and both image pairs against the upgraded schema before rollout. The planned incremental sequence from hosted head `20270102` is `20270103`, `20270104`, `20270105`, `20270106`, subject to separate approval and actual head verification.

Verify Firebase and Supabase credentials from the approved secret store. Configure ordinary and private Redis separately, `CRON_SECRET`, `TRIP_MAINTENANCE_ORIGIN`, `WS_PRIVILEGED_TOKEN`, trusted NGINX relay-facing address, `METRICS_SECRET` and `AM_WEBHOOK_SECRET` on the appropriate services. Keep provider setup within the approved scope. Check health, signed WSS, role permissions, snapshots, monitoring freshness and scheduled maintenance before admitting participants.

Each command block has an action classification. Confirm the environment, target and approval before any state-changing operation.

## SRE-01 — Stranded driver trip

1. Confirm exact bus, driver and trip in the authenticated fleet view. Use the SRE-03 query to confirm pointer, generation, registered device, last accepted fix and expiry. A timed-out start or end can have committed. Check authoritative state before another mutation.
2. Ask the owner to restore live tracking on the registered device when safely stopped. **APPROVAL REQUIRED** for any operator-directed mutation. If the driver intends to end the trip, use the ordinary exact-trip End Trip action and reconcile the response.
3. If the device cannot recover and the bus is operating, use the university-approved dispatch fallback and escalate. Check the bounded maintenance worker and let only an eligible stale trip reap. Escalate an unresolved trip to the application owner.
4. Verify current trip, student and fleet snapshots after reconciliation, including the appropriate marker state. Record the outcome. Keep trip rows, pointers and generations under the application's transactional authority.

## SRE-02 — Redis outage and recovery

Production Compose declares ordinary `redis`, relay `ws1`, web `nextjs` and `nginx`. Supabase/PostgREST is an external dependency. Private Redis is provisioned separately and addressed via `PICKUP_REDIS_URL`. Compose does not name that service. [Production Compose](../../docker-compose.prod.yml), [pickup runtime](../../src/domains/gps/services/pickup-runtime.ts)

**READ-ONLY DIAGNOSTIC.** On the verified deployment host:

```bash
docker compose -f docker-compose.prod.yml config --services
docker compose -f docker-compose.prod.yml ps redis ws1 nextjs nginx
docker compose -f docker-compose.prod.yml logs --tail 50 redis ws1 nextjs nginx
docker compose -f docker-compose.prod.yml exec -T redis redis-cli --no-auth-warning PING
curl -fsS 'https://<approved-host>/api/health?liveness=1'
curl -sS 'https://<approved-host>/api/health'
curl -sS 'https://<approved-operator-host>/health/ready'
```

Review logs only in the restricted console. Check all web dependency fields even with HTTP 200. Use relay readiness for ordinary Redis and relay dependencies. Check PostgreSQL/PostgREST in the authorized provider console. From an authenticated private Redis console run **READ-ONLY DIAGNOSTIC** `PING`, `INFO memory`, `INFO persistence` and `CONFIG GET appendonly save maxmemory-policy`. Expect AOF off, an empty save schedule and the approved no-eviction policy. A healthy ordinary Redis check does not establish private Redis health.

An absent or unreachable ordinary Redis dependency returns HTTP 503 on production web and relay readiness while process liveness can remain healthy. Production GPS admission rejects new fixes when its Redis coordination is unavailable. The process-local GPS guard is available only in development and test, and its readiness is degraded. Students may see stale or missing data. Drivers should confirm accepted tracking and dispatch should verify status through the authorized snapshot and manual fallback. Private Redis failure makes dependent pickup operations unavailable. PostgreSQL continues to own trip, pickup and boarding outcomes. Treat Redis connection failure differently from a confirmed missing point, and follow the exact application orphan recovery or an authorized dispatch disposition. [Missing-point recovery](../../src/domains/gps/services/recover-pickup-point.ts)

**SAFE RESTART, APPROVAL REQUIRED.** Recover only the affected dependency with its existing deployment configuration. For a stopped ordinary Redis use `docker compose -f docker-compose.prod.yml start redis`. For a confirmed Redis failure that requires a restart use `docker compose -f docker-compose.prod.yml restart redis`. The private Redis owner uses its separate deployment procedure and preserves its non-persistent, no-eviction settings. Allow relay reconnection before considering `docker compose -f docker-compose.prod.yml restart ws1` for a relay that has failed to recover. Verify readiness, authenticated socket reconnection, current snapshots and a new accepted fix. Check that bounded pickup cleanup and scheduled maintenance resume. Do not change persistence or evict live points to relieve pressure.

## SRE-03 — Stale or incorrect marker

In the authorized fleet view, a valid fix up to 15 seconds old is live, up to 60 seconds is stale, and older or absent is no signal. Compare with the student snapshot using an approved test user. Reconcile after device loss, relay/Redis recovery or browser refresh. Verify the exact trip and generation after end or a successor start. Old predecessor frames must leave the current marker unchanged. [Fleet API](../../src/app/api/fleet/live-status/route.ts), [student snapshot API](../../src/app/api/student/trip-status/route.ts)

**READ-ONLY DIAGNOSTIC.** Bind the verified bus identifier as `bus_id` in psql or use an equivalent client parameter. Keep identifiers in the restricted incident record.

```sql
BEGIN READ ONLY;
SELECT t.trip_id, t.bus_id, t.driver_id, t.status, t.ownership_generation,
       t.last_heartbeat, t.expires_at, l.fix_time AS last_accepted_fix,
       statement_timestamp() - l.fix_time AS fix_age,
       b.active_trip_id = t.trip_id::text AS matches_bus_pointer,
       t.expires_at > statement_timestamp() AS unexpired,
       EXISTS (
         SELECT 1 FROM public.device_sessions d
         WHERE d.user_id = t.driver_id AND d.feature = 'driver_location_share'
           AND d.device_id = t.device_id AND d.expires_at > statement_timestamp()
       ) AS matches_registered_device
FROM public.active_trips t
JOIN public.buses b ON b.id = t.bus_id
LEFT JOIN public.trip_live_locations l ON l.trip_id = t.trip_id
WHERE t.bus_id = :'bus_id';
COMMIT;
```

The current-fix row is ephemeral. The `current_trip_live_locations` view filters to unexpired active trips. Historic fixes cannot be reconstructed unless deliberately captured. Use SRE-01 for device or trip recovery. Verify the configured relay's authorized `POST /api/cron/cleanup-stale-locks?scope=trip` succeeds about every 60 seconds and monitor the last-success timestamp and cleanup age. Escalate a marker that persists after authoritative end or reappears after successor reconciliation. [Canonical schema](../../supabase/COMPLETE_SCHEMA.sql), [relay scheduler](../../server/trip-maintenance.ts)

## SRE-04 — Uncertain payment or refund

**READ-ONLY DIAGNOSTIC.** In the approved Razorpay console, match the correct test/live account, provider payment and order IDs, captured status, integer paise, INR, refund ID and provider status. Match the authoritative order, student owner, fee purpose and academic session, immutable ledger record and reconciliation identity. Keep credentials in the approved secret store and out of command arguments, shell history and tickets.

The provider sends signed events to `POST /api/payment/webhook/razorpay`. The authenticated owner recovery `GET /api/payment/recover` can commit reconciliation. The cron-authenticated `GET /api/cron/payment-reconciliation` is a multi-record worker scheduled in Vercel config, and unsuitable for manually resolving one payment. **APPROVAL REQUIRED** for operator-directed replay or reconciliation. Use the same provider IDs. Admin-only `POST /api/admin/payments/reconcile` action `reconcile` handles eligible captured records pending review using internal payment ID, session years and audit evidence. Action `confirm_refund` records an independently confirmed refund using the internal payment ID, external refund reference and amount in rupees. It does not issue the refund. Verify ledger and entitlement before confirming receipt availability. [Webhook](../../src/app/api/payment/webhook/razorpay/route.ts), [recovery](../../src/app/api/payment/recover/route.ts), [admin API](../../src/app/api/admin/payments/reconcile/route.ts)

| Situation | Safe decision |
| --- | --- |
| Captured with missing/delayed webhook | Verify the original order and provider delivery. Use approved owner recovery or authorized provider redelivery of the original event. |
| Duplicate or timeout | Verify the existing ledger outcome, reuse original identifiers and verify one committed result. |
| Invalid signature | Treat the event as untrusted. Check endpoint and secret configuration and obtain a legitimate provider delivery. |
| Amount, currency, owner or session mismatch | Hold activation and escalate with restricted evidence. |
| Authorized only | Keep pending and verify actual capture before entitlement or receipt. |
| Refund pending | Check the same provider reference and retain review status. |
| Refund processed with ledger delayed | Use the approved recorded-outcome path or verified redelivery once. Check cumulative versus partial refund state. |
| App or database unavailable | Preserve references and recheck provider and ledger after recovery before retrying. Use the approved dispatch fallback. |

Sandbox capture, refund and provider-originated delivery require an authorized test account and staging webhook target. [Razorpay webhook testing](https://razorpay.com/docs/webhooks/validate-test/)

## SRE-05 — Database connection pressure

Check app/PostgREST errors and provider CPU, memory, IO and connection saturation. Confirm actual pooling mode and endpoint in deployment metadata. The app uses Supabase/PostgREST HTTP. Database backend waits are separate from waiting clients at a managed pooler. Use the authorized pooler dashboard for client wait statistics.

**READ-ONLY DIAGNOSTIC.** Use a restricted stats account. These queries omit SQL text and parameters.

```sql
BEGIN READ ONLY;
SELECT current_setting('max_connections')::integer AS backend_limit,
       count(*) AS client_backends,
       count(*) FILTER (WHERE state = 'active') AS active,
       count(*) FILTER (WHERE state = 'active' AND wait_event IS NOT NULL) AS active_waiting
FROM pg_stat_activity WHERE backend_type = 'client backend';

SELECT pid, backend_start, application_name, state, wait_event_type, wait_event,
       statement_timestamp() - xact_start AS transaction_age,
       statement_timestamp() - query_start AS query_age
FROM pg_stat_activity
WHERE datname = current_database() AND pid <> pg_backend_pid()
  AND backend_type = 'client backend' AND xact_start IS NOT NULL
ORDER BY xact_start LIMIT 30;

SELECT waiter.pid AS waiting_pid, waiter.application_name AS waiting_application,
       waiter.wait_event_type, waiter.wait_event, blocker.pid AS blocking_pid,
       blocker.backend_start, blocker.application_name AS blocking_application,
       blocker.state AS blocking_state,
       statement_timestamp() - blocker.xact_start AS blocking_transaction_age
FROM pg_stat_activity waiter
CROSS JOIN LATERAL unnest(pg_blocking_pids(waiter.pid)) AS locks(pid)
JOIN pg_stat_activity blocker ON blocker.pid = locks.pid
WHERE waiter.datname = current_database()
ORDER BY blocker.xact_start NULLS LAST LIMIT 30;
COMMIT;
```

Correlate the exact PID and backend start, request, owner, blocker and operation before intervention. Identify active trip, payment, migration or maintenance work. Contact the owner. Pause pilot admission or nonessential workload when approved if that is safer for active journeys. **APPROVAL REQUIRED** for a database operator to cancel the exact verified request. Recheck the session, blocker and owner-reported outcome. Check whether the cancelled session still has an open transaction. **DESTRUCTIVE / RESTRICTED** termination requires both incident-owner and database-owner approval after scoped cancellation is insufficient. Recheck capacity and readiness and reconcile interrupted transactions before retry. [PostgreSQL 17 statistics](https://www.postgresql.org/docs/17/monitoring-stats.html), [server signaling](https://www.postgresql.org/docs/17/functions-admin.html)

## SRE-06 — Maintenance window and traffic isolation

The maintenance API has a public status GET and an admin-gated POST. Its memory/file signal is local and the duration is an estimate. The write-blocking helper has no ingress or mutation caller. No shared expiry, automatic recovery, durable audit or system-wide write enforcement is implemented. The local flag is unsuitable as an ingress control. [Maintenance API](../../src/app/api/sre/maintenance/route.ts), [manager](../../src/lib/observability/sre/maintenance-mode.ts)

1. **APPROVAL REQUIRED.** Agree the window and rollback condition with dispatch, deployment and affected service owners. Pause pilot admission, contact participants, and verify active trips and uncertain payments before planned work.
2. **APPROVAL REQUIRED, REVERSIBLE OPERATION.** On an approved single-proxy Compose target, the deployment owner uses `docker compose -f docker-compose.prod.yml stop nginx` in the verified project to isolate public HTTPS and WSS. Confirm alternate ingress and internal writers separately. If all writers must quiesce, explicitly coordinate web, relay jobs, callbacks and any other write entry points before proceeding. Keep restricted internal health access.
3. Confirm public admission stopped. After approved work, **APPROVAL REQUIRED, REVERSIBLE OPERATION** to reopen using `docker compose -f docker-compose.prod.yml start nginx` on the same project. Observe web liveness and relay readiness, verify scoped WSS and the affected workflows, and check pending jobs. If verification fails, keep admission paused and use the rehearsed compatible rollback pair.

## Incident communication and closure

**Restricted record** — incident reference, start and detection times/source, severity, affected services and roles, bus count/cohort, workaround, incident owner and commander, last and next update, containment, recovery proof, closure time and follow-up owners.

**Dispatch** — “[Time and zone] [Reference] affects [role/cohort and operation]. Dispatch is using [approved fallback]. Last verified observation [time or unavailable]. Next update [time], from [owner].”

**Student** — “Tracking for [route/cohort] is delayed or unavailable. Last confirmed update [time and zone, if known]. Use [approved contact/procedure] during [approved hours]. Next update [time].”

Keep secrets, precise private pickup coordinates, personal records and confidential payment evidence in the relevant restricted system. A stale or missing fix is an unavailable current location. Give manual observations a timestamp and describe their confidence. Record recovery after the expected authoritative and user-visible states converge. [Alpha remediation ledger](../01-trip-lifecycle/12-alpha-remediation-ledger.md)
