# MarketPlat

منصة إعلانات مبوّبة (classifieds) على شكل monorepo: واجهة ويب، API، تطبيق موبايل، وعمّال خلفية (workers).

> ملاحظة: الـ README القديم (ملاحظات "فجوة #7 - تحليلات السلوك") انتقل إلى `docs/ANALYTICS_GAP7_README_AR.md`. للتفاصيل المعمارية راجع `PROJECT_MAP.md` و `docs/`.

## هيكل المجلدات

| المسار | الوصف |
| --- | --- |
| `frontend/` | واجهة الويب (Next.js). تستخدم **npm** داخليًا. |
| `apps/api/` | الـ API (Express + Prisma). اسم الحزمة `classifieds-platform-backend`. |
| `apps/mobile/` | تطبيق الموبايل (`@marketplat/mobile`). |
| `apps/go-worker/` | عامل Go للمهام الخلفية. |
| `packages/contracts/` | أنواع وعقود مشتركة (`@marketplat/contracts`). **لازم تُبنى قبل الـ API.** |
| `workers/` | Cloudflare workers (`cf-api-proxy`, `keepalive-worker`). |
| `shared/` | كود مشترك (cache, filters, password policy). |
| `supabase/`, `deploy/`, `tools/`, `docs/` | إعدادات، نشر، سكربتات، وثائق. |

## المتطلبات

- Node.js `>=22.18 <25` (انظر `.nvmrc`)
- pnpm `10.18.0` (`corepack enable` يكفي)
- PostgreSQL و Redis لتشغيل الـ API فعليًا واختبارات الـ integration
- Go (فقط لـ `apps/go-worker`)

## التثبيت والإعداد

```bash
# 1) تثبيت حزم الـ monorepo (API، contracts، workers، mobile)
pnpm install --frozen-lockfile

# 2) بناء حزمة contracts أولًا (مطلوب، وإلا الـ API واختباراته تفشل)
pnpm --filter @marketplat/contracts build

# 3) توليد Prisma client
pnpm --filter classifieds-platform-backend prisma:generate

# 4) تثبيت حزم الواجهة (npm، منفصلة)
npm --prefix frontend ci
```

## متغيرات البيئة

```bash
cp apps/api/.env.example apps/api/.env
cp frontend/.env.example frontend/.env.local
```

- في `apps/api/.env.example` الأسطر المعلّقة بـ `#` اختيارية. فعّلها وعبّي قيمة حقيقية فقط لما تحتاجها. القيم الفاضية غير مقبولة (التحقق في `apps/api/src/config/env.ts` يرفضها).
- القيم الموجودة في المثال (مثل `JWT_SECRET`) مجرد أمثلة. غيّرها بقيم سرية حقيقية في أي بيئة غير محلية.
- لا ترفع ملفات `.env` الحقيقية إلى git.

## التشغيل

```bash
pnpm dev:api        # الـ API
pnpm dev:web        # الواجهة (http://localhost:3000)
pnpm dev:mobile     # تطبيق الموبايل
pnpm dev:all        # الكل مع بعض
```

## البناء

```bash
pnpm build:api
pnpm build:web
pnpm build:all
```

## الاختبارات

```bash
pnpm test:web        # frontend (vitest)
pnpm test:api        # API (jest)
pnpm test:contracts  # contracts
pnpm test:all        # الكل
```

ملاحظات للاختبارات:

- اختبارات الـ API تحتاج heap أكبر من الافتراضي (ts-jest يفحص الأنواع): `NODE_OPTIONS=--max-old-space-size=4096`.
- لتشغيل اختبارات الـ unit بدون قاعدة بيانات: `SKIP_DB=1 pnpm test:api tests/unit`.
- اختبارات `apps/api/tests/integration` وبعض اختبارات الـ unit تحتاج PostgreSQL و Redis شغّالين.

## فحوصات الجودة

```bash
pnpm type-check:all
pnpm lint:all
```
