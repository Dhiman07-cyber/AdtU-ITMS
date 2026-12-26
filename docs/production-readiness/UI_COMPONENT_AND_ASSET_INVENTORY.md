# ADTU ITMS — UI Component, Design System, Map & Asset Inventory

**Audit Phase:** Phase 1 (100% Read-Only Discovery)  
**Component Files:** **153** files under `src/components/**/*.{ts,tsx}` (156 total with auxiliary files)  
**Evidence Status:** `[VERIFIED]` from live repository files

---

## 1. Shell & Navigation Component Hierarchy

```text
RootLayout (src/app/layout.tsx, SERVER)
  ├── ThemeProvider (src/components/theme-provider.tsx, 'itms-theme' + anti-FOUC inline script)
  ├── ToastProvider (src/contexts/toast-context.tsx) + custom Toast (src/components/toast.tsx)
  │     ⚠ NOTE: sonner <Toaster /> is NOT mounted anywhere in src/ (23 files import sonner!)
  ├── SmoothScrollProvider (lenis, gated behind NEXT_PUBLIC_ENABLE_LENIS_SMOOTH_SCROLL="true")
  ├── AppShell (src/components/AppShell.tsx, 299L, dynamically imports w/ ssr: false):
  │     ├── AdminSidebar (369L) / ModeratorSidebar (333L)
  │     ├── Navbar (469L, mobile-only on admin/moderator)
  │     ├── RightActionBar / Footer
  │     ├── UniversalAccessBlockScreen
  │     ├── FCMTokenManager / FloatingPermissionBanner
  │     └── MapRuntimeBootstrap (only active on /student/track-bus & /driver/live-tracking)
  ├── Role Layouts:
  │     ├── StudentLayout (104L, 5-tab fixed mobile bottom nav)
  │     └── DriverLayout (95L, 5-tab fixed mobile bottom nav)
  └── PageTransition (src/app/template.tsx)
        └── Active Page Component (mostly monolithic 'use client' 500–2520 LOC files)
```

---

## 2. Shared Component Catalog (`src/components/`)

| Category | Location / Files | Count | Purpose / Notable Details |
|---|---|---|---|
| **shadcn/ui Primitives** | `src/components/ui/` | 21+ | `alert`, `alert-dialog`, `avatar`, `badge`, `button`, `card`, `checkbox`, `command`, `dialog`, `dropdown-menu`, `hover-card`, `input`, `label`, `popover`, `radio-group`, `scroll-area`, `select`, `skeleton`, `slider`, `switch`, `table`, `tabs`, `textarea`, `tooltip` (`new-york`, `lucide`). |
| **Admin Dashboard** | `src/components/admin/dashboard/` | 14 | `BusUtilization`, `DashboardHeader`, `KeyMetricsGrid`, `ModeratorOverviewSection`, `PlatformAnalytics` (Recharts), `QuickActions`, `RouteOccupancy` (Recharts), `SmartInsights`, `StudentDistribution`, `SystemHealthStrip`, `SystemLifecycleIntelligence`, `TransactionalAnalytics` (Recharts), `types.ts`, `index.ts`. |
| **Admin Settings & Audit** | `src/components/admin/` | 3 | `AcademicPolicyRevisionManager`, `BusFeeConfigCard`, `StopDwellAuditProof`. |
| **Application UI** | `src/components/application/` | 3 | `page-header`, `section-card`, `status-badge`. |
| **Assignment Workflows** | `src/components/assignment/` | 7 | `AssignmentFinalizeCard`, `DriverConfirmationModal`, `DriverStagingAreaV2`, `ReassignmentHistoryModal`, `RouteConfirmationModal`, `ShiftSlotPrompt`, `StagingArea`. |
| **Bus & QR Pass** | `src/components/bus/`, `bus-pass/` | 4 | `BusQRStickerModal`, `BusQRStickersView`, `InlineQRDisplay`, `StudentQRDisplay`. |
| **Forms** | `src/components/forms/` | 8 | `FormRoot`, `OptimizedInput`, `OptimizedOTPInput`, `OptimizedSelect`, `OptimizedTextarea`, `PersistentController`, `PersistentInput`, `index.ts`. |
| **Layout** | `src/components/layout/` | 3 | `MobileActionFAB`, `PageHeader`, `ResponsiveLayoutRoot`. |
| **Maps & Tracking** | `src/components/maps/` + `DynamicStudentMap.tsx` | 11 | See Section 3 below. |
| **Payments** | `src/components/payment/` + root | 7 | `PaymentDetailModal`, `TransactionCard`, `PaymentModeSelector`, `PaymentStatusPanel`, `ReceiptVerificationModal`, `AddStudentPaymentSection`. |
| **Profile & Images** | `src/components/profile/` + root | 3 | `ProfileComponents`, `ProfileImageAddModal`, `ProfileImageUpdateModal`. |
| **Smart Allocation** | `src/components/smart-allocation/` | 11 | `AlternativeBusPicker`, `BusRouteAllocationTab`, `DriverReassignmentTab`, `HeatStrip`, `LiquidGauge`, `ReassignmentPanel`, `ReassignmentSnackbar`, `RouteVisualization`, `StudentReassignmentTab`, `StudentRoster`, **`UndoPanel`**. |
| **Error / Loading / Confirm** | Root `src/components/` | 7+ | `ErrorBoundary`, `simple-error-boundary`, `MobileErrorHandler`, `LoadingSpinner`, `MobileInitialSplash`, `ConfirmDialog`, `ThemeToggle`. |

