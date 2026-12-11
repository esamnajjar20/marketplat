'use client';

/**
 * زر العودة للأعلى — يظهر بعد التمرير، فوق شريط التنقّل السفلي.
 */

import { useEffect, useState } from 'react';
import { ChevronUp } from 'lucide-react';
import { cn } from '@/lib/utils';

export function ScrollToTop({ className }: { className?: string }) {
  const [visible, setVisible] = useState(false);
  // VISUAL-BATCH3-E3: hide the pill while the page footer is on screen — it
  // used to float over the footer brand block.
  const [footerVisible, setFooterVisible] = useState(false);

  useEffect(() => {
    let ticking = false;
    function onScroll() {
      if (ticking) return;
      ticking = true;
      window.requestAnimationFrame(() => {
        setVisible(window.scrollY > 420);
        ticking = false;
      });
    }
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    const footer = document.querySelector('footer');
    if (!footer || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => setFooterVisible(entries.some((entry) => entry.isIntersecting)),
      { rootMargin: '0px 0px -8px 0px' },
    );
    observer.observe(footer);
    return () => observer.disconnect();
  }, []);

  if (!visible || footerVisible) return null;

  return (
    <button
      type="button"
      onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
      aria-label="العودة إلى أعلى الصفحة"
      className={cn(
        'fixed start-4 z-40 flex h-11 w-11 min-h-[44px] min-w-[44px] items-center justify-center rounded-full',
        'border border-border/80 bg-card/95 text-foreground shadow-md backdrop-blur-sm',
        'transition-[border-color,color,box-shadow,transform] duration-200 hover:border-primary/40 hover:text-primary hover:shadow-lg',
        'active:scale-95',
        'bottom-[calc(8.25rem+env(safe-area-inset-bottom,0px))] md:bottom-6',
        className,
      )}
    >
      <ChevronUp className="h-5 w-5" aria-hidden />
    </button>
  );
}
