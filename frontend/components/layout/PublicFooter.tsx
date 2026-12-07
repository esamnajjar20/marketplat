/**
 * PublicFooter — only links that resolve to real pages.
 * Disabled placeholders (404) were removed; add links back when pages ship.
 */
import IntentPrefetchLink from '@/components/navigation/IntentPrefetchLink';
import { Logo } from './Logo';
import { ROUTES, APP_NAME } from '@/lib/constants';

const FOOTER_LINKS = {
  اكتشف: [
    { label: 'البحث', href: ROUTES.search },
    { label: 'المتاجر', href: ROUTES.stores },
    { label: 'الخدمات', href: ROUTES.services },
    { label: 'المنتجات', href: ROUTES.products },
  ],
  الشركة: [
    { label: 'من نحن', href: ROUTES.about },
    { label: 'تواصل معنا ودعم', href: ROUTES.contact },
  ],
  الحساب: [
    { label: 'تسجيل الدخول', href: ROUTES.login },
    { label: 'إنشاء حساب', href: ROUTES.register },
  ],
  قانوني: [
    { label: 'سياسة الخصوصية', href: ROUTES.privacy },
    { label: 'شروط الاستخدام', href: ROUTES.terms },
  ],
} as const;

export function PublicFooter() {
  return (
    <footer className="site-web-footer native-hide-on-app border-t border-border/80 bg-surface-1">
      <div className="container mx-auto max-w-7xl px-4 py-12">
        <div className="grid grid-cols-2 gap-8 md:grid-cols-5">
          <div className="col-span-2 space-y-4 md:col-span-1">
            <IntentPrefetchLink href={ROUTES.home} prefetch={false} className="inline-flex min-h-11 items-center">
              <Logo />
            </IntentPrefetchLink>
            <p className="max-w-xs text-sm leading-relaxed text-muted-foreground">
              المكان الموثوق للبيع والشراء والخدمات — من جيرانك، إلى جيرانك.
            </p>
          </div>
          {Object.entries(FOOTER_LINKS).map(([section, links]) => (
            <div key={section}>
              <h3 className="mb-4 text-sm font-semibold text-foreground">{section}</h3>
              <ul className="space-y-0.5">
                {links.map((link) => (
                  <li key={link.href}>
                    <IntentPrefetchLink
                      href={link.href}
                      // FIX RSC-PREFETCH-STORM-01: keep the multi-section footer list out of
                      // viewport prefetch; IntentPrefetchLink warms only on intent.
                      prefetch={false}
                      className="inline-flex min-h-11 items-center text-sm text-muted-foreground transition-colors hover:text-primary"
                    >
                      {link.label}
                    </IntentPrefetchLink>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <div className="mt-12 flex flex-col items-center justify-between gap-3 border-t border-border/70 pt-8 text-center text-sm text-muted-foreground sm:flex-row sm:text-start">
          <p>
            © {new Date().getFullYear()} {APP_NAME}. جميع الحقوق محفوظة.
          </p>
          <div className="flex flex-wrap justify-center gap-x-3 text-xs">
            {/* FIX RSC-PREFETCH-STORM-02: privacy/terms have large RSC payloads;
                defer them until hover/focus instead of prefetching on page load. */}
            <IntentPrefetchLink href={ROUTES.privacy} prefetch={false} className="inline-flex min-h-11 items-center hover:text-primary">
              الخصوصية
            </IntentPrefetchLink>
            <span aria-hidden className="text-border">
              ·
            </span>
            <IntentPrefetchLink href={ROUTES.terms} prefetch={false} className="inline-flex min-h-11 items-center hover:text-primary">
              الشروط
            </IntentPrefetchLink>
            <span aria-hidden className="text-border">
              ·
            </span>
            <IntentPrefetchLink href={ROUTES.contact} prefetch={false} className="inline-flex min-h-11 items-center hover:text-primary">
              تواصل
            </IntentPrefetchLink>
          </div>
        </div>
      </div>
    </footer>
  );
}
