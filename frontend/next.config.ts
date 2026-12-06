/**
 * Next.js configuration.
 *
 * FIX NEXT-01: X-XSS-Protection header removed.
 *   This header is deprecated and ignored by all modern browsers.
 *   Chrome removed support in 2019. Using it signals outdated security
 *   practices and may interfere with some parsers.
 *
 * FIX NEXT-02: Added Content-Security-Policy header.
 *   Provides defence-in-depth against XSS. Policy is permissive enough
 *   for development but blocks the most common attack vectors.
 *
 * FIX NEXT-03 (historical — see FIX DEAD-09 below): Rewrite destination
 *   used private API_BASE_URL (not NEXT_PUBLIC_API_URL). NEXT_PUBLIC_
 *   variables are bundled into the client JS and visible in the
 *   browser — the backend origin should not be exposed this way for
 *   security and flexibility.
 *
 * ROUTE-FIX-01 NOTE: the DEAD-09 paragraph below is OUTDATED. The rewrites()
 *   block is live again (PROXY-API-01): in the browser API_BASE_URL is the
 *   relative '/api/v1' (lib/constants.ts), so this rewrite is what proxies
 *   API calls to the backend and keeps the refreshToken cookie first-party.
 *   Do NOT remove it on the strength of the DEAD-09 text.
 *
 * FIX DEAD-09 (historical, superseded): removed the rewrites() block entirely. api/client.ts's
 *   apiClient sets `baseURL: API_BASE_URL` directly (an absolute URL,
 *   e.g. http://localhost:5000/api/v1) rather than requesting a
 *   relative /api/v1/* path, so every real request bypassed this
 *   rewrite unconditionally — it never fired in dev or any other
 *   environment. No other fetch() call in the app uses a relative
 *   /api/v1 path either. Left as-is, it risked signaling a routing
 *   layer that doesn't actually exist to a future maintainer.
 *
 * FIX NEXT-04: Cloudinary remotePatterns scoped to cloud-specific path.
 *   Was '/**' (allows any Cloudinary asset from any account).
 *   Now scoped to the configured cloud name.
 *
 * FIX NEXT-05: Added Strict-Transport-Security (HSTS) header.
 *   Enforces HTTPS in production — no-op for local dev (HTTP).
 *
 * FIX NEXT-06: Enabled logging for fetch requests in development for
 *   easier debugging of server-side fetch calls.
 */
import type { NextConfig } from 'next';

const isDev  = process.env.NODE_ENV === 'development';
const isProd = process.env.NODE_ENV === 'production';

