# ADTU ITMS — System Architecture & Technology Inventory

**Audit Phase:** Phase 1 (100% Read-Only Discovery)  
**Audit Date:** 2026-12-26  
**Source of Truth:** Live repository code (`c:\Users\ADMIN\Desktop\Projects\ITMS`)  
**Evidence Labels:** `[VERIFIED]` directly read in source | `[PARTIALLY VERIFIED]` inspected via summary/grep | `[INFERRED]` derived from architecture | `[UNVERIFIED]` requires live runtime access

---

## 1. High-Level Architecture Overview

ADTU ITMS (Assam down town University Intelligent Transport Management System) is a multi-role campus transit management platform serving Students, Drivers, Moderators, and Administrators.

The system runs as **two primary application runtimes** backed by **PostgreSQL (via Supabase)**, **Firebase Auth (+ FCM)**, **multiple Redis instances**, **Razorpay**, **Cloudinary**, and **MapLibre GL + PMTiles**:

```mermaid
flowchart TB
  subgraph Clients["Browser / Mobile Clients"]
    Web["Next.js App Router UI (106 pages, mostly 'use client')"]
    Worker["Web Worker: driver-tracker-worker.js (3s tick)"]
    Maps["MapLibre GL 5.24 + PMTiles (guwahati.pmtiles)"]
  end

  subgraph Edge["Edge / Reverse Proxy"]
    Nginx["Nginx 1.27 (TLS 1.2/1.3, gzip L6, /ws upgrade, internal ACLs)"]
    Proxy["src/proxy.ts (IP RL, CSRF origin check, scanner block)"]
  end

  subgraph NextRuntime["Next.js 16.5.1 Runtime (Node 22, standalone)"]
    API["193 API Route Handlers (src/app/api/**)"]
    Domains["16 Bounded Domains (src/domains/*)"]
    Services["Cross-cutting Services (src/lib/*)"]
    WSTransport["WebSocketTransport Bridge (WS_PRIVILEGED_TOKEN)"]
  end

  subgraph WSRuntime["Dedicated WebSocket Relay (server/, Node 22 + ws 8.21.1)"]
    WS["WebSocketServer (/ws, Path B auth, 16 KB backpressure)"]
    Router["SocketRouter (role + route + shift isolation)"]
    HB["HeartbeatService (30s ping, 15s PG entitlement revalidate)"]
    Maint["TripMaintenance (optional 60s HTTP cron trigger)"]
  end

  subgraph Data["Data & State Stores"]
    PG[("PostgreSQL 16 via Supabase PostgREST/RPCs\n32 tables, 105 RPCs, 72 indexes, 100% RLS")]
    RedisMain[("Redis 7.2 (REDIS_URL)\nGPS guard, trip lock hint, flags, role pub/sub, assign cache")]
    RedisPickup[("Ephemeral Redis (PICKUP_REDIS_URL)\nCONFIG GET save='' appendonly='no'")]
    Upstash[("Upstash REST (optional)\nAPI rate limit + payment-recovery throttle")]
    Firestore[("Firebase Firestore (legacy adminDb only)\n19 files, 0 client SDK imports")]
  end

  subgraph External["External Providers"]
    FBAuth["Firebase Auth (ID tokens, IndexedDB persistence)"]
    FCM["Firebase Cloud Messaging (push alerts)"]
    Rzp["Razorpay (orders, payments, HMAC webhooks)"]
    Cloud["Cloudinary (avatars & receipts)"]
    Email["Resend / Nodemailer (notifications)"]
  end

  subgraph Obs["Observability (Docker Compose)"]
    Prom["Prometheus v2.54 (10s scrape)"]
    AM["Alertmanager v0.27"]
    Graf["Grafana 11.1 (6 dashboards)"]
  end

  Web --> Nginx --> Proxy --> API
  Web <-->|"wss:// /ws (Path B JWT)"| Nginx --> WS
  Worker -.->|"3s tick -> HTTP POST GPS"| API
  Web --> Maps
  API --> Domains --> Services
  API -->|"service_role singleton (10s timeout)"| PG
  Domains --> RedisMain
  Domains --> RedisPickup
  API --> Upstash
  API --> Firestore
  Domains --> WSTransport -->|"role='server' broadcast"| WS
  WS --> Router --> PG
  WS -->|"role/assign invalidation only"| RedisMain
  HB --> PG
  Maint -.-> API
  API --> FBAuth
  API --> FCM
  API --> Rzp
  API --> Cloud
  API --> Email
  Prom --> API
  Prom --> WS
  Prom --> AM --> API
  Graf --> Prom
```

---

## 2. Verified Technology & Version Inventory

Verified directly against `package.json`, `Dockerfile`, `server/Dockerfile`, `docker-compose.prod.yml`, and live imports.

