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

  it('LCP-FIX-02: the copy renders as two separate small text blocks with the privacy link intact', async () => {
    render(<AnalyticsConsentBanner />);
    const first = await screen.findByText(/نستخدم تحليلات أساسية/);
    const second = screen.getByText(/يمكنك السماح بها أو رفضها/);
    // Two distinct block elements — never one big paragraph.
    expect(first.tagName).toBe('P');
    expect(second.tagName).toBe('P');
    expect(first).not.toBe(second);
    expect(first.textContent).not.toContain('يمكنك السماح');
    expect(second.textContent).not.toContain('نستخدم تحليلات');
    expect(screen.getByRole('link', { name: 'سياسة الخصوصية' })).toBeInTheDocument();
  });
});
