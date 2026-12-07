'use client';

/**
 * زر/شريط تثبيت التطبيق (Add to Home Screen).
 *
 * Android/Chrome/Edge: نعترض حدث `beforeinstallprompt` (المتصفح لا يعرضه
 * تلقائيًا إلا إذا استدعينا prompt() بأنفسنا) ونعرض شريطًا مخصصًا بدل
 * الاعتماد على شريط المتصفح الافتراضي، مع تأجيل الظهور حتى يتفاعل
 * المستخدم قليلًا مع الموقع (لا نزعجه من أول ثانية).
 *
 * iOS Safari لا يطلق `beforeinstallprompt` إطلاقًا (قيد من Apple) — نعرض
 * بدلاً منه إرشادات نصية لخطوات "مشاركة ← إضافة إلى الشاشة الرئيسية".
 */

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { isOverlayFreeRoute } from '@/lib/overlayRoutes';
import { X, Share, PlusSquare, Download } from 'lucide-react';
import { Button } from '@/components/shared/ui/Button';
import { APP_NAME } from '@/lib/constants';
import { safeStorageGet } from '@/lib/browserStorage';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const DISMISS_STORAGE_KEY = 'pwa-install-dismissed-at';
const DISMISS_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000; // أسبوع قبل إعادة الاقتراح

function isIos(): boolean {
  // FIX INSTALL-IOS-SSR: حماية defensive (يُستدعى من useEffect، لكن
  // نظيف لو استُدعي في سياق آخر مستقبلًا).
  if (typeof window === 'undefined') return false;
  return /iphone|ipad|ipod/i.test(window.navigator.userAgent);
}


