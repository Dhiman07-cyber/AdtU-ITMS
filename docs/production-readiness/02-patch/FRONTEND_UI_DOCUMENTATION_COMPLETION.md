# ADTU ITMS — Frontend & UI Documentation Completion

**Purpose:** Supplements [ROUTE_AND_PAGE_INVENTORY.md](./ROUTE_AND_PAGE_INVENTORY.md) and [UI_COMPONENT_AND_ASSET_INVENTORY.md](./UI_COMPONENT_AND_ASSET_INVENTORY.md) with verified toast status, asset reference verification, and UI consistency findings.

---

## 1. Toast Notification Investigation (`ToastProvider` vs `sonner`) — `[SOURCE VERIFIED]`

| System | Installed? | Mounted in Root? | Importing Files | Runtime Delivery Status |
|---|---|---|---|---|
| **Custom `ToastProvider`** (`src/contexts/toast-context.tsx` + `src/components/toast.tsx`) | Yes | **YES** (`src/app/layout.tsx`) | Auth/core legacy callers | **Operational** |
| **`sonner@^2.0.7`** | Yes | **NO** (**0** `<Toaster />` mounts anywhere in `src/`) | **23 files** (exact list in [AFFECTED_FILE_INVENTORY.md](./AFFECTED_FILE_INVENTORY.md)) | **SILENT / BROKEN** — toast calls in payments, renewals, verification, QR passes, and smart allocation render nothing |

**Future Action:** Either mount `<Toaster />` (from `sonner`) once in `src/app/layout.tsx` (smallest safe fix) OR consolidate all 23 callers onto `ToastProvider`. Do **not** leave both competing silently.

---

## 2. UI Consistency & Interaction Patterns Summary

| Pattern | Current Implementation | Verified Gap / Note |
|---|---|---|
| **Skeleton Loaders** | `src/components/ui/skeleton.tsx`, **42 `loading.tsx` files** under `src/app/` | Good coverage; live CLS not yet measured |
| **Error Boundaries** | `error.tsx`, `global-error.tsx`, `ErrorBoundary.tsx`, `simple-error-boundary.tsx`, `MapErrorBoundary.tsx`, `MapFallbackUI.tsx` | Well-layered |
| **Empty States** | Inline per page/table | No single standardized `<EmptyState />` component — audit during Phase D |
| **Form Validation** | `react-hook-form@^7.84.0`, `zod@^4.4.3`, `src/components/forms/*` (8 files) | Consistent on modern forms; verify older admin edit forms |
| **Optimistic Updates** | **0 usages of `useOptimistic`** | Only consider for non-critical toggles (never payments/locks/approvals) |
| **Confirmation Dialogs** | `ConfirmDialog.tsx`, `DriverConfirmationModal.tsx`, `RouteConfirmationModal.tsx` | Present on destructive/assignment flows |
| **Undo** | `src/components/smart-allocation/UndoPanel.tsx` | Appropriately scoped to allocation staging |
| **Dark Mode** | `theme-provider.tsx` (`itms-theme`), anti-FOUC inline script, `ThemeToggle.tsx` | Verified |
| **Reduced Motion** | `@media (prefers-reduced-motion: reduce)` in `globals.css`; `lenis` disabled on reduced-motion/low-end | Verified |
| **Responsive Layouts** | `StudentLayout`/`DriverLayout` 5-tab mobile nav, fluid `--itms-*` tokens, `.cq-container` | Verify with `e2e/responsive-layout.spec.ts` |

---

## 3. Asset Preservation & Reference Verification

All large/unused assets from [UI_COMPONENT_AND_ASSET_INVENTORY.md](./UI_COMPONENT_AND_ASSET_INVENTORY.md) must keep existing branding and visual identity during Phase D:
- **Do NOT delete without final full-repo string check:** `public/bg/bg-2.png` (3.15 MB, currently zero refs in `src/`), `public/adtu-logo.png` (41 KB), `public/apply/*.webp` (3 files), `public/icons/adtu-notification-icon.svg`, `public/icons/icon-dev-192x192.svg`, `public/maps/bus-svgrepo-com.svg`.
- **Safe optimization candidates (Phase D):** Convert `public/bg/theme-bg.png` (2.22 MB → WebP/AVIF), `public/landing/adtu2.jpg` (702 KB), `adtu1.jpg` (328 KB), `hero.jpg` (280 KB), `adtusw.jpg` (222 KB), `adtu-itms-logo.png` (739 KB).
- **Map Asset:** `public/maps/guwahati.pmtiles` (2.51 MB) — **preserve intact**; add immutable/versioned `Cache-Control` headers.
- **QR / Printable Assets:** Keep raw `<img>` inside HTML-string print templates (`BusQRStickerModal.tsx:127`) and canvas-dependent QR graphics where `next/image` would break print/export behavior.
