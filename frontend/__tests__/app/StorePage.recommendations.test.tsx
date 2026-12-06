/**
 * __tests__/app/StorePage.recommendations.test.tsx
 *
 * Public store page keeps the requested store focused: header and storefront only.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders as render } from '@/test-support/render';
import StorePage from '@/app/(public)/stores/[id]/page';
import { fetchServerApi, ServerApiHttpError } from '@/lib/server/serverApiFetch';

const nav = vi.hoisted(() => ({ notFound: vi.fn() }));
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  notFound: nav.notFound,
}));
vi.mock('@/lib/server/serverApiFetch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/serverApiFetch')>()),
  fetchServerApi: vi.fn(),
}));

vi.mock('@/components/stores/StoreHeader', () => ({
  StoreHeader: ({ store }: { store: { id: string } }) => (
    <div data-testid="store-header">{store.id}</div>
  ),
}));

vi.mock('@/components/stores/StoreStorefront', () => ({
  StoreStorefront: ({ storeId }: { storeId: string }) => (
    <div data-testid="store-storefront">{storeId}</div>
  ),
}));

const store = {
  id: 'store-1',
  name: 'متجر تجريبي',
  sellerProfile: { userId: 'user-1' },
};

describe('StorePage — focused store layout', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders the store header and storefront without unsolicited recommendations', async () => {
    (fetchServerApi as ReturnType<typeof vi.fn>).mockResolvedValue({ data: store });

    const jsx = await StorePage({ params: Promise.resolve({ id: 'store-1' }) });
    render(jsx);

    expect(screen.getByTestId('store-header')).toHaveTextContent('store-1');
    expect(screen.getByTestId('store-storefront')).toHaveTextContent('store-1');
    expect(screen.queryByTestId('store-recommendations')).not.toBeInTheDocument();
  });

  it('falls back to the client store view on a transient failure, without server content', async () => {
    (fetchServerApi as ReturnType<typeof vi.fn>).mockRejectedValue(new ServerApiHttpError(503));

    const jsx = await StorePage({ params: Promise.resolve({ id: 'store-1' }) });
    render(jsx);

    expect(screen.queryByTestId('store-recommendations')).not.toBeInTheDocument();
    expect(screen.queryByTestId('store-header')).not.toBeInTheDocument();
  });

  it('calls notFound() on a confirmed 404', async () => {
    (fetchServerApi as ReturnType<typeof vi.fn>).mockRejectedValue(new ServerApiHttpError(404));
    nav.notFound.mockImplementation(() => {
      throw new Error('NEXT_NOT_FOUND');
    });

    await expect(StorePage({ params: Promise.resolve({ id: 'missing' }) })).rejects.toThrow('NEXT_NOT_FOUND');
  });
});
