/**
 * __tests__/components/AnalyticsConsentBanner.test.tsx
 *
 * Covers the consent gate (nothing until mounted, nothing once a choice
 * is stored) and locks the LCP-FIX-02 invariant: the banner copy renders
 * as TWO small text blocks, not one. As a single paragraph it was the
 * largest text block on the home page (18.7k px^2 vs the h1's 18.5k),
 * so mounting at hydration time made the banner itself the LCP element
 * on / (~3.7s on throttled mobile). Split at the sentence boundary, no
 * single block can beat real content for LCP.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderWithProviders as render } from '@/test-support/render';
import { screen, cleanup } from '@testing-library/react';
import { AnalyticsConsentBanner } from '@/components/shared/AnalyticsConsentBanner';
import { getAnalyticsConsent } from '@/lib/analyticsConsent';

vi.mock('@/components/navigation/IntentPrefetchLink', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

vi.mock('@/lib/analyticsConsent', () => ({
  getAnalyticsConsent: vi.fn(() => null),
  setAnalyticsConsent: vi.fn(),
}));

describe('AnalyticsConsentBanner', () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    (getAnalyticsConsent as ReturnType<typeof vi.fn>).mockReturnValue(null);
  });

  it('renders once mounted when no consent choice is stored', async () => {
    render(<AnalyticsConsentBanner />);
    expect(await screen.findByRole('dialog', { name: 'إعدادات تحليلات الاستخدام' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'السماح بالتحليلات' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'لا شكرًا' })).toBeInTheDocument();
  });

  it('stays hidden when a consent choice is already stored', () => {
    (getAnalyticsConsent as ReturnType<typeof vi.fn>).mockReturnValue('denied');
    render(<AnalyticsConsentBanner />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('VISUAL-BATCH5-01: hides while any dialog or sheet is open (it sits at z-[80], above their z-50)', async () => {
    render(<AnalyticsConsentBanner />);
    const banner = await screen.findByRole('dialog', { name: 'إعدادات تحليلات الاستخدام' });
    expect(banner.className).toContain('[body:has([role=dialog][data-state=open])_&]:hidden');
  });

  it('LCP-FIX-02: the copy renders as separate small text blocks with the privacy link intact', async () => {
    render(<AnalyticsConsentBanner />);
    // DETAILS-DESIGN-04: mobile gets its own compact one-line copy
    // (sm:hidden) and the desktop copy keeps the two-block split — every
    // block stays far below the 18.7k px^2 that made the banner the LCP.
    const firstBlocks = await screen.findAllByText(/نستخدم تحليلات أساسية/);
    expect(firstBlocks).toHaveLength(2); // mobile compact + desktop block 1
    const mobile = firstBlocks.find((el) => el.className.includes('sm:hidden'))!;
    const desktopFirst = firstBlocks.find((el) => el.className.includes('sm:block'))!;
    const desktopSecond = screen.getByText(/يمكنك السماح بها أو رفضها/);
    expect(mobile.tagName).toBe('P');
    expect(desktopFirst.tagName).toBe('P');
    expect(desktopSecond.tagName).toBe('P');
    expect(desktopFirst).not.toBe(desktopSecond);
    expect(desktopFirst.textContent).not.toContain('يمكنك السماح');
    expect(desktopSecond.textContent).not.toContain('نستخدم تحليلات');
    // The mobile compact copy stays a single short line.
    expect(mobile.textContent!.length).toBeLessThan(100);
    expect(screen.getAllByRole('link', { name: 'سياسة الخصوصية' }).length).toBeGreaterThan(0);
  });
});