| Layer | Technology | Version (`package.json` / config) | Actually Operational? | Evidence / Notes |
|---|---|---|---|---|
| **Runtime** | Node.js | `22.x` (`engines.node`, Docker `node:22-alpine`) | `[VERIFIED]` | Note: `.agents/AGENTS.md` mentions Node v26; `package.json` & Dockerfiles pin `22.x`. |
| **Web Framework** | Next.js (App Router, Turbopack dev) | `^16.5.1` (`standalone` non-Vercel) | `[VERIFIED]` | 106 `page.tsx`, 193 `route.ts` = **299 app routes**. `reactCompiler: true`. |
| **UI Library** | React / React DOM | `^19.2.8` | `[VERIFIED]` | `babel-plugin-react-compiler: ^1.0.0` active. |
| **Language** | TypeScript | `^6.0.3` | `[VERIFIED]` | Strict config in `tsconfig.json` and `server/tsconfig.json`. |
| **Styling** | Tailwind CSS + PostCSS | `^4.3.3` | `[VERIFIED]` | `@import "tailwindcss";` in `src/app/globals.css`. Legacy v3 `tailwind.config.ts` still present. |
| **UI Primitives** | Radix UI + shadcn (`new-york`) + `lucide-react` | `@radix-ui/*`, `lucide-react@^1.28.0` | `[VERIFIED]` | 21+ primitives under `src/components/ui/`. |
| **Charts** | `recharts` | `^3.10.1` | `[VERIFIED]` | Used in 4 files (`PlatformAnalytics`, `RouteOccupancy`, `TransactionalAnalytics`, `admin/renewal-service`). |
| **Motion / Smooth Scroll** | `motion` / `lenis` | `motion@^13.1.1`, `lenis@^1.3.25` | `[VERIFIED]` | `motion` in 37 files. `lenis` gated behind `NEXT_PUBLIC_ENABLE_LENIS_SMOOTH_SCROLL === "true"` on public routes only. |
| **Toasts** | Custom `ToastProvider` + `sonner` | `sonner@^2.0.7` | `[VERIFIED - BROKEN]` | Custom toast mounted in `layout.tsx`. `sonner` imported in 23 files, **no `<Toaster />` found anywhere in `src/`**. |
| **Maps** | `maplibre-gl` + `pmtiles` | `maplibre-gl@^5.24.0`, `pmtiles@^4.4.1` | `[VERIFIED]` | Self-hosted `public/maps/guwahati.pmtiles` (~2.51 MB). No Leaflet installed (legacy `.leaflet-*` CSS remains). |
| **Database** | PostgreSQL via `@supabase/supabase-js` | `^2.111.0` | `[VERIFIED]` | **Zero direct `pg` Pool usage** in `src/`. All access via PostgREST + RPCs using service-role singleton. |
| **Redis** | **Custom raw TCP/TLS RESP2 + Upstash REST `fetch()`** | Redis `7.2-alpine` (Docker) | `[VERIFIED]` | **Zero npm Redis clients** (`ioredis`/`redis`/`@upstash/redis` absent). 5 separate custom RESP2 implementations. |
| **WebSocket Server** | `ws` + `tsx` | `ws@^8.21.1`, `tsx@^4.23.4` | `[VERIFIED]` | 23 runtime `.ts` files in `server/`. Single-node broadcast fanout (`bypassed_single_node`). |
| **Auth** | Firebase Auth (`firebase` + `firebase-admin`) | `^12.19.0` / `^14.5.0` | `[VERIFIED]` | IndexedDB client persistence + `Authorization: Bearer` header. No session cookies. `checkRevoked: true` missing. |
| **Firestore** | `firebase-admin` Firestore (`adminDb`) | (bundled with `firebase-admin`) | `[PARTIAL / LEGACY]` | **0 client SDK imports**. **19 non-test files** still reference `adminDb` (feedback, migrations, legacy admin utilities). |
| **Payments** | `razorpay` | `^2.9.8` | `[VERIFIED - BUG]` | HMAC-SHA256 webhooks verified. Critical `snake_case` vs `camelCase` notes mismatch between `create-order` and `verify-payment`. |
| **PDF / QR** | `puppeteer`, `jspdf`, `qrcode`, `qrcode.react`, `jsqr`, `exceljs` | `puppeteer@^25.4.0`, `jspdf@^4.2.1`, etc. | `[VERIFIED]` | Puppeteer uses Chromium + `font-noto` in `Dockerfile` for RSA-2048 signed receipts. |
| **Media / Email** | `cloudinary`, `resend`, `nodemailer` | `^2.10.0`, `^6.18.1`, `^10.0.13` | `[VERIFIED]` | Cloudinary in 8 API routes; email in 2 API routes. |
| **Validation** | `zod` + `react-hook-form` | `zod@^4.4.3`, `react-hook-form@^7.84.0` | `[VERIFIED]` | 77/193 API routes reference Zod schemas. |
| **Analytics** | `@vercel/analytics`, `@vercel/speed-insights`, `@google-analytics/data` | `^2.0.1`, `^2.0.0`, `^6.1.0` | `[VERIFIED]` | Vercel components only render when `process.env.VERCEL === '1'`. |
| **Observability** | Prometheus + Alertmanager + Grafana | `v2.54.0` / `v0.27.0` / `11.1.0` | `[VERIFIED]` | Custom logger (`src/lib/observability/logger.ts`). **No Sentry, OpenTelemetry, Pino, or Winston.** |
| **Testing** | Vitest + Playwright | `vitest@^4.1.10`, `@playwright/test@^1.62.1` | `[VERIFIED]` | 102 Vitest files (`src/`: 95, `server/`: 7), 21 Playwright E2E specs, 27 files in `tests/live-integration/`. |