### Key UX Primitive Findings
- **Toasts (`sonner` defect):** Custom `ToastProvider` is mounted in `src/app/layout.tsx`, while **`sonner` is imported in 23 files** (including `Step5Review`, `admin/renewal-service`, `admin/verification`, `driver/scan-pass`, `moderator/*`, `student/renew`, `useRazorpay`, `ReceiptVerificationModal`, `smart-allocation/*`, `StopDwellAuditProof`) with **zero `<Toaster />` mounts in `src/`**. `[VERIFIED]`
- **Optimistic UI:** `useOptimistic` has **0 usages** across `src/`. `[VERIFIED]`
- **Search / Debounce / Pagination Hooks:** `useDebouncedStorage.ts`, `useLocalAndServerSearch.ts`, `usePaginatedCollection.ts`. `[VERIFIED]`
- **Motion:** `motion@^13.1.1` imported in **37 files**. `[VERIFIED]`
- **Monolithic Page Files:** Multiple pages exceed 1,000–2,500 lines (`apply/form`: 2520L, `driver/live-tracking`: 2323L, `admin/renewal-service`: 2126L, `admin/applications/[id]`: 1953L, `admin/applications`: 1925L, `sys-renewal-config-x9k2p`: 1808L, `(landing)/page.tsx`: 1549L, `student/track-bus`: 1443L, `moderator/driver-assignment`: 1441L, `admin/moderators`: 1414L, `admin/students`: 1302L). High maintenance & bundle-splitting opportunity. `[VERIFIED]`

---

## 3. Map & Live Tracking Deep Dive

