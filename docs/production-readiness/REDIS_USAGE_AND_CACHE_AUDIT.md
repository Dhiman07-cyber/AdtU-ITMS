# ADTU ITMS — Redis Usage and Cache Audit

**Audit Phase:** Phase 1 (100% Read-Only Discovery)  
**Key Finding:** **ZERO npm Redis client libraries** (`ioredis`, `redis`, `@upstash/redis`) are installed in `package.json`. All Redis access uses **5 separate custom raw TCP/TLS RESP2 socket clients** plus **Upstash REST `fetch()`**.  
**Evidence Status:** `[VERIFIED]` from live source; live Redis server config (`save`, `appendonly`, eviction policy, memory) is `[UNVERIFIED / UNKNOWN]`.

---

## 1. Existing Redis Connection Implementations (5 Custom Clients + Upstash REST)

| # | File / Process | Purpose | Protocol / Timeout | Known Risks |
|---|---|---|---|---|
| 1 | `server/redis-client.ts` (WS server) | Pub/Sub only (`clientSocket` pub + `subSocket` sub) | Raw `net`/`tls` RESP2; 5s+jitter pub reconnect; 2s sub reconnect | Fire-and-forget `AUTH` & `PUBLISH` (no reply parsing). `subSocket` only reconnects if `isConnected` is true. |
| 2 | `server/metrics-service.ts` (WS server) | Prometheus scrape stats (`INFO memory`, `INFO stats`) | Brand-new raw `net.createConnection` per scrape (5s throttle), fallback `redis://redis:6379` | **No TLS (`rediss://` fails)**; **no ACL username support**. |
| 3 | `src/domains/gps/services/gps-redis-guard.ts` (Next.js) | GPS Lua guard, trip locks, dwell, waiting flags, `student-assignment-cache`, health `PING` | Singleton multiplexed `net`/`tls` socket (`globalThis.__gpsRedis`), 3s connect, 2s cmd timeout | 2s cmd timeout destroys socket and resolves **all** pending callbacks to `null`. |
| 4 | `src/domains/gps/services/pickup-runtime.ts` (Next.js) | Dedicated ephemeral pickup coordinates (`PICKUP_REDIS_URL`) | Raw `net`/`tls` socket, max 256 in-flight (`queue_full`), 3s connect/cmd timeout | Strict privacy gate: checks `CONFIG GET save appendonly` before writes; fails if persistent. |
| 5 | `src/lib/security/role-cache-redis.ts` (Next.js) | Role invalidation Pub/Sub bridge (`globalThis.__roleCacheRedis`) | 2 raw `net`/`tls` sockets (`pubSocket` + `subSocket`), 5s reconnect | Fire-and-forget `AUTH`; `parseSubData` only handles `*3` bulk-string arrays cleanly. |
| 6 | Upstash REST `fetch()` (Next.js) | `rate-limiter.ts` (`POST /pipeline`) + `payment/recover/route.ts` (`SET ... NX`) | HTTPS REST; `rate-limiter` has 1.5s timeout | `payment/recover` has **no fetch timeout**, fails open on errors, and its fallback `localCache` Map **never prunes**. |

---

## 2. Complete Redis Key Catalog (11 Patterns)