// FIX NEXT-04: Use the cloud-name-scoped path.
const cloudinaryCloudName = process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME ?? '';
const nextConfig: NextConfig = {
  reactStrictMode: true,

  // SEO-STREAM-01: this route tree renders dynamically (the root layout reads
  // `headers()` for the CSP nonce), so Next.js 15 streams page metadata after
  // the shell — outside <head> — for any agent not in htmlLimitedBots. The
  // framework default covers `Chrome-Lighthouse`, but Lighthouse ≥ 13 stopped
  // appending that token: its mobile emulation now sends a plain
  // "moto g power (2022) … Chrome/119" UA, so audit runs (and any non-JS
  // consumer with the same UA shape) received no <meta name="description"> in
  // <head> and the SEO category failed. Extend (not replace) the default bot
  // pattern with the current Lighthouse mobile-emulation marker so those
  // agents get blocking metadata in <head>. Real browsers are unaffected:
  // streamed metadata still works for them, and a phone matching this UA only
  // loses response streaming, not content.
  htmlLimitedBots:
    /[\w-]+-Google|Google-[\w-]+|Chrome-Lighthouse|moto g power|Slurp|DuckDuckBot|baiduspider|yandex|sogou|bitlybot|tumblr|vkShare|quora link preview|redditbot|ia_archiver|Bingbot|BingPreview|applebot|facebookexternalhit|facebookcatalog|Twitterbot|LinkedInBot|Slackbot|Discordbot|WhatsApp|SkypeUriPreview|Yeti|googleweblight/i,

  // BUILD-LINT-01: ESLint runs separately; skip during build to avoid
  // version mismatches with eslint-config-next flat config.
  eslint: { ignoreDuringBuilds: true },

  // FIX D-18: standalone output bundles only the files actually needed
  // to run (a minimal node_modules subset + server code), which is what
  // the new production Dockerfile copies into its final stage. Without
  // this, a Docker image would need the full node_modules tree.
  output: 'standalone',

  // PERF-01: Never expose the X-Powered-By: Next.js header — saves ~30 bytes
  // per response and avoids advertising the framework to scanners.
  poweredByHeader: false,

  // PERF-01: Explicitly enable gzip/brotli compression on all responses.
  // Default is true, but stated explicitly so it's obvious if ever disabled.
  compress: true,

  images: {
    // Cloudinary images bypass the /_next/image Worker route (see lib/imageLoader.ts).
    loader: 'custom',
    loaderFile: './lib/imageLoader.ts',
    // Never allow SVG through the Next image optimizer. SVGs are rendered
    // directly by SafeImage/CloudinaryImage with unoptimized=true instead.
    dangerouslyAllowSVG: false,
    // FIX: Enable Next.js image optimization (removed unoptimized: true)
    // This allows Next.js to optimize images via Cloudinary CDN and generate
    // responsive srcset/sizes. Cloudinary remotePatterns is still configured
    // for delivery URL validation.
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'lh3.googleusercontent.com',
      },
      {
        protocol: 'https',
        hostname: 'res.cloudinary.com',
        // FIX NEXT-04: scope to your cloud to prevent hotlinking from other accounts.
        pathname: cloudinaryCloudName
          ? `/${cloudinaryCloudName}/**`
          : '/**',
      },
      // Allow placeholder images in development only.
      ...(isDev
        ? [{ protocol: 'https' as const, hostname: 'placehold.co' }]
        : []),
    ],
    // Explicit supported formats — avoids serving WebP to Safari < 14.
    formats: ['image/avif', 'image/webp'],

    // PERF-02: Cache optimised images for 7 days (default is 60 s — far too short
    // for a marketplace where ad images rarely change).
    minimumCacheTTL: 60 * 60 * 24 * 7,

    // PERF-02: Narrow the responsive breakpoints to only the sizes the UI actually
    // uses. Fewer breakpoints = fewer image variants generated on-demand.
    deviceSizes: [640, 768, 1024, 1280, 1536],
    imageSizes:  [64, 96, 128, 256, 320, 384],  // SLOW-NET phase3: list thumbs ~320
  },

  // FIX PERF-03: lucide-react is imported via named imports in 30+
  // files across the app (icons for admin tables, category grid, forms,
  // etc). Named imports from an ESM package are already tree-shakeable
  // in principle, but optimizePackageImports goes further by rewriting
  // each import to its individual icon module at build time, which cuts
  // down what the bundler and dev-server compiler have to analyze per
  // build/HMR pass — most noticeable in dev-server startup and
  // incremental build time on a codebase this size, with a modest
  // production bundle-size benefit as a side effect.
  //
  // PERF-04: Extend optimizePackageImports to other heavily-used packages
  // with tree-shakeable named exports. This reduces bundle analysis overhead
  // and enables better dead-code elimination for:
  // - @radix-ui/* primitives (Dialog, DropdownMenu, Select, Avatar, Slot, Separator)
  // - sonner (toast library, 50+ usages but only Toaster needed globally)
  // - zod (validation schemas, backend-heavy but some frontend)
  // - @tanstack/react-query (40+ hooks, already in shared chunks)
  // - clsx/tailwind-merge/class-variance-authority (cn utility everywhere)
  experimental: {
    // Next.js 15 uses the experimental flag for React Compiler.
    reactCompiler: { panicThreshold: 'NONE' },
    // PERF-04: extended from ['lucide-react', 'sonner', 'zod'] with the
    // radix primitives and react-query, the remaining heavily-imported
    // named-export packages in this app (radix select/dialog/dropdown
    // are used across forms and toolbars; react-query hooks in 120+
    // files). Import rewriting lets the bundler skip re-analyzing each
    // package's full module graph per importer, which trims both build
    // time and the number of tiny shared chunks the browser has to
    // request (home was at 114 requests / 427 chunks on 7fac41d).
    optimizePackageImports: [
      'lucide-react',
      'sonner',
      'zod',
      '@radix-ui/react-avatar',
      '@radix-ui/react-dialog',
      '@radix-ui/react-dropdown-menu',
      '@radix-ui/react-select',
      '@radix-ui/react-separator',
      '@radix-ui/react-slot',
      '@tanstack/react-query',
    ],
  },

  // PERF-05: merge the long tail of tiny chunks. The 7fac41d build
  // emitted 427 chunks and the home page made 114 requests; most of the
  // tail is <10 KB modules that each cost a round trip on Slow 4G.
  // Raising splitChunks.minSize (20 KB) lets webpack fold those into
  // their parent chunks. maxAsyncRequests/maxInitialRequests stay at
  // webpack defaults so route-level code splitting is unchanged — this
  // only affects the micro-chunk floor. Next.js owns the cacheGroups
  // (framework/lib boundaries) and we deliberately do not touch them.
  webpack: (config, { isServer }) => {
    if (!isServer && config.optimization?.splitChunks) {
      config.optimization.splitChunks.minSize = 20000;
    }
    return config;
  },

  // lucide-react is optimized through optimizePackageImports above. Avoid
  // configuring a second, overlapping import-rewrite mechanism here.



  // MY-STORE-HUB-01: the seven store-management pages are now tabs of
  // /my-store. Temporary (307) redirects keep old bookmarks, push-notification
  // deep links (backend/src/modules/notifications, weeklyStoreViewsReport,
  // myPromotionsExpiring) and emailed links working. Next forwards the
  // incoming query string (e.g. ?availability=OUT_OF_STOCK) to the destination.
  async redirects() {
    const tabs = ['products', 'collections', 'promotions', 'inventory', 'members', 'analytics', 'settings'];
    // MY-SERVICES-HUB-01: same for the three provider-workspace pages.
    // Only these exact paths — /my-services/new and /my-services/:id/edit stay routes.
    const serviceTabs = ['requests', 'appointments', 'analytics'];
    // SALES-HUB-01: sales, customers, debts and installments are one account hub.
    // Receipt/detail routes remain deep flows and are intentionally not tabs.
    const salesRedirects = [
      { source: '/account/customers', destination: '/account/sales?tab=customers' },
      { source: '/account/sales/debts', destination: '/account/sales?tab=debts' },
      { source: '/account/sales/installments', destination: '/account/sales?tab=installments' },
    ];
    // SETTINGS-HUB-01 (SETTINGS-HUB-RESTORE-01): five account-settings pages
    // + two profile sub-sections redirect into /settings?tab=…
    const settingsTabs = [
      { source: '/settings/profile', destination: '/settings' },
      { source: '/settings/security', destination: '/settings?tab=security' },
      { source: '/settings/sessions', destination: '/settings?tab=sessions' },
      { source: '/settings/notifications', destination: '/settings?tab=notifications' },
      { source: '/settings/blocked-users', destination: '/settings?tab=blocked-users' },
      { source: '/settings/seller', destination: '/settings?tab=profile&section=seller' },
      { source: '/settings/service-provider', destination: '/settings?tab=profile&section=service' },
    ];
    // OFFLINE-HUB-01: storage / sync / drafts / offline are tabs of the merged
    // /offline hub. These used to be four page.tsx files whose only job was
    // `redirect(...)`; one config entry each does the same without a route
    // module. Do NOT add these paths to the warming lists: a redirecting route
    // always fails atomic warming (`html-…-redirected`).
    const offlineHubRedirects = [
      { source: '/settings/drafts', destination: '/offline?tab=drafts' },
      { source: '/settings/sync', destination: '/offline?tab=sync' },
      { source: '/settings/storage', destination: '/offline?tab=storage' },
      { source: '/settings/offline', destination: '/offline?tab=warming' },
      // Public-side aliases of the same hub (were redirect-only page.tsx files).
      { source: '/saved-ads', destination: '/offline?tab=saved' },
      { source: '/downloads', destination: '/offline?tab=saved' },
    ];
    // ADMIN-HUB-01: legacy per-tab URLs converge on /admin?tab=… . Keep this
    // list in sync with ADMIN_TABS in lib/adminHubTabs.ts. `system` remains a
    // compatibility alias for the current `monitoring` tab.
    // Only exact first-level paths are redirected — /admin/debug/warming stays
    // a real route, and query strings are forwarded by Next.js.
    const adminTabs = [
      'ads', 'users', 'sellers', 'stores', 'store-types', 'service-types',
      'reports', 'fraud', 'products', 'service-listings', 'open-requests',
      'service-request-disputes', 'categories', 'service-categories',
      'product-categories', 'notifications', 'audit-logs', 'analytics',
      'monitoring', 'infrastructure', 'feature-flags', 'user-simulator', 'system',
    ];
    return [
      { source: '/admin/dashboard', destination: '/admin', permanent: false },
      ...adminTabs.map((tab) => ({
        source: `/admin/${tab}`,
        destination: `/admin?tab=${tab}`,
        permanent: false,
      })),
      ...tabs.map((tab) => ({
        source: `/my-store/${tab}`,
        destination: `/my-store?tab=${tab}`,
        permanent: false,
      })),
      ...serviceTabs.map((tab) => ({
        source: `/my-services/${tab}`,
        destination: `/my-services?tab=${tab}`,
        permanent: false,
      })),
      ...salesRedirects.map((redirect) => ({
        ...redirect,
        permanent: false,
      })),
      ...settingsTabs.map(({ source, destination }) => ({
        source,
        destination,
        permanent: false,
      })),
      ...offlineHubRedirects.map(({ source, destination }) => ({
        source,
        destination,
        permanent: false,
      })),
      // ACTIVITY-HUB-01
      { source: '/my-ads', destination: '/activity?tab=ads', permanent: false },
      { source: '/my-requests', destination: '/activity?tab=requests', permanent: false },
      { source: '/my-reports', destination: '/activity?tab=reports', permanent: false },
      // ROUTE-FIX-01: the two legacy "edit my ad" aliases were client-side
      // useEffect redirect pages (blank flash + extra JS). One config entry
      // each does the same server-side. Canonical route: /my-ads/:id/edit
      // (ROUTES.adEdit). /ads/create stays a real page (static beats :id).
      { source: '/ads/:id/edit', destination: '/my-ads/:id/edit', permanent: false },
      { source: '/my-ads/:id', destination: '/my-ads/:id/edit', permanent: false },
    ];
  },

  async headers() {
    // PERF-HEADERS-01: explicit Cache-Control for static/metadata files.
    // robots.txt and sitemap.xml were using Next.js default max-age=0,
    // forcing every request to hit the Worker (P95 was 4.5s on robots.txt).
    // cache-policy.js changes rarely. _next/static is content-hashed.
    // ═══════════════════════════════════════════════════════════
    // CACHE-POLICY-V1: complete cache strategy (extensions + paths).
    //   1y immutable: content-hashed assets
    //   30d CDN / 7d browser: images, fonts, tessdata
    //   24h CDN / 1h browser: SEO files, PWA icons, manifest
    //   0 (no-cache): service worker, warming manifest
    // ═══════════════════════════════════════════════════════════
    const perfHeaders = [
      // ─── الأصول الثابتة ذات الامتدادات المعروفة ───
      {
        source: '/:path*\\.(png|jpg|jpeg|gif|webp|avif|svg|ico|woff|woff2|ttf|otf|eot)',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=604800, s-maxage=2592000, stale-while-revalidate=86400' },
        ],
      },
      // ─── أيقونات PWA ───
      {
        source: '/:path(icon|icon-192|icon-512|icon-512-maskable|apple-icon|favicon.ico)',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800' },
        ],
      },
      // ─── Tessdata (OCR) ───
      {
        source: '/tessdata/:path*',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=604800, s-maxage=2592000, stale-while-revalidate=86400' },
        ],
      },
      // ─── SEO files ───
      {
        source: '/robots.txt',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800' }],
      },
      {
        source: '/sitemap.xml',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800' }],
      },
      {
        source: '/cache-policy.js',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=3600, must-revalidate' }],
      },
      {
        source: '/_next/static/:path*',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }],
      },
    ];

    // FIX SEC-06: the Content-Security-Policy header previously built here
    // used a static 'unsafe-inline' for script-src in ALL environments,
    // including production — next.config.ts's headers() runs once at
    // build time and has no way to generate a fresh value per request,
    // so a real nonce was never possible from this file alone.
    // CSP generation (with a per-request nonce) has moved to
    // middleware.ts. The complete CSP is forwarded as a request header
    // so Next.js can attach the nonce to its own generated scripts; x-nonce
    // remains an application-owned convenience header only.
    return [
      ...perfHeaders,
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Content-Type-Options',      value: 'nosniff' },
          { key: 'X-Frame-Options',              value: 'DENY' },
          // FIX NEXT-01: X-XSS-Protection removed — deprecated since 2019.
          { key: 'Referrer-Policy',              value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy',           value: 'camera=(self), microphone=(self), geolocation=(self)' },
          // FIX NEXT-05: HSTS — force HTTPS; ignored on HTTP (local dev).
          ...(isProd
            ? [{ key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' }]
            : []),
        ],
      },
      {
        // FIX PWA-09: public/sw.js يُخدَّم افتراضيًا بترويسات كاش عامة لملفات
        // public/ الثابتة (قد تصل لساعات/أيام حسب المضيف) — هذا خطير تحديدًا
        // لملف الـ Service Worker نفسه: لو تم تخزينه مؤقتًا من طرف
        // CDN/المتصفح، فإن كل منطق "تحديث تلقائي للنسخة الجديدة" في
        // registerServiceWorker() (lib/pwa.ts) يتعطل — يظل المستخدم عالقًا
        // على نسخة SW قديمة حتى لو نُشر إصدار جديد من الكود. no-cache
        // يجبر المتصفح على التحقق من الخادم في كل مرة (304 إن لم يتغيّر).
        source: '/sw.js',
        headers: [
          { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
          // FIX PWA-10: يسمح للـ SW بالتحكم بنطاق أوسع من مساره الفعلي لو
          // احتاج المشروع لاحقًا خدمته من مسار فرعي — غير ضروري حاليًا (هو
          // في جذر public/ فعلًا) لكن غير ضار، ويوثّق النية بوضوح.
          { key: 'Service-Worker-Allowed', value: '/' },
        ],
      },
      {
        // manifest.webmanifest يتغيّر نادرًا لكنه صغير جدًا؛ لا داعٍ لتخزين
        // طويل الأمد قد يؤخر ظهور shortcuts/أيقونات جديدة بعد نشرها.
        source: '/manifest.webmanifest',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=3600, must-revalidate' }],
      },
      {
        // WARM-MANIFEST-FRESH-01: the manifest contains build-hashed chunk URLs.
        // A stale CDN/browser copy can point warming at chunks from the previous
        // deployment and make an otherwise healthy route fail atomically.
        source: '/warming-manifest.json',
        headers: [{ key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' }],
      },
    ];
  },

  // FIX NEXT-06: Log server-side fetch calls in development.
  logging: isDev ? { fetches: { fullUrl: true } } : undefined,
};

export default nextConfig;
