# ADTU ITMS — Complete Route and Page Inventory

**Audit Phase:** Phase 1 (100% Read-Only Discovery)  
**Verified Totals:** **106** `page.tsx` files | **193** `route.ts` API files | **299** total Next.js App Router endpoints  
**Rendering Pattern:** Nearly all authenticated/operational pages are `'use client'` and fetch data client-side via API calls. Only marketing pages, layout wrappers, 1-line moderator re-exports, and `src/app/page.tsx` are Server Components.

---

## 1. Root Special Files (`src/app/`)

| File | Mode | Role / Behavior |
|---|---|---|
| `src/app/layout.tsx` | SERVER (126L) | Root HTML shell, theme anti-FOUC script, `ToastProvider`, `SmoothScrollProvider`, Vercel Analytics/SpeedInsights (only if `VERCEL === '1'`). |
| `src/app/page.tsx` | SERVER (9L) | Renders `LandingPage` from `src/app/(landing)/page.tsx` directly on SSR. |
| `src/app/template.tsx` | CLIENT (9L) | Wraps children in `<PageTransition>`. |
| `src/app/loading.tsx` | Shared | Global loader using raw `<img>` with `/adtu-new-logo.svg`. |
| `src/app/error.tsx` | CLIENT (56L) | Route segment error boundary (`Retry` / `Go Home`, displays `error.digest`). |
| `src/app/global-error.tsx` | CLIENT (45L) | Root-level error boundary with its own `<html>`/`<body>`. |
| `src/app/not-found.tsx` | Shared (30L) | 404 fallback page. |
| `src/app/manifest-icon/route.tsx` | Route | Dynamic icon generator referencing `/icons/icon-512x512.png`. |

---

## 2. Application Workflow Pages (Separated Explicitly)

| Workflow Step | Route | File | Mode / Size | What It Actually Does |
|---|---|---|---|---|
| **Create / Draft / Edit / Submit Application** | `/apply/form` | `src/app/(auth)/apply/form/page.tsx` | CLIENT (2520L) | Single unified multi-step wizard (`FormStepper`, `Step1Personal`, `Step2Academic`, `Step3Bus`, `Step4ServicePayment`, `Step5Review`). **No separate Edit Application page exists.** |
| **Application Entry Redirect** | `/apply` | `src/app/(auth)/apply/page.tsx` | CLIENT (33L) | Redirects to `/login`, `/${userData.role}`, or `/apply/form${query}`. |
| **Student Apply Redirect** | `/student/apply` | `src/app/student/apply/page.tsx` | CLIENT (31L) | Redirects to `/login` or `/apply/form`. |
| **Status Index Redirect** | `/apply/status` | `src/app/(auth)/apply/status/page.tsx` | SERVER (5L) | Calls `redirect('/apply/form')`. |
| **View Application (Applicant Status)** | `/apply/status/[id]` | `src/app/(auth)/apply/status/[id]/page.tsx` | CLIENT (363L) | Displays applicant's own submitted application status. |
| **Verify Application (Applicant Stub)** | `/apply/verify` | `src/app/(auth)/apply/verify/page.tsx` | CLIENT (49L) | **STUB** — placeholder message instructing user to contact a moderator. |
| **List Applications (Admin)** | `/admin/applications` | `src/app/admin/applications/page.tsx` | CLIENT (1925L) | Searchable/filterable application listing fetched client-side. |
| **List Applications (Moderator)** | `/moderator/applications` | `src/app/moderator/applications/page.tsx` | SERVER (1L) | Direct re-export of `@/app/admin/applications/page`. |
| **View & Review Application (Admin)** | `/admin/applications/[id]` | `src/app/admin/applications/[id]/page.tsx` | CLIENT (1953L) | Full review workflow: approval/rejection dialogs, receipt verification modal, `ReassignmentPanel`, session countdown, `StatusBadge`, file download, cache invalidation. |
| **View & Review Application (Moderator)** | `/moderator/applications/[id]` | `src/app/moderator/applications/[id]/page.tsx` | SERVER (1L) | Direct re-export of `@/app/admin/applications/[id]/page`. |
| **Verification Queue (Admin)** | `/admin/verification` | `src/app/admin/verification/page.tsx` | CLIENT (956L) | Operational payment/document verification queue. |
| **Verification Queue (Moderator)** | `/moderator/verification` | `src/app/moderator/verification/page.tsx` | CLIENT (965L) | Dedicated moderator verification page. |
| **Renewal (Student)** | `/student/renew` | `src/app/student/renew/page.tsx` | CLIENT (1079L) | Self-service pass renewal and payment flow. |
| **Renewal Service (Admin)** | `/admin/renewal-service` | `src/app/admin/renewal-service/page.tsx` | CLIENT (2126L) | Renewal analytics (uses `recharts`) and management. |
| **Renewal Service (Moderator)** | `/moderator/renewal-service` | `src/app/moderator/renewal-service/page.tsx` | CLIENT (7L) | Re-exports `AdminRenewalServicePage`. |