| Key Pattern | Instance | Type | Created / Read / Deleted | Entity | TTL | Authoritative? | Fallback / Recovery | Verified Risks |
|---|---|---|---|---|---|---|---|---|
| `gps:last:<busId>` | `REDIS_URL` | Hash | Lua `EVAL` (`gps-redis-guard.ts:340-441`) / `HMGET` / `DEL` or `tripEnded='1'` | Bus / Trip | `1200s` (20m) | Coordination anchor (PG authoritative) | Dev/test: `memLast`. Prod: **fail closed** (`redis_unavailable`). | Rebuilds on next fix after restart. |
| `gps:trip-guard:<tripId>` | `REDIS_URL` | Hash | Lua `EVAL` (`isolateTrip=true`) / Lua only / `clearGpsState` | Trip | `1200s` (20m) | Coordination anchor | Dev/test: `memLast`. Prod: fail closed. | Same as above. |
| `trip:active:<busId>` | `REDIS_URL` | JSON String | `SET EX 120` / `GET` / Lua conditional `DEL` | Bus / Trip | `120s` (2m) | Cache/hint (PG `active_trips` authoritative) | `memTripLocks` Map fallback | Merges with local `memTripLocks`; lost on Redis restart until next set. |
| `dwell:active:<busId>` | `REDIS_URL` | JSON String | `SET EX 1800` / `GET` / `DEL` | Bus / Trip | `1800s` (30m) | Cache/ephemeral | `memActiveDwells` Map fallback | `clearGpsState(busId, tripId)` does **not** clear `dwell:active:<busId>`; `setRedisActiveDwell` skips `ensureInit()`. |
| `flags:active:<busId>` | `REDIS_URL` | Hash | `HSET`+`EXPIRE 7200` / `HGETALL` (4s local mirror) / `HDEL` or `DEL` | Bus / Flags | `7200s` (2h) | Mirror (PG `waiting_flags` authoritative) | `memActiveFlags` Map | `updateRedisActiveFlag` does **not** refresh TTL; 4s stale mirror window; 3 sequential TCP commands instead of Lua/pipeline. |
| `flags:hydrated:<busId>` | `REDIS_URL` | String (`'1'`) | `SET EX 1800` / `GET` / `DEL` | Bus | `1800s` (30m) | Cache marker | `memFlagsHydrated` `Set<string>` | **BUG/RISK:** `memFlagsHydrated` has **no in-memory TTL** — diverges from Redis 1800s TTL. |
| `pickup:point:<flagId>` | `PICKUP_REDIS_URL` | JSON String | Lua `EVAL` / `GET`, `MGET` (100/batch) / Lua `DEL` | Flag / Student | `900s` (15m) | **Sole store** (privacy by design) | **None** (never persisted to PG/logs) | Lost on Redis restart (intentional). |
| `pickup:bus:<busId>` | `PICKUP_REDIS_URL` | Set | Lua `SADD`+`EXPIRE` / `SMEMBERS` / `SREM` or `DEL` | Bus | `900s` (15m) | Index for `pickup:point:*` | None | Self-cleans dangling IDs on read. |
| `student:assign:<uid>` | `REDIS_URL` | JSON String | `SET EX 300` (fire-and-forget) / `GET` / `DEL` (`SCAN` on `'*'`) | Student | `300s` (5m) | L2 cache (PG authoritative) | L1 `assignmentL1Cache` (2500 max, 5m) + PG | `SCAN` on `uid='*'` is O(keyspace). |
| `rl:<identifier>` | `UPSTASH_REDIS_REST_URL` | Int counter | `POST /pipeline` (`INCR` + `EXPIRE NX`) | User / IP / Route | `ceil(windowMs/1000)s` | Distributed counter | In-memory `RateLimitCache` (10k max) | `resetIn` always returns full `windowMs` (doesn't fetch `TTL`). |
| `payment-recovery:<uid>` | `UPSTASH_REDIS_REST_URL` | String (`'1'`) | `POST /set/.../EX/.../NX` | Student | `15s` default | Throttle lock | Unbounded `localCache` Map | **No timeout**; fails open on HTTP error; **unbounded Map leak** when env absent. |

---

## 3. Redis Pub/Sub Channels (3 Channels)

| Channel | Publishers | Subscribers | Purpose | Verified Risk |
|---|---|---|---|---|
| `role_invalidate` | `role-cache-redis.ts:279` | `role-cache-redis.ts:201`, `server/redis-broadcast.ts:95` | Evict local role/mod cache, WS `tokenAuthCache`, close sockets `4401` | Published **back-to-back** with `itms:roles:invalidate` → handlers execute **twice** per event! |
| `itms:roles:invalidate` | `role-cache-redis.ts:280` | `role-cache-redis.ts:201`, `server/redis-broadcast.ts:96` | Duplicate alias of `role_invalidate` | Causes duplicate invalidation work across nodes. |
| `student_assign_invalidate` | `student-assignment-cache.ts:235,252,280` | `server/redis-broadcast.ts:97` | Evict WS `studentPresenceCache`, close sockets `4402` | Best-effort publish (`null` if socket down). |

> **Important Architecture Fact:** Redis Pub/Sub is **NOT** used to fan out GPS or trip events across WebSocket server instances. `server/redis-broadcast.ts:103` explicitly logs `broadcastRelay: 'bypassed_single_node'`.

---

## 4. Caching Opportunity Assessment

| Candidate | Read Frequency | Update Frequency | Recommendation |
|---|---|---|---|
| **Master data: `routes` geometry & `buses` metadata** | Very high (every dashboard, map, tracking view) | Low (admin edits) | **Good candidate** — already partially cached in-memory (5m routes / 2m buses); project narrow columns first before adding Redis L2. |
| **Static reference: `faculties_departments`, `academic-policy`** | Moderate–high | Rare | **Good candidate** — short HTTP `Cache-Control` / `s-maxage` or Next.js cache headers (no extra Redis round trip needed). |
| **Live GPS positions (`gps:last:*`)** | Continuous | Every 3s | Already coordinated via Lua guard + PG authoritative read. Do **not** add extra cache layers. |
| **Payments, ledger, authorization decisions** | Per request | Critical | **Do NOT cache blindly.** Role cache already has 5m LRU + Pub/Sub invalidation + 15s bounded PG revalidation on WS. Never cache payment completion/entitlement beyond existing invalidation contracts. |
| **Dashboard counts (`admin/dashboard-counts`)** | Moderate | Frequent | Already uses fast PG RPCs; only consider short 15–30s TTL **if measured latency justifies it**. |

---

## 5. Priority Redis Remediations (For Later Phases)

1. Deduplicate `role_invalidate` / `itms:roles:invalidate` double-publish/double-subscribe.
2. Add timeout + fail-closed/bounded fallback + TTL pruning to `src/app/api/payment/recover/route.ts`.
3. Add TTL expiration to `memFlagsHydrated` in `gps-redis-guard.ts` and refresh `EXPIRE` in `updateRedisActiveFlag`.
4. Fix `server/metrics-service.ts` to support TLS (`rediss://`) and ACL usernames (or share a unified RESP helper / standard client when justified).
5. Note WS `/health/ready` returns `503` (`degraded`) when `REDIS_URL` is unset — align readiness semantics with single-node deployments.
6. Consolidate custom RESP2 clients only if bugs/TLS maintenance continue to hurt (do not rewrite blindly without integration tests).