| Aspect | Verified Implementation |
|---|---|
| **Libraries** | `maplibre-gl@^5.24.0`, `pmtiles@^4.4.1` (no Leaflet/Google Maps installed). |
| **Tile Source** | `src/lib/maps/guwahati-pmtiles.ts` → `NEXT_PUBLIC_GUWAHATI_PMTILES_URL` or fallback `/maps/guwahati.pmtiles` (**2,630,846 B / ~2.51 MB**). |
| **Protocol Registration** | `src/lib/maps/pmtiles-protocol.ts` — idempotent singleton `maplibregl.addProtocol("pmtiles", ...)` via dynamic imports. |
| **Map Core (`GuwahatiMap.tsx`, 685L)** | Imports `maplibre-gl/dist/maplibre-gl.css` locally. Light/dark vector style layers: `background`, `water`, `landuse`, `buildings`, `roads_casing`, `roads`, `poi-labels`, `road-labels`, `place-labels`. Preflights PMTiles via `fetch(url, { method: "HEAD" })`. Inline `TOP_DOWN_BUS_SVG` & `SVG_ICONS` markers. Smooth heading via `computeShortestRotation()`. Center: `ADTU_COORDS = { lat: 26.2019, lng: 91.8615 }`. |
| **Fleet Overview (`FleetMap.tsx`, 1385L)** | Admin/Moderator live fleet map with WebSocket (`getClientWsUrl()`), route alignment (`alignBusPositionToRoute`), `getCanonicalRouteGeometry`, search/filter/inspect. |
| **Lazy Wrappers** | `LiveTrackingBusMap.tsx` (57L) & `LiveTrackingDriverMap.tsx` (44L) use `next/dynamic(..., { ssr: false })` wrapped in `MapErrorBoundary` + `MapFallbackUI`. |
| **Role Tracking HUDs** | `GuwahatiBusMap.tsx` (349L, student Haversine distance, theme toggle, waiting flag, QR) and `GuwahatiDriverMap.tsx` (454L, driver Haversine ETA, waiting panel, ack/boarded, QR scan). |
| **Standalone Card (`DynamicStudentMap.tsx`, 490L)** | Subscribes to `bus_location_${id}`, `trip-status-${id}`, `waiting_flags_${busId}`; fetches `/api/student/trip-status`; queries Supabase `waiting_flags`; uses `useScreenWakeLock(true)`. |
| **Background Ticker** | `public/workers/driver-tracker-worker.js` (21L, 646 B) — `setInterval` posting `'tick'` every `3000ms` to `driver/live-tracking/page.tsx:1276` (`broadcastLocation()`). |
| **Glyph/Font Dependency** | Vector style requests `Noto Sans Regular` / `Noto Sans Bold`; CSP permits `fonts.openmaptiles.org` & `demotiles.maplibre.org`. |
| **Legacy Dead CSS** | `.leaflet-container` / `.leaflet-*` rules still exist in `src/app/globals.css`. |

---

## 4. Visual Design System & Styling

- **CSS / Tokens:** `src/app/globals.css` (2,041 lines) uses Tailwind v4 (`@import "tailwindcss";` + `@custom-variant dark`). `src/styles/animations.css` (31 KB) imported in `layout.tsx`. Legacy v3 `tailwind.config.ts` (163L) still present.
- **Typography:** System-only font stack (`--font-sans: ui-sans-serif, system-ui, ...`, `--font-mono: ui-monospace, ...`) — zero Google Fonts runtime fetch.
- **Color Palette:**
  - Light: bg `#E8EBED`, primary `#E05252`, secondary `#E4E6EB`, accent `#FF5C8A`, border `#DADDE1`.
  - Dark: bg `#0a051c`, card `#0F1620`, primary `#3B82F6`.
  - Role tints: Student `#FFF6F3` / `#0a0f1f`; Admin `#E8EBED` / `#060914`; Driver `#F8FAFC` / `#0A0D16`.
- **Responsive Tokens:** `--itms-vw`, `--itms-vh`, `--itms-page-padding: clamp(0.75rem, 2vw, 2rem)`, `--itms-touch-target: 44px`, `.cq-container`.
- **Global Performance Overrides (`globals.css`):**
  - Disables `.animate-page-enter`, `.animate-fade-in`, `.animate-slide-in-*`, `.animate-scale-in`.
  - Globally forces `backdrop-filter: none !important` on `.backdrop-blur-*` and `filter: none !important` on `.blur-md..3xl` for 60/120fps scrolling.
- **Accessibility / Reduced Motion:** `@media (prefers-reduced-motion: reduce)` collapses transitions/animations to `0.01ms` (except spinners).

---

## 5. Static Asset Inventory (`public/`) & Image Optimization

### Notable / Large / Unused Assets

