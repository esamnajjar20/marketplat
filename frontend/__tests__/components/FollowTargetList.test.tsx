/**
 * __tests__/components/FollowTargetList.test.tsx
 *
 * PERF regression: MyFollowingList rows come from GET /follows/me, so every
 * row is followed by definition. TargetRow used to fire one
 * /follows/status/{type}/{id} request PER ROW (an N+1 on every /following
 * visit). It now seeds the status cache key with `true` and never fetches,
 * while useToggleFollow keeps writing that same key so the button state
 * still flips live after an unfollow.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderWithProviders as render } from '@/test-support/render';
import { screen, waitFor } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';
import { MyFollowingList } from '@/components/follows/FollowTargetList';
import { followsApi } from '@/api/follows.api';
import { useMyFollowing } from '@/hooks/queries/useFollows';

vi.mock('@/api/follows.api', () => ({
  followsApi: {
    myFollowing: vi.fn(),
    status: vi.fn(),
    toggle: vi.fn(),
  },
}));

// Keep the real useFollowStatus (that hook's disabled+seeded path is what
// this file tests); only the list query is stubbed.
vi.mock('@/hooks/queries/useFollows', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/queries/useFollows')>();
  return { ...actual, useMyFollowing: vi.fn() };
});

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/following',
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('@/components/navigation/IntentPrefetchLink', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a>,
}));

vi.mock('@/components/shared/ui/SafeImage', () => ({
  SafeImage: ({ alt }: { alt: string }) => <span data-testid="safe-image">{alt}</span>,
}));

const userTarget = {
  id: 'follow-1',
  followerId: 'me',
  targetType: 'USER' as const,
  targetId: 'user-9',
  createdAt: '2026-12-01T00:00:00Z',
  target: { id: 'user-9', name: 'أحمد', avatarUrl: null, city: 'غزة' },
};

function mockFollowing(items: unknown[] = [userTarget]) {
  (useMyFollowing as ReturnType<typeof vi.fn>).mockReturnValue({
    data: {
      items,
      meta: { totalPages: 1, total: items.length, hasNextPage: false },
    },
    isLoading: false,
    isFetching: false,
    isError: false,
    refetch: vi.fn(),
  });
}

describe('MyFollowingList (N+1 regression)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFollowing();
    (followsApi.toggle as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: { data: { action: 'unfollowed', targetType: 'USER', targetId: 'user-9' } },
    });
  });

  it('renders followed rows WITHOUT any per-row /follows/status request', async () => {
    render(<MyFollowingList />);

    expect(await screen.findByText('أحمد')).toBeInTheDocument();
    const button = screen.getByRole('button', { name: 'تتابعه' });
    expect(button).toHaveAttribute('aria-pressed', 'true');
    // Not disabled by a loading state: the row knows it is followed.
    expect(button).not.toBeDisabled();
    expect(followsApi.status).not.toHaveBeenCalled();
  });

  it('still flips the button live after an unfollow via the shared cache key', async () => {
    const user = setupUser();
    render(<MyFollowingList />);

    await user.click(await screen.findByRole('button', { name: 'تتابعه' }));
    await waitFor(() => {
      expect(followsApi.toggle).toHaveBeenCalledWith('USER', 'user-9');
    });
    // useToggleFollow writes queryKeys.follows.status on success — the same
    // key TargetRow seeded — so the row must reflect the unfollow.
    expect(await screen.findByRole('button', { name: 'متابعة' })).toBeInTheDocument();
    expect(followsApi.status).not.toHaveBeenCalled();
  });
});
