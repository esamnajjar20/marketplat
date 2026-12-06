# MarketPlat UI/UX Implementation Plan

Status column reflects this PR. IDs match `UI_UX_AUDIT.md`.

| Task | Pri | Routes | Root cause | Solution | Files | Deps | Risk | Acceptance | Verification | Status |
|---|---|---|---|---|---|---|---|---|---|---|
| T-01 (F-01) | P1 | /profile/[id]/followers, /following | SSR called browser axios client, fails in Worker | Use `fetchServerApi` with API_WORKER binding, map pagination meta | the two page files | none | Low: same endpoint and response shape, error state kept | Page lists followers or shows the real empty state, not the error | tsc, source review. Live check needs deploy | Done, live check pending |
| T-02 (F-02) | P2 | 5 pages | Page-level `<main>` inside layout `<main>` | Replace with `<div>` | 5 page files | none | Very low, class names unchanged | One main landmark per page | tsc, source diff. Live check pending | Done |
| T-03 (F-03) | P2 | /saved-searches, /activity | Duplicate in-content header | Remove in-content header; shell header stays | 2 components | none | Low | Title shown once | source diff. Live check pending | Done |
| T-04 (F-04) | P2 | /notifications, /settings | Second `h1` in content | Demote to `h2` (same classes) | 2 components | none | Very low | One h1 per page | source diff | Done |
| T-05 (F-05) | P1 | all, mobile | Banners positioned independently | One stacking queue: only one banner visible at a time on <640px, install prompt deferred while update banner shows | `components/pwa/*`, layout | needs design decision on priority | Medium (PWA flows, service worker prompt) | At most one floating banner on 390px; update prompt still reachable | Browser at 320-414px | Partly done: install prompt moved above bottom nav and hidden while update banner shows; live check pending |
| T-06 (F-06) | P2 | breadcrumbs, footer, list links, /my-services | Small inline targets | Min 24px hit area via padding/`min-h` on breadcrumb/footer/list links; larger checkbox hit area | breadcrumb, footer, my-services components | none | Low (layout shifts) | Measured targets >= 24px | DOM measurement script | Partly done: breadcrumbs and footer links 24px min height; view-all links and checkboxes open |
| T-07 (F-07) | P2 | /sellers/[id], /shared, /messages/[id] | Missing h1 | Add an h1 (visually hidden where a visual title exists) | 3 components | none | Very low | h1 count = 1 | DOM measurement | Done (live check pending) |
| T-08 (F-08) | P3 | /products/[id] | Possible duplicate h1 variants | Confirm one is `hidden`; otherwise make one `h2` | ProductDetail.tsx | none | Low | h1 count visible = 1 | Browser | Open |
| T-09 | P1 | all | Gaps in audit coverage | Keyboard, contrast, dialogs, forms, filters, admin sub-pages, dark mode (the site is Arabic-only, LTR/English is out of scope) | n/a | deploy preview or local run | n/a | Findings added to the audit | Browser + axe | Open |
| T-10 | P2 | all | Design system unification (buttons, inputs, cards, tokens) requested in brief | Audit component duplication first; do not refactor without evidence | `components/ui`, `styles` | T-09 | High blast radius | Reviewed list of duplicates with owner sign-off | tsc, unit tests, browser | Not started |

Ordering: T-01..T-04 are independent and done. T-05 needs an owner decision. T-09 should precede T-10.
