/**
 * __tests__/components/OnboardingChecklist.test.tsx
 *
 * Coverage gap: 0% prior coverage (). Covers the null-while-
 * loading guard, the "collapses to nothing once all steps are done"
 * behavior, per-step done/undone rendering (avatar, seller profile,
 * first ad), the seller-profile-required link for the "first ad"
 * step (with and without an existing seller profile), the isError
 * treated as "not a seller yet" mirroring CreateAdGate, and the
 * singular/plural "خطوة أخيرة" copy.
 *
 * The checklist has five steps (avatar, seller profile, first ad,
 * store, service provider) — "first ad" assertions match on a regex
 * substring since the on-screen label carries a "(سلعة فردية)"
 * qualifier alongside the base copy asserted here.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { OnboardingChecklist } from '@/components/profile/OnboardingChecklist';
import { useAuthStore } from '@/store/auth.store';
import { useMySellerProfile } from '@/hooks/queries/useSellers';
import { useMyAdStats } from '@/hooks/queries/useAds';
import { useMyStore } from '@/hooks/queries/useStores';
import { useMyServiceProvider } from '@/hooks/queries/useServiceProviders';

vi.mock('@/store/auth.store', () => ({
  useAuthStore: vi.fn(),
  selectUser: (s: { user: unknown }) => s.user,
  selectHasAccessToken: (s: any) => Boolean(s?.accessToken ?? s?.hasAccessToken),
  selectHydratedUser: (s: any) => (s?.isHydrated ? s.user : null),
  selectHydratedIsAuthenticated: (s: any) => (s?.isHydrated ? Boolean(s?.isAuthenticated ?? s?.user) : false),
  selectIsAuthResolving: (s: any) => Boolean(s?.isAuthResolving),
  selectIsHydrated: (s: any) => Boolean(s?.isHydrated),
  selectAccessToken: (s: any) => s?.accessToken,
  selectIsAuthenticated: (s: any) => Boolean(s?.isAuthenticated ?? s?.user),
  selectIsAdmin: (s: any) => Boolean(s?.isAdmin ?? (s?.user?.role === 'ADMIN' || s?.user?.role === 'MODERATOR')),
}));

vi.mock('@/hooks/queries/useSellers', () => ({
  useMySellerProfile: vi.fn(),
}));

vi.mock('@/hooks/queries/useAds', () => ({
  useMyAdStats: vi.fn(),
}));

// The component also reads useMyStore()/useMyServiceProvider() (both
// react-query) for two checklist steps this suite doesn't target —
// unmocked they throw for lack of a QueryClientProvider. Default to
// "loaded, nothing yet" so those two steps render as not-done without
// affecting the avatar/seller-profile/first-ad assertions below.
vi.mock('@/hooks/queries/useStores', () => ({
  useMyStore: vi.fn(() => ({ data: undefined, isSuccess: true })),
}));

vi.mock('@/hooks/queries/useServiceProviders', () => ({
  useMyServiceProvider: vi.fn(() => ({ data: undefined, isSuccess: true })),
}));

function mockUser(user: Record<string, unknown> | null) {
  (useAuthStore as unknown as ReturnType<typeof vi.fn>).mockImplementation(
    (selector: (s: { user: unknown }) => unknown) => selector({ user }),
  );
}

function mockSeller(overrides: Record<string, unknown> = {}) {
  (useMySellerProfile as ReturnType<typeof vi.fn>).mockReturnValue({
    data: undefined,
    isLoading: false,
    isError: true,
    ...overrides,
  });
}

// The component now reads aggregate stats, not the ads list.
function mockAds(overrides: Record<string, unknown> = {}) {
  (useMyAdStats as ReturnType<typeof vi.fn>).mockReturnValue({
    data: { totalAds: 0 },
    isLoading: false,
    ...overrides,
  });
}

describe('OnboardingChecklist', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUser({ avatarUrl: null });
    mockSeller();
    mockAds();
  });

  it('renders nothing while seller profile is loading', () => {
    mockSeller({ isLoading: true });
    const { container } = render(<OnboardingChecklist />);

    expect(container).toBeEmptyDOMElement();
  });

  it('renders nothing while ads are loading', () => {
    mockAds({ isLoading: true });
    const { container } = render(<OnboardingChecklist />);

    expect(container).toBeEmptyDOMElement();
  });

  it('renders nothing when all three steps are already complete', () => {
    mockUser({ avatarUrl: 'https://example.com/a.jpg' });
    mockSeller({ data: { id: 'seller-1' }, isError: false });
    mockAds({ data: { totalAds: 1 } });
    (useMyStore as ReturnType<typeof vi.fn>).mockReturnValueOnce({
      data: { id: 'store-1' },
      isSuccess: true,
    });
    (useMyServiceProvider as ReturnType<typeof vi.fn>).mockReturnValueOnce({
      data: { id: 'provider-1' },
      isSuccess: true,
    });
    const { container } = render(<OnboardingChecklist />);

    expect(container).toBeEmptyDOMElement();
  });

  it('shows all three incomplete steps for a brand-new user', () => {
    render(<OnboardingChecklist />);

    expect(screen.getAllByText('أضف صورة شخصية').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('أنشئ ملف البائع')).toBeInTheDocument();
    expect(screen.getByText(/^انشر إعلانك الأول/)).toBeInTheDocument();
    expect(screen.getByText(/0 من 5 خطوات/)).toBeInTheDocument();
  });

  it('marks the avatar step done (struck through) when the user has an avatar', () => {
    mockUser({ avatarUrl: 'https://example.com/a.jpg' });
    render(<OnboardingChecklist />);

    const label = screen.getByText('أضف صورة شخصية');
    expect(label.className).toMatch(/line-through/);
  });

  it('uses singular "خطوة متبقية" copy when exactly one step remains', () => {
    mockUser({ avatarUrl: 'https://example.com/a.jpg' });
    mockSeller({ data: { id: 'seller-1' }, isError: false });
    mockAds({ data: { totalAds: 1 } });
    (useMyStore as ReturnType<typeof vi.fn>).mockReturnValueOnce({
      data: { id: 'store-1' },
      isSuccess: true,
    });
    render(<OnboardingChecklist />);

    expect(screen.getByText(/4 من 5 خطوات/)).toBeInTheDocument();
    expect(screen.getByText(/خطوة أخيرة/)).toBeInTheDocument();
  });

  it('treats a seller-profile fetch error as "not yet a seller" (mirrors CreateAdGate)', () => {
    mockSeller({ data: undefined, isError: true });
    render(<OnboardingChecklist />);

    // Step remains undone/linked, not silently marked done by the error.
    expect(screen.getByText('أنشئ ملف البائع').closest('a')).toBeInTheDocument();
  });

  it('links the "first ad" step straight to ad creation when the user already has a seller profile', () => {
    mockSeller({ data: { id: 'seller-1' }, isError: false });
    render(<OnboardingChecklist />);

    const link = screen.getByText(/^انشر إعلانك الأول/).closest('a');
    expect(link).toHaveAttribute('href', expect.not.stringContaining('from='));
  });

  it('routes the "first ad" step through seller setup with a ?from= redirect when not yet a seller', () => {
    render(<OnboardingChecklist />);

    const link = screen.getByText(/^انشر إعلانك الأول/).closest('a');
    expect(link?.getAttribute('href')).toContain('from=');
  });

  it('marks the "first ad" step done when the user already has at least one ad', () => {
    mockAds({ data: { totalAds: 1 } });
    render(<OnboardingChecklist />);

    expect(screen.getByText(/^انشر إعلانك الأول/).className).toMatch(/line-through/);
  });
});
