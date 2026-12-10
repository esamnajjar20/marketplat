import { expect, it, vi } from 'vitest';
import PublicProfilePage from '@/app/(public)/profile/[id]/page';
import { fetchServerApi } from '@/lib/server/serverApiFetch';

vi.mock('@/lib/server/serverApiFetch', () => ({ fetchServerApi: vi.fn() }));
vi.mock('@/components/profile/PublicProfileHeader', () => ({ PublicProfileHeader: () => null }));
vi.mock('@/components/profile/ProfileTabsSection', () => ({ ProfileTabsSection: () => null }));
vi.mock('@/components/profile/PublicProfileBlocked', () => ({ PublicProfileBlocked: () => null }));

it('prefetches the default ads tab when a profile has no requested store tab', async () => {
  vi.mocked(fetchServerApi)
    .mockResolvedValueOnce({ data: { id: 'user-1', sellerProfile: null } } as never)
    .mockResolvedValueOnce({ data: [] } as never);
  await PublicProfilePage({
    params: Promise.resolve({ id: 'user-1' }),
    searchParams: Promise.resolve({ tab: 'store' }),
  });
  expect(fetchServerApi).toHaveBeenNthCalledWith(2, expect.stringMatching(/^\/users\/user-1\/ads\?/), expect.anything());
});
