# MarketPlat UI/UX Audit (2026-12-06)

Scope and honesty note: this audit combines (a) live DOM measurements in a real signed-in browser session (admin account) on https://marketplat.esamnajjar6.workers.dev and (b) reading the source in `frontend/`. Anything not listed under "Verified live" was not browser-verified. Visual (pixel) review was done for ONE page only (`/saved-searches` at 390px). The rest of the live pass is automated DOM measurement, not a designer's visual review. Production build and Playwright were skipped by the owner's instruction.

Baseline: `main` at f6f91de (includes #161-#172). Framework: Next.js (App Router) on Cloudflare via OpenNext, Tailwind, Radix UI, TanStack Query, RTL Arabic default (`<html lang="ar" dir="rtl">`, confirmed live).

## Route inventory

73 `page.tsx` files under `frontend/app` Groups: public 32 (including `/`), auth 5, protected 32 (including dynamic edit/detail routes), admin 2, offline/update 2.

| Coverage | Count |
|---|---|
| Page routes in source | 73 |
| Distinct URLs opened live (static + one sample id per dynamic route, plus a 404 URL) | 66 |
| Dynamic routes NOT opened live (need specific data or are destructive/edit flows) | my-ads/[id]/edit, my-services/[id]/edit, my-store/products/[id]/edit, my-store/collections/[id], orders/[id], account/sales/[id]/receipt, service-requests/[id], requests/[id], store/[slug]/stats, reset-password (token), several admin sub-sections |
| Auth pages (/login /register /forgot-password) | `/login` opened signed-out once; the other three redirect to /dashboard when signed in, so only source-reviewed |

Viewports measured (page-level horizontal overflow, headings, landmarks, tap targets, unnamed controls): 390px on all 66 URLs; 320px on 64 of 66; 360, 375, 414, 480, 768, 1024, 1280, 1440, 1920 on 12 key routes (/, /ads, ad detail, /products, product detail, /search, /login, /dashboard, /settings, /messages, /my-store, /notifications).

## Verified live

- No page-level horizontal scroll at any tested width/route (0 hits across ~270 route-viewport samples).
- `<html lang="ar" dir="rtl">` on every sampled page; skip link present; one `<main>` on layout-level pages.
- Unknown route renders the branded 404 page (status 200 by owner decision C, with noindex).
- Auth pages redirect signed-in users to /dashboard.

## Findings

Severity follows the brief (P0-P3). "Fixed" means changed in this PR and checked with tsc/eslint/vitest only; live verification needs a deploy, which was not done.

| ID | Sev | Routes | Finding | Evidence | Files | Status |
|---|---|---|---|---|---|---|
| F-01 | P1 | /profile/[id]/followers, /profile/[id]/following | Page always shows "تعذّر تحميل المتابعين" even for an existing user with 0 followers. SSR used the browser axios client, which cannot reach the API worker from the Worker (see `serverApiAdapter.ts` header), and the catch swallowed it. API itself returns 200. | Live: anonymous curl of the page HTML contains the error text; API `GET /follows/users/<id>/followers` returns 200 `data: []`. | `app/(public)/profile/[id]/followers/page.tsx`, `.../following/page.tsx` | Fixed (uses `fetchServerApi`) |
| F-02 | P2 | /following, /stories, /promoted, /store/[slug]/stats, /profile/[id]/followers, /profile/[id]/following | Nested `<main>` (layout already renders `<main id="main-content">`). Screen readers see two main landmarks. | Live: `main=2` on the first five; the sixth (store stats) was found by the new landmark test, not live. | six page files | Fixed (`<div>`) |
| F-03 | P2 | /saved-searches, /activity (timeline tab) | Page title and description rendered twice (shell header plus in-content header). | Live screenshot at 390px (`assets-before-saved-searches-390.png`), DOM shows two visible h1. | `components/profile/SavedSearchesList.tsx`, `components/profile/ActivityTabsHub.tsx` | Fixed (removed in-content duplicate) |
| F-04 | P2 | /notifications, /settings | Two `h1` per page (shell header plus an in-content one). | Live DOM: h1=2. | `components/notifications/NotificationsPage.tsx`, `components/settings/SettingsTabsHub.tsx` | Fixed (in-content ones are `h2`). Visual repeat of the word "الإشعارات" in the summary card remains (P3). |
| F-05 | P1 | all pages, mobile | Three floating layers stack on small screens: "update available" banner at top, install prompt above the bottom nav, plus the admin DevTools button. On 390px they cover roughly a quarter of the viewport and overlap content/header. (DevTools is admin-only and intentional.) | Live screenshot 390x844 on /saved-searches. | `components/pwa/InstallPrompt.tsx`, `UpdatePrompt.tsx` | Fixed in part: install prompt now sits above the mobile bottom nav (it covered the nav labels) and hides while the update banner shows. The admin-only DevTools button was left as is (intentional). Needs live check |
| F-06 | P2 | breadcrumbs (ad/service/product detail), footer links (Privacy/Terms), "view all" links on /search, /promoted, saved-payments back link | Interactive targets smaller than 24x24 CSS px (WCAG 2.2 SC 2.5.8). | Live measurement, `small` count 4-7 per page; /my-services has 21 (checkboxes and links). | footer/breadcrumb components, `app/(protected)/my-services` | Open |
| F-07 | P2 | /sellers/[id] (error state), /shared (empty state), /messages/[id] | No `h1` on the page. | Live: h1=0. | page/client components | Fixed: h1 added to /sellers/[id] error state (EmptyState `titleAs`), /shared empty state, and the chat header name on /messages/[id] |
| F-08 | P3 | /products/[id] | Two `h1` elements with the same product name in the DOM (lines 122 and 166 of `ProductDetail.tsx`), probably a mobile and a desktop variant. Not checked whether one is hidden with `display:none` (hidden ones are ignored by screen readers). | Source plus live DOM count. | `components/stores/ProductDetail.tsx` | Open, unverified |
| F-09 | P3 | /sellers/[user id], /service-providers/[user id] | A user profile id opened under these routes shows an error / 404. Probably the routes expect a different id type (store/provider id), so this may be correct. | Live. | n/a | Needs owner confirmation |

### Checked and NOT defects (false positives from the automated pass)

- Links/buttons reported as "no accessible name" on /notifications, /my-services and the home page: the content is inside `content-visibility` containers, so `innerText` was empty. Source shows visible text (for example "تعليم كمقروء"). Not a defect.
- `select` elements reported as unlabeled on /complete-profile, /settings, /my-services/new, /my-store/products/new: these are the hidden form-bridge `select` elements Radix renders. The visible triggers have `FormField` labels with matching `htmlFor`/`id` (checked in `ProfileSettingsForm.tsx`).

## Not audited (be explicit)

Keyboard-only traversal, focus-ring contrast, color contrast ratios, screen reader output, dialogs/drawers/image viewer behavior, form submission and validation flows, filters/sorting/pagination behavior, admin sub-pages, dark mode, low-end device and slow network behavior, and pixel-level visual review of all pages except one. These remain open work, listed in the plan.

## Run 3 findings

Browser-verified (signed in as admin, 390px, light and dark, 16 routes; computed-style contrast probe):
- F-10 SSR title fallbacks: `/categories/electronics` title was "الفئات | سوق غزة" and `/stores/<id>` was "متجر | سوق غزة". These are the generateMetadata catch fallbacks, so server-side axios calls fail on the deployed Worker. Fixed in code (not yet live-verified, needs a deploy).
- F-11 Contrast (AA): white text on the product/service badges 3.70 and 3.73 (light), 2.04 and 2.58 (dark); success text on success-soft 4.25 to 4.43 (both modes); messages preview text 3.73. Fixed in tokens, covered by tests. Not re-measured live after the fix (needs a deploy).
- Keyboard: on 6 routes (/, /ads, /search, /login, /messages, /settings) every focusable element (first 60) showed a focus ring when focused by script; a skip link exists. Real Tab-order was not exercised.
- Resolved, not defects: F-08 (two product h1s sit in `lg:hidden` and `hidden lg:block`, only one is visible). F-09 (`/sellers/[id]` and `/service-providers/[id]` are legacy URLs keyed by profile ids, not user ids; the real bug was the failing SSR fetch). F-06 remainder fixed (see changelog).
- False positives ignored: separator spans with `text-border` and icon spans (decorative), the login primary button 3.41 reading (a transition frame; settled colour is 253,251,247 on 57,127,86, about 5:1).



## Run 4 findings

Scope note: the site is Arabic-only. LTR/English was dropped from the audit (user, Dec 6). RTL/Arabic is covered by every check below.

Browser-verified (admin session, desktop viewport 1270px):
- Admin: all 22 `?tab=` sub-pages load with one h1, one main, no page-level horizontal scroll, no broken images, no unnamed controls. Findings: (a) row checkboxes 16x16 on ads, users, sellers tables (fixed: shared Checkbox now 24x24); (b) the "مميز" badge used the light warning colour on cream, ratio 2.44 (fixed: `text-warning-strong`, `dark:text-warning`); (c) audit-logs user search input had no accessible name (fixed, aria-label). monitoring and infrastructure report a few elements wider than the viewport inside tab strips and forms; the page itself does not scroll sideways, so likely intentional scrollers (not investigated further). Infrastructure has two small bare inputs (checkbox and range), not fixed.
- Dialogs and menus: the "أضف" sheet, user menu and theme menu open with correct roles, focus moves inside, Escape closes. The "أضف" sheet lost focus to `body` on close (no Radix trigger). Fixed in BottomNav for both sheets (focus returns to the opener), covered by 2 tests. The admin DevTools button showed no dialog or menu role after click (not investigated). The image viewer was not exercised: the one ad I opened has no image.
- Filters on /search: price chip updates the URL and reset clears it. Chips had no pressed state exposed (fixed: `aria-pressed`). Entering min 500 and max 100 gave no message and the results area showed a generic load error (fixed: inline alert and aria-invalid in the shared `FilterPriceRangeFields`, used by 4 filters, 6 tests; whether the API itself errors on an inverted range was not isolated).

Code-only (not browser-verified): design-system duplication audit. `components/shared/ui/*` re-exports `components/ui/*` (shadcn), so Button, Badge, Input, Dialog, Sheet are already single implementations (shared import counts: Button 211 files, Badge 60, Input 62, Dialog 30; direct `ui/` imports 1 to 3). Remaining drift: about 400 raw `<button>`, 113 `<input>`, 34 `<select>`, 30 `<textarea>` outside the kit, 67 hardcoded hex colours and 47 `text-[Npx]` sizes in TSX. Not refactored: too large and risky for one PR without visual regression checks.

Not done: real Tab-order traversal (the tool offers no key presses, only scripted focus), screen reader output, the image viewer, form submit flows that would create data. Fixes above are not live-verified until deployed.

## Run 5 findings

Browser-verified (admin session, desktop):
- Image viewer (product gallery): opens as a labelled dialog, focus moves inside, Escape closes, body scroll locks, image loads (1200px). Bugs: focus fell to `body` after close (opener is a plain button, no Radix trigger), and the admin DevTools launcher floated above the open viewer. Both fixed (see changelog). The ad pages I opened had no gallery; `/ads` list rendered no ad cards at the time of the check (not investigated, may be data or a transient API issue).
- DevTools: opens a labelled non-modal `section` ("أدوات المطوّر", `dir="ltr"`), not a dialog. Intentional for an admin tool; no change.
- Inverted price range: the API answers 400 "minPrice must not exceed maxPrice" (checked with GET, 0.3s; one earlier identical request hung 25s, treated as transient). The UI showed a generic load error; the inline alert added in run 4 now explains it.
- Save-search dialog: labelled, offers product, ad, service. I clicked "منتج" for an empty search; no saved search appeared in the list afterwards and nothing was created, so nothing to clean up. The result of that click (error or no-op) was not isolated.

Created test data: none.

## Run 6 findings (live, test account, Arabic site)

Browser-verified on the deployed site (before these fixes):
- `/ads` showing no cards is correct data: the admin list shows every ad as deleted, sold or expired, and the public API returns total 0. Not a bug.
- Inverted price range request: API returns 400 "minPrice must not exceed maxPrice" (one identical request hung about 25s, transient).
- Real Tab order on `/` (key presses): 22 stops, RTL order correct, visible focus ring on each, skip link first.
- Image viewer: arrows work in RTL, Tab stays inside, Escape closes (focus return was missing; fixed in run 5).
- Ad create wizard: empty "التالي" shows role=alert errors and aria-invalid, but focus does not move to the first invalid field (minor, not fixed).
- Ad detail showed no price below lg and none for the owner on desktop. Category chip was English while breadcrumb was Arabic. "حفظ الإعلان" icon was clipped. All fixed in run 6 (code and unit tests; the mobile non-owner view was NOT live-verified because no other ads exist).
- Product and service create forms: empty "التالي" gave only a toast. Fixed (unit tested, not re-checked live).
- Edit price -5 was silently ignored. Fixed (unit tested).
- `/my-ads/<id>/edit` and `/requests/new` have the generic title "سوق غزة" (not fixed). Edit-page remove-image buttons share one name without an index (not fixed).
- Admin DevTools button overlaps the install banner at bottom-left on desktop (not fixed).
- Delete in `/activity?tab=ads` is immediate with an undo toast, no confirmation.
- Upload step showed 2 previews for one file; likely a test-tooling artifact, not isolated. Remove-image thumbnail looks like a large red circle with a tiny ×.

Not audited: screen reader (NVDA/VoiceOver) pass; product, service and collection create/edit/delete live flows.
