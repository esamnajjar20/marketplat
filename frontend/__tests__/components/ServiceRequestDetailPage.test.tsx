/**
 * __tests__/components/ServiceRequestDetailPage.test.tsx
 *
 * Pins the page heading hierarchy: the listing title is the page's single
 * h1 (the page previously had h2 sections but no h1 at all).
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import { Suspense } from 'react';
import ServiceRequestDetailPage from '@/app/(protected)/service-requests/[id]/page';
import { useServiceRequest } from '@/hooks/queries/useServiceRequests';

vi.mock('@/hooks/queries/useServiceRequests', () => ({ useServiceRequest: vi.fn() }));
vi.mock('@/store/auth.store', () => ({
  selectUser: (s: { user: unknown }) => s.user,
  useAuthStore: (selector: (s: unknown) => unknown) => selector({ user: { id: 'customer-1' } }),
}));
vi.mock('next/navigation', () => ({
  notFound: () => { throw new Error('NOT_FOUND'); },
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock('next/dynamic', () => ({
  __esModule: true,
  default: () => () => null,
}));
vi.mock('@/components/navigation/IntentPrefetchLink', () => ({
  default: ({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) => (
    <a href={href} className={className}>{children}</a>
  ),
}));

const request = {
  id: 'req-1',
  status: 'PENDING',
  details: 'أحتاج صيانة مكيف',
  attachedImages: [],
  createdAt: '2026-12-01T10:00:00.000Z',
  customer: { name: 'علي' },
  listing: {
    id: 'lst-1',
    title: 'صيانة مكيفات منزلية',
    images: [],
    provider: { businessName: 'ورشة أبو أحمد', sellerProfile: { userId: 'provider-1' } },
  },
};

describe('ServiceRequestDetailPage', () => {
  it('renders the listing title as the page h1', async () => {
    vi.mocked(useServiceRequest).mockReturnValue({
      data: request,
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    } as never);
    // Same use(params) + Suspense dance as EditAdPage's renderPage helper.
    await act(async () => {
      render(
        <Suspense fallback={<div>loading params…</div>}>
          <ServiceRequestDetailPage params={Promise.resolve({ id: 'req-1' })} />
        </Suspense>,
      );
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(screen.queryByText('loading params…')).not.toBeInTheDocument();
    });
    const h1 = await screen.findByRole('heading', { level: 1 });
    expect(h1).toHaveTextContent('صيانة مكيفات منزلية');
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });
});
