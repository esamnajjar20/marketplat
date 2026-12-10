import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import FollowersPage from '@/app/(public)/profile/[id]/followers/page';

vi.mock('@/lib/server/serverApiFetch', () => ({
  fetchServerApi: vi.fn().mockRejectedValue(Object.assign(new Error('boom'), { statusCode: 500 })),
}));
vi.mock('next/navigation', () => ({
  notFound: vi.fn(() => { throw new Error('NOT_FOUND'); }),
  redirect: vi.fn(() => { throw new Error('REDIRECT'); }),
}));

describe('FollowersPage', () => {
  it('shows a retry link with a keyboard focus ring on a server fetch failure', async () => {
    const ui = await FollowersPage({
      params: Promise.resolve({ id: 'u-1' }),
      searchParams: Promise.resolve({}),
    });
    render(ui as React.ReactElement);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    const retry = screen.getByRole('link', { name: 'إعادة المحاولة' });
    // [w1] retry affordance keeps a visible focus ring.
    expect(retry.className).toContain('focus-visible:ring-2');
  });
});