---

## 3. Administrator Routes (`/admin/...`, 39 pages)

Layout: `src/app/admin/layout.tsx` (CLIENT, 43L) — redirects unauthenticated to `/login`, non-`admin` to `/${userData.role}`.

| Route | File | Mode / LOC | Extra Files | Notes |
|---|---|---|---|---|
| `/admin` | `src/app/admin/page.tsx` | CLIENT (516L) | — | Main dashboard (`admin/dashboard/*` cards & charts) |
| `/admin/applications` | `src/app/admin/applications/page.tsx` | CLIENT (1925L) | `loading.tsx` | Applications list |
| `/admin/applications/[id]` | `src/app/admin/applications/[id]/page.tsx` | CLIENT (1953L) | — | View/review/approve/reject application |
| `/admin/audit-logs` | `src/app/admin/audit-logs/page.tsx` | CLIENT (633L) | — | Audit logs viewer |
| `/admin/buses` | `src/app/admin/buses/page.tsx` | CLIENT (897L) | — | Fleet list |
| `/admin/buses/add` | `src/app/admin/buses/add/page.tsx` | CLIENT (473L) | `layout.tsx`, `loading.tsx` | Add bus |
| `/admin/buses/edit/[id]` | `src/app/admin/buses/edit/[id]/page.tsx` | CLIENT (538L) | `loading.tsx` | Edit bus |
| `/admin/buses/view/[id]` | `src/app/admin/buses/view/[id]/page.tsx` | CLIENT (621L) | `loading.tsx` | View bus details |
| `/admin/buses/qr-stickers` | `src/app/admin/buses/qr-stickers/page.tsx` | SERVER (5L) | — | Renders `BusQRStickersView` |
| `/admin/cron-jobs` | `src/app/admin/cron-jobs/page.tsx` | CLIENT (459L) | — | Manual cron monitoring/triggers |
| `/admin/deadline-testing` | `src/app/admin/deadline-testing/page.tsx` | CLIENT (931L) | — | Academic deadline simulation |
| `/admin/drivers` | `src/app/admin/drivers/page.tsx` | CLIENT (1129L) | — | Driver list |
| `/admin/drivers/add` | `src/app/admin/drivers/add/page.tsx` | CLIENT (1018L) | `loading.tsx` | Add driver |
| `/admin/drivers/edit/[id]` | `src/app/admin/drivers/edit/[id]/page.tsx` | CLIENT (988L) | `layout.tsx`, `loading.tsx` | Edit driver |
| `/admin/drivers/view/[id]` | `src/app/admin/drivers/view/[id]/page.tsx` | CLIENT (555L) | `loading.tsx` | View driver details |
| `/admin/feedback` | `src/app/admin/feedback/page.tsx` | CLIENT (967L) | `loading.tsx` | Feedback list (Firestore-backed) |
| `/admin/fleet-map` | `src/app/admin/fleet-map/page.tsx` | CLIENT (16L) | — | Live fleet MapLibre map |
| `/admin/moderators` | `src/app/admin/moderators/page.tsx` | CLIENT (1414L) | — | Moderator list & permissions |
| `/admin/moderators/add` | `src/app/admin/moderators/add/page.tsx` | CLIENT (669L) | `layout.tsx`, `loading.tsx` | Add moderator |
| `/admin/moderators/edit/[id]` | `src/app/admin/moderators/edit/[id]/page.tsx` | CLIENT (667L) | `layout.tsx`, `loading.tsx` | Edit moderator |
| `/admin/moderators/view/[id]` | `src/app/admin/moderators/view/[id]/page.tsx` | CLIENT (454L) | `loading.tsx` | View moderator |
| `/admin/notifications` | `src/app/admin/notifications/page.tsx` | CLIENT (407L) | `loading.tsx` | Notification management |
| `/admin/notifications/edit/[id]` | `src/app/admin/notifications/edit/[id]/page.tsx` | CLIENT (382L) | — | Edit notification |
| `/admin/notifications/view/[id]` | `src/app/admin/notifications/view/[id]/page.tsx` | CLIENT (200L) | — | View notification |
| `/admin/renewal-service` | `src/app/admin/renewal-service/page.tsx` | CLIENT (2126L) | `loading.tsx` | Renewal service + Recharts |
| `/admin/routes` | `src/app/admin/routes/page.tsx` | CLIENT (776L) | — | Route list |
| `/admin/routes/add` | `src/app/admin/routes/add/page.tsx` | CLIENT (414L) | `layout.tsx`, `loading.tsx` | Add route |
| `/admin/routes/edit/[id]` | `src/app/admin/routes/edit/[id]/page.tsx` | CLIENT (449L) | `loading.tsx` | Edit route |
| `/admin/routes/view/[id]` | `src/app/admin/routes/view/[id]/page.tsx` | CLIENT (505L) | `loading.tsx` | View route |
| `/admin/settings` | `src/app/admin/settings/page.tsx` | SERVER (5L) | — | General admin settings |
| `/admin/setup-admin` | `src/app/admin/setup-admin/page.tsx` | CLIENT (168L) | — | Admin bootstrap UI |
| `/admin/smart-allocation` | `src/app/admin/smart-allocation/page.tsx` | CLIENT (394L) | — | Smart seat/bus/route allocation |
| `/admin/students` | `src/app/admin/students/page.tsx` | CLIENT (1302L) | — | Student list |
| `/admin/students/add` | `src/app/admin/students/add/page.tsx` | CLIENT (1029L) | `loading.tsx` | Add student |
| `/admin/students/edit/[id]` | `src/app/admin/students/edit/[id]/page.tsx` | CLIENT (961L) | `layout.tsx`, `loading.tsx` | Edit student |
| `/admin/students/view/[id]` | `src/app/admin/students/view/[id]/page.tsx` | CLIENT (975L) | `loading.tsx` | View student |
| `/admin/sys-renewal-config-x9k2p` | `src/app/admin/sys-renewal-config-x9k2p/page.tsx` | CLIENT (1808L) | — | **Security-by-obscurity URL path** for system renewal config |
| `/admin/users/[uid]` | `src/app/admin/users/[uid]/page.tsx` | CLIENT (502L) | — | User detail inspection |
| `/admin/verification` | `src/app/admin/verification/page.tsx` | CLIENT (956L) | `loading.tsx` | Payment/document verification |