| Path | Size | Status | Usage / Opportunity |
|---|---|---|---|
| `public/bg/bg-2.png` | **3,307,128 B (~3.15 MB)** | **UNUSED** | Safe candidate to remove (do NOT remove in Phase 1). |
| `public/maps/guwahati.pmtiles` | **2,630,846 B (~2.51 MB)** | USED | Add long-term immutable/versioned `Cache-Control` header in `next.config.ts`/`nginx`. |
| `public/bg/theme-bg.png` | **2,331,371 B (~2.22 MB)** | USED | Heavy PNG used on `/student`, `/student/track-bus`, `/driver` — convert to WebP/AVIF. |
| `public/adtu-itms-logo.png` | **757,142 B (~739 KB)** | USED | Only referenced in `src/lib/app-config.ts` — convert/resize to WebP. |
| `public/landing/adtu2.jpg` | **718,846 B (~702 KB)** | USED | Landing page — convert to WebP/AVIF + responsive `sizes`. |
| `public/landing/adtu1.jpg` | 335,551 B (~328 KB) | USED | Landing page — optimize to WebP/AVIF. |
| `public/landing/hero.jpg` | 286,350 B (~280 KB) | USED | Landing page LCP candidate — optimize + priority preload. |
| `public/landing/adtusw.jpg` | 226,866 B (~222 KB) | USED | Landing page — optimize to WebP/AVIF. |
| `public/icons/adtu-itms-512.png` | 217,339 B (~212 KB) | USED | `manifest.ts` icon. |
| `public/icons/adtu-notification-icon.svg` | 65,110 B | **UNUSED** | Unused SVG duplicate. |
| `public/icons/icon-dev-192x192.svg` | 65,110 B | **UNUSED** | Unused SVG duplicate. |
| `public/adtu-logo.png` | 41,607 B | **UNUSED** | Unused logo PNG. |
| `public/apply/hero_new.webp`, `image2.webp`, `image3.webp` | 11–13 KB each | **UNUSED** | Leftover unused WebP assets. |
| `public/maps/bus-svgrepo-com.svg` | 1,321 B | **UNUSED** | `GuwahatiMap.tsx` inlines `TOP_DOWN_BUS_SVG`. |

*(Smaller actively used assets include `adtu-new-logo.svg` in 18 files, `image.svg` on login, `favicon.ico`, PNG PWA icons, `sw.js`, `firebase-messaging-sw.js`, `driver-tracker-worker.js`, `release-manifest.json`.)*

### `next/image` vs Raw `<img>`
- `next/image`: **22 files** (`formats: ['image/avif', 'image/webp']`, `minimumCacheTTL: 86400`, `qualities: [25, 50, 75, 90, 100]`).
- Raw `<img>`: **25 occurrences** across `src/`, including `apply/form/page.tsx:2267`, `login/page.tsx` (3), `(landing)/page.tsx:423`, `driver/live-tracking/page.tsx:1718`, `student/profile/page.tsx:309`, `loading.tsx` (2), `Avatar.tsx`, `Navbar.tsx`, `InlineQRDisplay`, `StudentQRDisplay`, `StudentRoster`, `PaymentModeSelector`, `ReceiptVerificationModal`, `ProfileImageAddModal`, `ProfileImageUpdateModal` (4).

---

## 6. `next.config.ts` Build & Header Highlights

- `output: 'standalone'` (non-Vercel), `reactCompiler: true`, `experimental.optimizeServerReact: true`, `experimental.staleTimes: { dynamic: 30, static: 180 }`, `experimental.serverActions.bodySizeLimit: '10mb'`.
- `experimental.optimizePackageImports` covers `lucide-react`, `motion`, `recharts`, Radix, `@supabase/supabase-js`, `qrcode.react`, `jsqr`, `date-fns`, `firebase*`, `zod`, etc.
- Custom Webpack `splitChunks` in prod (`firebase`, `supabase`, `ui-libs`, `vendors`).
- **Missing caching headers:** No long-term `Cache-Control` for `/maps/guwahati.pmtiles` or `/bg/*`.
- **Overly broad CSP:** `connect-src` allows `ws://* wss://* ws: wss:` even in production; `script-src` allows `'unsafe-inline' 'unsafe-eval'`.
