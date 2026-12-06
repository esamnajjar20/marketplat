# MarketPlat UI/UX Changelog (actual changes in this PR)

- `app/(public)/profile/[id]/followers/page.tsx`, `.../following/page.tsx`: fetch with `fetchServerApi` (`/follows/users/:id/followers|following?page&limit=20`, no-store, 5s timeout) instead of the browser axios client; nested `<main>` replaced by `<div>`.
- `app/(protected)/following/page.tsx`, `app/(protected)/stories/page.tsx`, `app/(public)/promoted/page.tsx`: nested `<main>` replaced by `<div>`.
- `components/profile/SavedSearchesList.tsx`: removed duplicate in-content title and description.
- `components/profile/ActivityTabsHub.tsx`: removed duplicate title and description on the timeline tab.
- `components/notifications/NotificationsPage.tsx`: summary card title `h1` to `h2`.
- `components/settings/SettingsTabsHub.tsx`: section titles `h1` to `h2`.
- `docs/ui-ux/*`: audit, plan, test report, this changelog, and one "before" screenshot.

No API, auth, authorization, data or business-logic changes. No dependency changes.