---

## 4. Moderator Routes (`/moderator/...`, 31 pages)

Layout: `src/app/moderator/layout.tsx` (CLIENT, 63L) — allows `admin` and `moderator`; blocks suspended/inactive moderators with `<PermissionDeniedCard>`.

- **Dedicated pages (12):** `/moderator` (323L), `/moderator/dashboard` (245L), `/moderator/buses/view/[id]` (595L), `/moderator/driver-assignment` (1441L), `/moderator/drivers/view/[id]` (582L), `/moderator/feedback` (910L), `/moderator/fleet-map` (15L, renders `<FleetMap role="moderator" />` + `<DispatchReviewPanel role="moderator" />`), `/moderator/notifications` (382L), `/moderator/notifications/view/[id]` (117L), `/moderator/profile` (357L), `/moderator/route-allocation` (1076L), `/moderator/routes/view/[id]` (477L), `/moderator/students/view/[id]` (993L), `/moderator/verification` (965L) *(14 dedicated including QR stickers server wrapper)*.
- **Direct re-exports of `/admin/*` (17):** `applications`, `applications/[id]`, `buses`, `buses/add`, `buses/edit/[id]`, `drivers`, `drivers/add`, `drivers/edit/[id]`, `renewal-service`, `routes`, `routes/add`, `routes/edit/[id]`, `smart-allocation`, `students`, `students/add`, `students/edit/[id]`, plus `buses/qr-stickers` (5L server wrapper).

> **Note:** Because moderator routes re-export admin pages directly, **permission enforcement must be strictly verified server-side** (see [SECURITY_AND_ACCESS_CONTROL_AUDIT.md](./SECURITY_AND_ACCESS_CONTROL_AUDIT.md)).

---

## 5. Student Routes (`/student/...`, 9 pages)

Layout: `src/app/student/layout.tsx` (SERVER, 5L) → `StudentLayout.tsx` (CLIENT, 104L) with `<StudentAuthWrapper>` and fixed 5-tab mobile bottom nav (Dashboard, Track Bus, Bus Pass, Renewal, Profile).

| Route | File | Mode / LOC | Notes |
|---|---|---|---|
| `/student` | `src/app/student/page.tsx` | CLIENT (945L) | Dashboard; uses `/bg/theme-bg.png` (2.22 MB) |
| `/student/apply` | `src/app/student/apply/page.tsx` | CLIENT (31L) | Redirects to `/login` or `/apply/form` |
| `/student/bus` | `src/app/student/bus/page.tsx` | CLIENT (597L) | Assigned bus & route details |
| `/student/bus-pass` | `src/app/student/bus-pass/page.tsx` | CLIENT (186L) | Digital QR boarding pass (overflow-hidden mobile view) |
| `/student/notifications` | `src/app/student/notifications/page.tsx` | CLIENT (201L) | Student notifications |
| `/student/profile` | `src/app/student/profile/page.tsx` | CLIENT (672L) | Profile view (raw `<img>` at L309) |
| `/student/renew` | `src/app/student/renew/page.tsx` | CLIENT (1079L) | Pass renewal & Razorpay payment |
| `/student/track-bus` | `src/app/student/track-bus/page.tsx` | CLIENT (1443L) | Live MapLibre bus tracking; uses `/bg/theme-bg.png` |
| `/student/waiting` | `src/app/student/waiting/page.tsx` | CLIENT (420L) | Waiting flag workflow |

