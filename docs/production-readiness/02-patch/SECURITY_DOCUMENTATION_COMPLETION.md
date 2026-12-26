# ADTU ITMS — Security Documentation Completion

**Purpose:** Closes outstanding security evidence gaps from [SECURITY_AND_ACCESS_CONTROL_AUDIT.md](./SECURITY_AND_ACCESS_CONTROL_AUDIT.md) without modifying code.  
**Baseline:** OWASP ASVS 5.0.0 + Live Source Verification.

---

## 1. Investigation of All 11 Outstanding Security Items

| # | Security Item | Severity | Exact Evidence | Status & Future Acceptance Criteria |
|---|---|---|---|---|
| 1 | **Razorpay `snake_case` vs `camelCase` mismatch** | **CRITICAL** | `create-order/route.ts:169-178` writes `user_id`, `order_type`, `duration_years`, `session_start_year`, `session_end_year`, `fee_revision_id`, `academic_policy_revision_id`. `verify-payment/route.ts:95-107` reads `userId`, `enrollmentId`/`studentId`, `studentName`/`userName`, `type`/`purpose` → **403**. `payment.service.ts:183,202-203` reads `notes.type || notes.purpose` & `notes.userId`. | **Verified bug.** Acceptance: reader helper accepts canonical `snake_case` **with legacy `camelCase` fallback**, verified by unit + live Razorpay tests. |
| 2 | **Backward compatibility for in-flight/legacy payments** | **HIGH** | Existing Razorpay orders may carry either `camelCase` (older) or `snake_case` (`create-order` current). Durable `public.payments` rows remain authoritative for `session_start_year`, `session_end_year`, `duration_years`, `valid_until`. | Acceptance: zero breakage for historical or in-flight orders; never invent missing amounts/dates/currencies. |
| 3 | **Payment owner, amount, currency & purpose validation** | **HIGH** | Both `verify-payment` and `webhook/razorpay` fetch authoritative order/payment from Razorpay and bind integer paise amount & `'INR'` currency. `verify-payment` checks `trustedUserId === auth.uid`. | Acceptance: preserve strict fail-closed `400`/`403`/`502` checks after fixing key names. |
| 4 | **Selective Firebase token revocation (`checkRevoked: true`)** | **HIGH** | All **26 files** calling `.verifyIdToken(...)` omit `checkRevoked: true` (full list in [AFFECTED_FILE_INVENTORY.md](./AFFECTED_FILE_INVENTORY.md)). | Acceptance: enable `checkRevoked: true` on privileged/sensitive mutations (admin, payments, role changes, deletes) first; measure added latency before applying globally. |
| 5 | **77 API handlers without rate limiting** | **MEDIUM** | Exact route-by-route list verified in [COMPLETE_API_SECURITY_ROUTE_MATRIX.md](./COMPLETE_API_SECURITY_ROUTE_MATRIX.md). Mostly `verifyApiAuth` (49), direct `verifyIdToken` (19), public reads, webhooks, and `admin/alerts`. | Acceptance: apply appropriate tier limits (strict on auth/webhooks/mutations, forgiving on campus NAT reads). |
| 6 | **`/api/metrics` secret fallback** | **MEDIUM** | `src/app/api/metrics/route.ts:105`: `process.env.METRICS_SECRET \|\| process.env.AM_WEBHOOK_SECRET`. | Acceptance: require dedicated `METRICS_SECRET` only (fail closed if unset when bearer-auth path used). |
| 7 | **Public `/rules-content` exposes `firestore.rules`** | **HIGH** | `src/app/(marketing)/rules-content/page.tsx:15-16` reads `firestore.rules` from disk; listed in `PUBLIC_ROUTES` (`src/proxy.ts:84`). | Acceptance: confirm if intentional; otherwise remove/gate behind admin auth. |
| 8 | **`/e2e-signin` production protection** | **LOW** | `src/app/e2e-signin/page.tsx:41-45` **already calls `notFound()`** when `NODE_ENV === 'production' && NEXT_PUBLIC_E2E_STAGING !== 'true'`. | **Verified guarded.** Keep `NEXT_PUBLIC_E2E_STAGING` strictly unset in production builds. |
| 9 | **CSP for MapLibre, Firebase, Razorpay** | **MEDIUM** | `next.config.ts:210-313` permits `worker-src 'self' blob:`, `fonts.openmaptiles.org`, `demotiles.maplibre.org`, Razorpay, Firebase, Cloudinary, Supabase, plus overly broad `ws://* wss://* ws: wss:` and `'unsafe-inline' 'unsafe-eval'`. | Acceptance: restrict `connect-src` WebSocket origins to explicit deployment WS hosts in prod without breaking MapLibre/Firebase/Razorpay. |
| 10 | **NGINX vs Next.js frame headers** | **LOW** | `nginx/nginx.conf` sets `X-Frame-Options: DENY` vs `next.config.ts` `SAMEORIGIN`. | Acceptance: align both to `DENY` (unless an intentional same-origin iframe exists) and verify Razorpay checkout modal unaffected. |
| 11 | **Obscure admin URL `/admin/sys-renewal-config-x9k2p`** | **LOW–MED** | `src/app/admin/sys-renewal-config-x9k2p/page.tsx` uses a security-by-obscurity slug. | Acceptance: rely solely on server-side admin RBAC; optionally normalize route path with redirect if desired. |

---

## 2. Explicit Non-Applicable Security Recommendations

1. **Argon2id / custom password storage:** **NOT APPLICABLE.** ADTU ITMS delegates all password/credential storage and verification exclusively to **Firebase Authentication**. Introducing Argon2id or a custom password table would create unnecessary attack surface and split identity authority.
2. **Secure session cookies (`HttpOnly`/`SameSite`/`Secure`):** **NOT APPLICABLE.** The application intentionally uses Firebase Web SDK **IndexedDB persistence** with **`Authorization: Bearer <idToken>`** headers on API calls and Path B first-message JWT auth on WebSockets. Dead cookie probes were already removed from `src/proxy.ts`. Instead of adding cookie sessions, strengthen existing bearer-token verification (`checkRevoked: true`, MFA for privileged accounts).

---

## 3. Dependency Security & Remaining Unverified Items

- **`npm audit`:** `[UNVERIFIED]` — not executed in this read-only session. Run `npm audit --omit=dev` as the first step of Phase A.
- **MFA/2FA:** `[SOURCE VERIFIED MISSING]` — 0 occurrences of `multiFactor`/`mfa`/`totp`/`2fa` in `src/`. Plan Firebase Auth MFA enrollment for `admin` and `moderator` roles.
- **Service-Role RLS Reality:** All 32 tables have RLS enabled, but Next.js uses `getSupabaseServer()` (`service_role`, bypasses RLS). Every API handler's authZ/ownership check is therefore the primary runtime barrier.