---

## 3. Repository Structure & Layering

```text
c:\Users\ADMIN\Desktop\Projects\ITMS\
├── src/
│   ├── app/                  # 106 page.tsx + 193 route.ts (App Router)
│   ├── components/           # 153 UI component files (156 total w/ styles/index)
│   ├── config/               # App configuration modules
│   ├── contexts/             # React contexts (auth, toast, etc.)
│   ├── data/                 # Static JSON datasets (All_stops, faculties_departments, footer)
│   ├── domains/              # 16 bounded domains (admin, analytics, application, audit,
│   │                         #   calendar, driver, fleet, gps, identity, notification,
│   │                         #   payment, realtime, route, seat, student, trip)
│   ├── hooks/                # Custom hooks (useWebSocket, usePaginatedCollection, etc.)
│   ├── infrastructure/       # Migration framework (contracts, runner, rollback-manager)
│   ├── lib/                  # Cross-cutting (supabase, firebase, payment, security, maps, observability)
│   ├── styles/               # animations.css (31 KB)
│   ├── types/                # Shared TypeScript definitions
│   ├── utils/                # Utility helpers
│   ├── instrumentation.ts    # Node boot env validation & WS bridge pre-warm
│   ├── instrumentation-client.ts # Browser error listeners (console.error only)
│   └── proxy.ts              # Next.js 16 edge perimeter proxy (IP RL, CSRF, scanner block)
├── server/                   # 23 runtime .ts + 7 .test.ts (standalone WebSocket relay)
├── supabase/
│   └── COMPLETE_SCHEMA.sql   # 6,167 lines: 32 tables, 105 RPCs, 28 triggers, 72 indexes
├── public/                   # Static assets, PMTiles map (2.51 MB), service workers, web worker
├── scripts/                  # Ops, staging simulation, deploy/rollback, profiling, data export
├── tests/live-integration/   # 8 numbered specs + 19 extra harnesses (27 total)
├── e2e/                      # 21 Playwright specs + config/helpers
├── nginx/                    # Reverse proxy configs (certs local, untracked in git)
├── prometheus/ alertmanager/ grafana/ # Monitoring configs & 6 dashboards
├── terraform/                # Modular AWS IaC (vpc, security, ecr, alb, ec2, ssm, cloudwatch)
└── docs/                     # Existing domain docs (00–08) + this production-readiness audit
```

---

## 4. Key Architectural Characteristics & Doc Drift Found

1. **Authoritative Store Reality:** PostgreSQL (via Supabase) is the primary store. Firebase Auth is strictly the identity provider. Firestore (`adminDb`) is legacy-only (19 files), with zero client Firestore imports.
2. **Real-Time GPS Data Flow:** Driver browser sends HTTP POST (triggered by `driver-tracker-worker.js` every 3s) → Next.js `gps-pipeline.service` validates against `gps-redis-guard.ts` (Lua `EVAL`, fails closed outside dev/test) → writes PG current trip location → `WebSocketTransport` sends `broadcast` frame to WS server as `role='server'` → `SocketRouter` re-verifies PG `readCurrentTripLocation()` → local `wsServer.broadcastToChannel()`. Redis Pub/Sub is **bypassed** for trip/GPS broadcast fanout.
3. **Notable Drift vs Existing Docs (`docs/00`–`08`):**
   - Route count is **299** (`106` pages + `193` APIs), not `292` (`107` + `185`).
   - Node runtime in `package.json` & Dockerfiles is **22.x**, not v26 (`.agents/AGENTS.md`).
   - Root `/` (`src/app/page.tsx`) is a Server Component wrapping `src/app/(landing)/page.tsx` (`'use client'`, 1549L) — there is no `<AuthRedirector />` island.
   - Maps use **MapLibre GL + PMTiles**, not Leaflet (old docs still mention Leaflet).
   - `active_trips` has **NO `UNIQUE (route_id)`** constraint (multiple buses can operate on the same route concurrently, contrary to the "three-way unique lock" phrasing in `.agents/AGENTS.md`).
   - Test suite has **102** Vitest files (95 `src/`, 7 `server/`) and **21** Playwright E2E specs (older docs cite 85 / 13).
