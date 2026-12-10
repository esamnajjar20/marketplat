/**
 * __tests__/app/EditAdPage.test.tsx
 *
 * this page had no ownership check at all — a user could
 * open the edit URL for any ad by id and see the full edit form,
 * only discovering they lacked permission when the backend rejected
 * the save (ads.service.ts's updateAd already enforces this
 * correctly — this is a UX gap, not a security one). Covers the
 * redirect-away behavior for a non-owner, and that an owner/admin
 * still reaches the form normally.
 *
 * AUDIT-FIX (protected — file organization): /ads/[id]/edit and
 * /my-ads/[id] used to be two independent implementations of this
 * page. /my-ads/[id] is now the canonical one (see that file's
 * comment); this test targets it directly. The old route's own
 * behavior — that it redirects here — is covered separately in
 * 
 *
 * REORG-03: canonical page moved from /my-ads/[id]/page.tsx to
 * /my-ads/[id]/edit/page.tsx (naming-only, see that file's comment) —
 * import path updated to match.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import { Suspense } from 'react';
import EditAdPage from '@/app/(protected)/my-ads/[id]/edit/page';
import { useStoreMembers } from '@/hooks/queries/useStoreMembers';
import { useAd } from '@/hooks/queries/useAds';
import { useAuthStore } from '@/store/auth.store';
import { ROUTES } from '@/lib/constants';
import type { Ad } from '@/types/ad.types';

const mockReplace = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mockReplace }),
  notFound: vi.fn(() => { throw new Error('NEXT_NOT_FOUND'); }),
}));

vi.mock('@/hooks/queries/useAds', () => ({
  useAd: vi.fn(),
}));

// The real page also calls useMyStore()/useStoreMembers() (both
// react-query) to resolve store-team edit permissions — unmocked they
// throw for lack of a QueryClientProvider. Ownership-permission logic
// itself isn't this file's target (mirrors EditAdForm's own stub
// below), so default to "no store" so isCreator/isAdmin alone decide
// ownership in these tests.
vi.mock('@/hooks/queries/useStores', () => ({
  useMyStore: vi.fn(() => ({ data: undefined })),
}));

vi.mock('@/hooks/queries/useStoreMembers', () => ({
  useStoreMembers: vi.fn(() => ({ data: undefined })),
}));

vi.mock('@/store/auth.store', () => ({
  useAuthStore: vi.fn(),
  selectUser: (s: { user: unknown }) => s.user,
  selectIsAdmin: (s: { isAdmin: boolean }) => s.isAdmin,
  selectIsAuthenticated: (s: { user: unknown }) => Boolean(s.user),
  selectHasAccessToken: (s: any) => Boolean(s?.accessToken ?? s?.hasAccessToken),
  selectHydratedUser: (s: any) => (s?.isHydrated ? s.user : null),
  selectHydratedIsAuthenticated: (s: any) => (s?.isHydrated ? Boolean(s?.isAuthenticated ?? s?.user) : false),
  selectIsAuthResolving: (s: any) => Boolean(s?.isAuthResolving),
  selectIsHydrated: (s: any) => Boolean(s?.isHydrated),
  selectAccessToken: (s: any) => s?.accessToken,
}));

vi.mock('@/components/ads/EditAdForm', () => ({
  EditAdForm: ({ ad }: { ad: Ad }) => <div>EditAdForm: {ad.id}</div>,
}));

const otherUsersAd = { id: 'ad-1', title: 'إعلان', userId: 'owner-1' } as Ad;

function mockAuth(user: { id: string } | null, isAdmin = false) {
  vi.mocked(useAuthStore).mockImplementation(
    (selector: (s: any) => unknown) => selector({ user, isAdmin }),
  );
}

async function renderPage(id = 'ad-1') {
  let result!: ReturnType<typeof render>;
  await act(async () => {
    result = render(
      <Suspense fallback={<div>loading params…</div>}>
        <EditAdPage params={Promise.resolve({ id })} />
      </Suspense>,
    );
    // Let the params Promise (and the microtask React's use() schedules
    // off it) actually settle before we start polling. render() alone
    // only flushes React's own synchronous work; the Promise resolving
    // happens on a separate microtask that needs its own tick here or
    // the Suspense fallback never gets a chance to commit past itself
    // in jsdom.
    await Promise.resolve();
  });
  // React's use() throws the params Promise to trigger Suspense, then
  // needs an actual render pass (not just the Promise settling) to
  // commit past the fallback once it resolves. Rather than guessing
  // how many ticks that takes, poll until the fallback is gone.
  await waitFor(() => {
    expect(screen.queryByText('loading params…')).not.toBeInTheDocument();
  });
  return result;
}

describe('EditAdPage — ownership check', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useStoreMembers).mockReturnValue({ data: undefined } as never);
  });

  it('redirects a non-owner away to /my-ads instead of showing the form', async () => {
    vi.mocked(useAd).mockReturnValue({ data: otherUsersAd, isLoading: false, isError: false } as never);
    mockAuth({ id: 'someone-else' }, false);

    await renderPage();

    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith(ROUTES.myAds));
    expect(screen.queryByText(/EditAdForm/)).not.toBeInTheDocument();
  });

  it('renders the form for the ad owner', async () => {
    vi.mocked(useAd).mockReturnValue({ data: otherUsersAd, isLoading: false, isError: false } as never);
    mockAuth({ id: 'owner-1' }, false);

    await renderPage();

    await waitFor(() => expect(screen.getByText('EditAdForm: ad-1')).toBeInTheDocument());
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('renders the form for an admin even when they are not the owner', async () => {
    vi.mocked(useAd).mockReturnValue({ data: otherUsersAd, isLoading: false, isError: false } as never);
    mockAuth({ id: 'admin-1' }, true);

    await renderPage();

    await waitFor(() => expect(screen.getByText('EditAdForm: ad-1')).toBeInTheDocument());
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('waits for team access before redirecting the editor', async () => {
    const storeAd = { ...otherUsersAd, store: { id: 'store-1' } } as Ad;
    vi.mocked(useAd).mockReturnValue({ data: storeAd, isLoading: false, isError: false } as never);
    vi.mocked(useStoreMembers).mockReturnValue({ isLoading: true } as never);
    mockAuth({ id: 'editor-1' });

    const view = await renderPage();
    expect(screen.getByRole('status')).toHaveTextContent('جارٍ تحميل الإعلان');
    expect(mockReplace).not.toHaveBeenCalled();
    expect(screen.queryByText(/EditAdForm/)).not.toBeInTheDocument();

    vi.mocked(useStoreMembers).mockReturnValue({
      isLoading: false,
      data: { items: [{ userId: 'editor-1', role: 'EDITOR', status: 'ACTIVE' }] },
    } as never);
    const params = Promise.resolve({ id: 'ad-1' });
    await act(async () => { view.rerender(<Suspense><EditAdPage params={params} /></Suspense>); });
    expect(await screen.findByText('EditAdForm: ad-1')).toBeInTheDocument();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('keeps the edit form when an already loaded ad fails to refetch', async () => {
    vi.mocked(useAd).mockReturnValue({ data: otherUsersAd, isLoading: false, isError: true } as never);
    mockAuth({ id: 'owner-1' });
    await renderPage();
    expect(await screen.findByText('EditAdForm: ad-1')).toBeInTheDocument();
  });

  it('does not redirect while still loading', async () => {
    vi.mocked(useAd).mockReturnValue({ data: undefined, isLoading: true, isError: false } as never);
    mockAuth({ id: 'someone-else' }, false);

    await renderPage();

    expect(mockReplace).not.toHaveBeenCalled();
  });
});
