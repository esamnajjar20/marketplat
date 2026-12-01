# PROJECT_MAP — خريطة المشروع (اقرأها أولًا بدل فتح الملفات)

Monorepo (pnpm workspaces: `apps/*`, `packages/*`, `workers/*`). Node >=22.18، pnpm 10.18.0.
الواجهة `frontend/` تستخدم npm داخليًا (`npm --prefix frontend ...`).

## خرائط تفصيلية (مولّدة — اقرأ المناسب فقط)
`docs/maps/api.md` · `go-worker.md` (حزم + routes + lock IDs) · `frontend.md` (الصفحات) · `mobile.md` (الشاشات) · `ci-tools.md`.
تحديثها بعد تغيير الهيكل: `pnpm map`.

## الشجرة
```
apps/
  api/              Express + Prisma (الحزمة: classifieds-platform-backend)
    prisma/         schema.prisma + migrations
    src/
      server.ts app.ts config/ middlewares/
      routes/       ملف routes لكل مجال (index.ts يجمعها)
      modules/      <مجال>/<ميزة>  (انظر "مجالات API")
      shared/       buffers/ cache/ go-worker/ outbox/ redis/ queue/ jobs/ locks/ auth/ ...
    tests/ load-tests/ scripts/ docs/
  go-worker/        عامل Go (انظر ARCHITECTURE.md فيه)
    cmd/server/     wiring فقط: main, config, server(routes), workers, handlers_*, joblock, locks
    internal/<ميزة>/ المنطق وSQL (حزمة لكل مهمة) + rediswire/ (عميل Redis يدوي)
  mobile/           تطبيق Expo (@marketplat/mobile): app/ (شاشات) + src/
frontend/           Next.js (OpenNext/Cloudflare): app/ components/ hooks/ lib/ store/ providers/
                    e2e/ __tests__/ docs/ public/ android/ ios/ (Capacitor)
packages/contracts/ العقود المشتركة (@marketplat/contracts) — تُبنى قبل API
workers/
  cf-api-proxy/     Cloudflare gateway + سياسة الكاش (@marketplat/cf-api-proxy)
  keepalive-worker/ Cloudflare keepalive
shared/             cache-policy.json, cache/, filters/, password-policy.ts (مشتركة بين الكل)
tools/              سكربتات تدقيق وبناء (sync-cache-artifacts.mjs, verify-*.mts, dev-all.mts)
supabase/ deploy/   إعدادات Supabase، crontab.example
docs/               توثيق (architecture/, operations/, ...) — docs/archive قديم، تجاهله
.github/workflows/  CI (ci.yml الرئيسي) + load tests + deploy/cron
```

## مجالات API (`apps/api/src/modules/`)
- classifieds: ads, categories, requests
- commerce: collections, customers, marketplace-orders, product-categories, products, promotions, sales, store-types, stores
- discovery: home, recommendations, search
- engagement: activity, badges, conversations, favorites, follows, notifications, saved-searches, stories
- identity: auth, sellers, users
- platform: admin, analytics, internal-go-worker, media, observability, user-simulator
- services: appointments, service-*, ...
- trust: audit-logs, blocked-users, fraud, reports

## العلاقة بين API وعامل Go
Express يستدعي `/internal/jobs/*` على Go عبر `apps/api/src/shared/go-worker/executeWithFallback.ts`،
وإن فشل ينفّذ المهمة بنفسه. الاثنان يتشاركان أقفال Postgres الاستشارية
(`apps/go-worker/cmd/server/locks.go` — لا تُعاد ترقيمها). مخازن المشاهدات/التحليلات
تُكتب في Redis من Express (`src/shared/buffers/`) ويفرّغها Go (`internal/viewsbuffer`, `analyticsbuffer`, `activitybuffer`).

## أوامر شائعة (من الجذر)
| الغرض | الأمر |
|---|---|
| تشغيل API / الويب / الكل | `pnpm dev:api` / `pnpm dev:web` / `pnpm dev:all` |
| بناء الكل | `pnpm build:all` |
| اختبارات | `pnpm test:api` · `pnpm test:web` · `pnpm test:contracts` · `make -C apps/go-worker test` |
| فحص أنواع / lint | `pnpm type-check:all` · `pnpm lint:all` |
| تحقق من البنية | `pnpm verify:workspace` · `pnpm verify:prisma-layout` |

## قواعد مهمة
- أي تعديل على `package.json` لحزمة يتطلب تحديث `pnpm-lock.yaml` (Docker يستخدم `--frozen-lockfile`).
- Dockerfile الـ API يُبنى من الجذر: `docker build -f apps/api/Dockerfile .`
- Go: المنطق في `internal/`، و`cmd/server` للربط فقط. مهمة جديدة = حزمة + lock ID جديد + route.
- بيئة Go تتطلب Go 1.27.x (انظر go.mod).

## ملفات ضخمة لا تقرأها (مُستبعدة في `.claude/settings.json`)
package-lock.json (ثلاثة)، `frontend/docs/prefetch-review-manifest.json`،
`frontend/docs/HTTP_REQUEST_CALLSITE_INVENTORY.csv`، `frontend/lib/vendor/jsQR.js`،
`frontend/public/sw.js`، `apps/api/load-tests/catalog/route-inventory.js`، `docs/archive/`.
استخدم Grep بدل القراءة الكاملة. `pnpm-lock.yaml` و`prisma/schema.prisma` كبيران: اقرأ بالمقاطع.
