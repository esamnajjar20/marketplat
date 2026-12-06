# MarketPlat UI/UX Test Report

Run on branch `feat/marketplat-comprehensive-ui-ux`, base `main` f6f91de, in a local clone (Node 22, `npm ci`).

| Check | Command | Result |
|---|---|---|
| Route types | `npx next typegen` | OK |
| TypeScript | `npx tsc --noEmit` (frontend) | 0 errors |
| ESLint (changed files only) | `npx eslint <9 changed files>` | 0 errors, 10 warnings (pre-existing rules such as react-hooks/exhaustive-deps and no-misused-promises in files I touched; none introduced by the edits) |
| Unit/component tests (related subset) | `npx vitest run notification settings activity saved follow profile stories promoted` | 39 files, 329 tests passed |
| Full vitest run | `npx vitest run` | Started but cut off by the 120s sandbox limit before a summary. Not reported as passed. |
| Production build | not run | Skipped by owner instruction |
| Playwright / e2e | not run | Skipped by owner instruction |
| CI workflows | not triggered | Standing rule: CI only when the owner says so |

Live browser measurements (before changes, on the deployed site): see `UI_UX_AUDIT.md` "Verified live". No live check of the changed pages was possible, because the branch is not deployed.

Not run: axe, keyboard traversal, contrast, screen reader, interactive flows.

Pre-existing: none of the lint warnings or failures were introduced by this branch; none were suppressed.

## Update 2 (second push)

| Check | Result |
|---|---|
| `npx tsc --noEmit` | 0 errors |
| `npx vitest run __tests__/ui-ux` (new) | 2 files, 74 tests passed. The landmark test caught one extra nested main (store stats), which is fixed. |
| `npx vitest run EmptyState pwa Install Update ChatWindow messages Footer Breadcrumb SharedPayload sellers ProductDetail` | 19 files, 176 tests passed |
| `npx eslint` on touched pwa/EmptyState/ChatWindow files and the new tests | 0 errors |
| Live check of any change | not done (not deployed) |

## Run 3

- tsc: clean. ESLint on touched files: 0 errors. Vitest: `__tests__/ui-ux` 80 passing; stores/categories/sellers/store suites passing after the StorePage fix.
- Not run, by instruction: production build, Playwright, CI.
- Live checks: contrast probe on 16 routes in light and dark; focus-ring probe on 6 routes. Fixes are code-only until deployed.

## Run 4

- tsc clean. Vitest: ui-ux, BottomNav (24) and filter suites passing (138 in the filter and ui-ux run).
- Live (browser): 22 admin tabs structure and contrast probe, dialog and menu open/Escape probe, /search filter probe. Not run: build, Playwright, CI, real Tab-order, screen reader.

## Run 6

- Unit: ServiceListingForm, ProductForm, AdForm, AdDetail suites and `__tests__/ui-ux`: 9 files, 174 passed, 10 skipped. `tsc --noEmit` clean. eslint: 0 errors.
- Live test data: one ad "اختبار UX audit - سيتم حذفه" (id cmxbv2tyx002zyta91fuioh0m) was created via /ads/create and deleted from /activity?tab=ads. It remains as a "محذوف" row in the admin list; its 2 uploaded images may remain on the image host. No product, service or collection was created.
- No production build, Playwright or CI was run.

## Run 7: live create/edit/delete flows (deployed site, before the run 6/7 fixes)

All made with the user's admin account, labelled "اختبار", then deleted from the UI:
- Product "اختبار منتج UX - سيتم حذفه" (id cmxbvktn8002fbrzerrud8rlj): created via 3-step wizard (price 15, 1 image), edited price to 25 (list showed 25 ₪), deleted through the "حذف المنتج؟" dialog (toast confirmed, gone from list).
- Service "اختبار خدمة UX - سيتم حذفها" (id cmxbvmsy7002obrzekdwuiqdu): created (price 30), edited to 45 (list showed 45 ₪), deleted through "حذف الخدمة؟" dialog (gone from list).
- Collection "اختبار مجموعة UX - ستحذف" (id cmxbvopvh002ybrzewmkc73f6): created, description edited, deleted through "حذف المجموعة؟" dialog (gone from list).
- Earlier: one ad (cmxbv2tyx002zyta91fuioh0m) created and deleted; it remains as a "محذوف" row in admin.
- Possible leftovers: uploaded test images on the image host (3 files, plus duplicates); soft-deleted product/service rows may exist in the database.
- Observation: uploading ONE file via the automation tool produced 2 previews in both the product and service forms, even without clicking the picker. Probably the tool firing the change event twice; not isolated in code.
- Collection dialog: submit button is disabled while the name is empty, so no error is shown (acceptable, noted).
- Not live-checked: the Run 7 changes (not deployed). Unit tests: ProductForm, ServiceListingForm, AdForm, MyCollectionsList, ui-ux suites pass; tsc clean.
