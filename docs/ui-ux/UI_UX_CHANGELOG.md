# MarketPlat UI/UX Changelog (actual changes in this PR)

- `app/(public)/profile/[id]/followers/page.tsx`, `.../following/page.tsx`: fetch with `fetchServerApi` (`/follows/users/:id/followers|following?page&limit=20`, no-store, 5s timeout) instead of the browser axios client; nested `<main>` replaced by `<div>`.
- `app/(protected)/following/page.tsx`, `app/(protected)/stories/page.tsx`, `app/(public)/promoted/page.tsx`: nested `<main>` replaced by `<div>`.
- `components/profile/SavedSearchesList.tsx`: removed duplicate in-content title and description.
- `components/profile/ActivityTabsHub.tsx`: removed duplicate title and description on the timeline tab.
- `components/notifications/NotificationsPage.tsx`: summary card title `h1` to `h2`.
- `components/settings/SettingsTabsHub.tsx`: section titles `h1` to `h2`.
- `app/(public)/store/[slug]/stats/page.tsx`: nested `<main>` replaced by `<div>`.
- `components/pwa/InstallPrompt.tsx`: sits above the mobile bottom nav (`--bottom-nav-offset`) and is hidden while the update banner shows. `components/pwa/UpdatePrompt.tsx`: sets `data-update-banner` on `<html>` while visible.
- `components/ads/AdBreadcrumb.tsx`, `components/services/ServiceBreadcrumb.tsx`, `components/stores/ProductDetailSection.tsx`, `components/layout/PublicFooter.tsx`: links get a 24px minimum height.
- `components/shared/feedback/EmptyState.tsx`: new optional `titleAs` prop ('p' default, 'h1', 'h2'). `app/(public)/sellers/[id]/page.tsx` uses `h1`.
- `components/shared/SharedPayloadView.tsx`: empty-state title is an `h1`. `components/messages/ChatWindow.tsx`: participant name is an `h1`.
- Tests: `__tests__/ui-ux/emptyStateHeading.test.tsx` (4 tests), `__tests__/ui-ux/landmarks.test.ts` (70 route-file checks for a single main landmark).
- `docs/ui-ux/*`: audit, plan, test report, this changelog, and one "before" screenshot.

No API, auth, authorization, data or business-logic changes. No dependency changes.

## Run 3 (same PR, Draft)

- `sellers/[id]`, `stores/[id]`, `categories/[slug]` pages load through `fetchServerApi` (the working server route). Test: StorePage updated.
- Small targets fixed: EmptySearchAlternatives, PromotedLoadMore, my-services checkbox (h-6 w-6), saved-payments back link.
- Contrast: `--cat-product` and `--cat-service` darkened in light mode; new `--cat-foreground` token (white in light, dark in dark mode) used by the product/service badges; `--success` adjusted in both modes so success text on `success-soft` passes 4.5:1; message preview text in `ConversationRow` no longer uses 80% opacity. Test: `__tests__/ui-ux/badgeContrast.test.ts` (computes ratios from the CSS tokens).

## Run 4 (same PR, Draft)

- `BottomNav`: focus returns to the "أضف" or "استكشاف" button after its sheet closes. Tests added to BottomNav.test.tsx.
- `shared/ui/Checkbox`: 24x24 (was 16x16), affects admin tables and other row selection.
- `AdminAdRow`: featured badge text colour passes contrast. `AdminAuditLogsTable`: user search has aria-label.
- `FilterPriceRangeFields`: inline alert and aria-invalid when min > max. `search/SearchFilters`: price preset chips expose aria-pressed. Test: `__tests__/ui-ux/priceRangeValidation.test.tsx`.

## Run 5 (same PR, Draft)

- New `lib/useReturnFocus.ts`; `ui/dialog.tsx` and `ui/sheet.tsx` content now return focus to whatever opened them (works for controlled overlays without a Radix trigger: image viewers, sheets, dialogs). Test: `__tests__/ui-ux/returnFocus.test.tsx`. BottomNav keeps its earlier explicit restore (harmless duplicate).
- `globals.css`: the admin DevTools launcher is hidden while a modal dialog is open.
- Full `__tests__/components` run: 279 files pass.

## Run 6 (same PR, Draft)

- `AdForm`: a negative or non-numeric price now gives a field error and blocks step 2 (before, saving -5 on edit was a silent no-op). Tests in AdForm.test.tsx.
- `AdDetailMetadata`: price block now shows below `lg` (`data-testid="ad-mobile-price"`); before, the price appeared only in the desktop sidebar. Category chip prefers the Arabic name. The broken inline heart SVG (clipped icon on "حفظ الإعلان") is now lucide `Heart`.
- `AdDetailSidebar`: the owner sees the price panel (without seller card or safety tips). Tests in AdDetail.test.tsx.
- `ProductForm` and `ServiceListingForm`: pressing "التالي" on step 1 with empty fields now sets inline field errors (role=alert, aria-invalid) in addition to the toast. Tests added to both suites.

## Run 7 (same PR, Draft)

- New `lib/focusFirstInvalid.ts`: after a failed "التالي", focus moves to the first `aria-invalid` field in AdForm, ProductForm and ServiceListingForm. Test in ProductForm.test.tsx.
- Page titles: layouts for `/my-ads/[id]/edit`, `/my-store/products/[id]/edit`, `/my-services/[id]/edit`; metadata for `/requests/new`.
- `ImageUpload`: existing-image remove buttons are numbered ("إزالة الصورة 1"). Test updated.
- `MyCollectionsList`: move/edit/delete buttons include the collection name. Tests updated.
- `InstallPrompt` has `data-install-prompt`; the admin DevTools launcher moves up on desktop while it shows (CSS `:has`, not browser-verified after the change).

## Follow-up after live verification (separate Draft PR)

- `PriceInput`: input gets `aria-invalid` and `aria-describedby` pointing at the error (before, the error showed but focus could not move to the field).
- `ProductForm` and `ServiceListingForm`: the category and service-type select triggers expose `aria-invalid`, so focus-first-invalid reaches them.
- `CategoryFollowButton`: label includes the category name ("متابعة الفئة كتب وتعليم").
- `AdminScriptConsole`: on mobile the DevTools launcher moves above the install banner. CSS `:has`, not browser-verified.
- Tests: `__tests__/ui-ux/priceInputInvalid.test.tsx`, `categoryFollowLabel.test.tsx`.
- API: `users.repository.ts` store `_count.products` now counts only ACTIVE products, matching the stores repository (profile card said 12, store page 7). No test: apps/api dependencies are not installed here, so the API suite could not be run.