---

## 6. Driver Routes (`/driver/...`, 9 pages)

Layout: `src/app/driver/layout.tsx` (CLIENT, 72L) — enforces `role === 'driver'` & `status === 'active'`; renders `DriverLayout.tsx` (95L) with 5-tab mobile bottom nav (Dashboard, Start Trip, Scan Pass, Students, Profile).

| Route | File | Mode / LOC | Notes |
|---|---|---|---|
| `/driver` | `src/app/driver/page.tsx` | CLIENT (890L) | Dashboard; uses `/bg/theme-bg.png` |
| `/driver/live-tracking` | `src/app/driver/live-tracking/page.tsx` | CLIENT (2323L) | Active trip HUD; spawns `/workers/driver-tracker-worker.js`; raw `<img>` at L1718 |
| `/driver/notifications` | `src/app/driver/notifications/page.tsx` | CLIENT (253L) | Driver notifications |
| `/driver/profile` | `src/app/driver/profile/page.tsx` | CLIENT (362L) | Driver profile |
| `/driver/profile-requests` | `src/app/driver/profile-requests/page.tsx` | CLIENT (311L) | Profile update requests |
| `/driver/scan-pass` | `src/app/driver/scan-pass/page.tsx` | CLIENT (765L) | QR boarding pass scanner (`jsqr`) |
| `/driver/students` | `src/app/driver/students/page.tsx` | CLIENT (427L) | Assigned bus student roster |
| `/driver/students/[id]` | `src/app/driver/students/[id]/page.tsx` | CLIENT (394L) | Student trip detail |
| `/driver/trip/start` | `src/app/driver/trip/start/page.tsx` | CLIENT (588L) | Start trip workflow |

---

## 7. Auth, Onboarding & Utility Routes (9 pages)

| Route | File | Mode / LOC | Notes |
|---|---|---|---|
| `/login` | `src/app/(auth)/login/page.tsx` | CLIENT (432L) | Auth login page (3 raw `<img>` tags) |
| `/apply` | `src/app/(auth)/apply/page.tsx` | CLIENT (33L) | Redirect only |
| `/apply/form` | `src/app/(auth)/apply/form/page.tsx` | CLIENT (2520L) | 5-step application wizard |
| `/apply/status` | `src/app/(auth)/apply/status/page.tsx` | SERVER (5L) | Redirects to `/apply/form` |
| `/apply/status/[id]` | `src/app/(auth)/apply/status/[id]/page.tsx` | CLIENT (363L) | Applicant status view |
| `/apply/verify` | `src/app/(auth)/apply/verify/page.tsx` | CLIENT (49L) | **Placeholder stub** |
| `/e2e-signin` | `src/app/e2e-signin/page.tsx` | CLIENT (46L) | E2E test sign-in helper route (review prod exposure) |
| `/setup-admin` | `src/app/setup-admin/page.tsx` | CLIENT (241L) | Initial admin setup UI |
| `/profile` | `src/app/profile/page.tsx` | CLIENT (35L) | Shared profile redirect/view |

---

## 8. Public & Marketing Routes (8 pages)

| Route | File | Mode / LOC | Security / Perf Note |
|---|---|---|---|
| `/` | `src/app/page.tsx` → `(landing)/page.tsx` | SERVER (9L) → CLIENT (1549L) | Large monolithic client landing page |
| `/about` | `src/app/(marketing)/about/page.tsx` | SERVER (8L) | Static marketing |
| `/contact` | `src/app/(marketing)/contact/page.tsx` | SERVER (56L) | Static marketing |
| `/faq` | `src/app/(marketing)/faq/page.tsx` | SERVER (23L) | Static marketing |
| `/how-it-works` | `src/app/(marketing)/how-it-works/page.tsx` | SERVER (328L) | Static marketing |
| `/privacy-policy` | `src/app/(marketing)/privacy-policy/page.tsx` | SERVER (181L) | Static legal |
| `/rules-content` | `src/app/(marketing)/rules-content/page.tsx` | SERVER (92L) | **[HIGH RISK]** Reads `firestore.rules` from disk & exposes it publicly! |
| `/terms-and-conditions` | `src/app/(marketing)/terms-and-conditions/page.tsx` | SERVER (181L) | Static legal |

---

## 9. Unverified Items

- `[UNVERIFIED]` Line-by-line runtime rendering of authenticated pages in a live browser (strictly read-only static audit; no server booted or browser navigated).
- `[UNVERIFIED]` Whether `/e2e-signin` is blocked or guarded in production builds.