export function InstallPrompt() {
  const pathname = usePathname();
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [showIosHint, setShowIosHint] = useState(false);
  const [dismissed, setDismissed] = useState(true);
  // LCP-FIX-01: the prompt is a large fixed-position text block. When it
  // painted ~1.8s into the load it became the LCP element on content
  // pages (/categories measured LCP 4.2s with it). The beforeinstallprompt
  // event must still be captured the moment it fires, but the BANNER only
  // renders once the load+idle window has passed or the user interacts —
  // after that, real page content owns the LCP. This also finally
  // implements the header's original "تأجيل الظهور حتى يتفاعل المستخدم
  // قليلًا" intent.
  const [pastLcpWindow, setPastLcpWindow] = useState(false);

  useEffect(() => {
    if (pastLcpWindow) return;
    let idleId: number | null = null;
    let timerId: ReturnType<typeof setTimeout> | null = null;
    const reveal = () => setPastLcpWindow(true);
    const onLoad = () => {
      const w = window as unknown as {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
        cancelIdleCallback?: (id: number) => void;
      };
      if (typeof w.requestIdleCallback === 'function') {
        idleId = w.requestIdleCallback(reveal, { timeout: 4000 });
      } else {
        timerId = setTimeout(reveal, 1500);
      }
    };
    if (document.readyState === 'complete') {
      onLoad();
    } else {
      window.addEventListener('load', onLoad, { once: true });
    }
    const interactionEvents = ['pointerdown', 'keydown', 'touchstart', 'scroll'] as const;
    interactionEvents.forEach((e) => window.addEventListener(e, reveal, { once: true, passive: true }));
    return () => {
      window.removeEventListener('load', onLoad);
      interactionEvents.forEach((e) => window.removeEventListener(e, reveal));
      const w = window as unknown as { cancelIdleCallback?: (id: number) => void };
      if (idleId !== null) w.cancelIdleCallback?.(idleId);
      if (timerId !== null) clearTimeout(timerId);
    };
  }, [pastLcpWindow]);

  useEffect(() => {
    let cancelled = false;
    let cleanup: (() => void) | undefined;

    (async () => {
      // مصدر الحقيقة: lib/runtime/capabilities.supportsInstallPrompt
      // (Native → false، standalone PWA → false، Browser فقط → true).
      const { supportsInstallPrompt } = await import('@/lib/runtime/capabilities');
      if (!(await supportsInstallPrompt())) return;
      if (cancelled) return;

      // SW-PWA-STORAGE-READ-GUARD-01: localStorage.getItem can throw
      // in Safari Private Browsing and on quota exhaustion. handleDismiss
      // below already wraps its setItem in try/catch; the read was
      // inconsistent. A throw here aborts the whole prompt bootstrap.
      let dismissedAt = 0;
      try {
        dismissedAt = Number(safeStorageGet(DISMISS_STORAGE_KEY) ?? 0);
      } catch {
        dismissedAt = 0;
      }
      const withinCooldown = Date.now() - dismissedAt < DISMISS_COOLDOWN_MS;
      if (withinCooldown) return;

      setDismissed(false);

      const handleBeforeInstall = (event: Event) => {
        event.preventDefault();
        setDeferredPrompt(event as BeforeInstallPromptEvent);
      };
      window.addEventListener('beforeinstallprompt', handleBeforeInstall);

      if (isIos()) {
        setShowIosHint(true);
      }

      cleanup = () => window.removeEventListener('beforeinstallprompt', handleBeforeInstall);
    })().catch((err) => {
      // UNHANDLED-CATCH-FIX
      console.warn('[install-prompt] bootstrap failed:', err);
    });

    return () => {
      cancelled = true;
      cleanup?.();
    };
  }, []);

  const handleDismiss = () => {
    // FIX INSTALL-DISMISS-QUOTA: localStorage قد يرمي في private mode أو
    // عند quota exceeded — الزر يجب أن يُغلق على أي حال.
    try {
      localStorage.setItem(DISMISS_STORAGE_KEY, String(Date.now()));
    } catch (err) {
      console.warn('[install-prompt] dismiss persist failed:', err);
    }
    setDismissed(true);
  };

  const handleInstall = async () => {
    if (!deferredPrompt) return;
    // FIX INSTALL-PROMPT-CATCH: prompt() قد يرمي (حالة متصفح غير متوقعة
    // أو رفض المستخدم) — بدون catch، الزر يبقى مع unhandled rejection.
    try {
      await deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice;
      if (outcome === 'accepted' || outcome === 'dismissed') {
        setDeferredPrompt(null);
      }
    } catch (err) {
      console.warn('[install-prompt] prompt failed:', err);
    }
    // أغلق على أي حال — التحديث فقط عند نجاح فعلي.
    handleDismiss();
  };

  if (dismissed || (!deferredPrompt && !showIosHint)) return null;
  if (isOverlayFreeRoute(pathname)) return null;
  // LCP-FIX-01: hold the banner until the load+idle window passes or the
  // user interacts (see the state comment above).
  if (!pastLcpWindow) return null;

  return (
    <div
      dir="rtl"
      data-install-prompt
      className="fixed inset-x-4 bottom-[calc(var(--bottom-nav-offset,0px)+1rem)] z-50 flex [html[data-nav-open]_&]:hidden [html[data-update-banner]_&]:hidden [body:has([data-analytics-consent])_&]:hidden md:bottom-4  items-center gap-3 rounded-xl border bg-card p-4 shadow-lg sm:inset-x-auto sm:end-4 sm:max-w-sm"
    >
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
        <Download className="h-5 w-5" />
      </span>

      <div className="flex-1 text-sm">
        <p className="font-medium">ثبّت تطبيق {APP_NAME}</p>
        {deferredPrompt ? (
          <p className="text-muted-foreground">وصول أسرع، ويعمل حتى بدون إنترنت.</p>
        ) : (
          <p className="text-muted-foreground">
            اضغط <Share className="inline h-3.5 w-3.5" /> ثم{' '}
            <PlusSquare className="inline h-3.5 w-3.5" /> «إضافة إلى الشاشة الرئيسية»
          </p>
        )}
      </div>

      {deferredPrompt && (
        <Button size="sm" onClick={handleInstall}>
          تثبيت
        </Button>
      )}

      <button type="button"
        onClick={handleDismiss}
        aria-label="إغلاق"
        className="-m-3.5 inline-flex h-11 w-11 shrink-0 items-center justify-center text-muted-foreground hover:text-foreground"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
