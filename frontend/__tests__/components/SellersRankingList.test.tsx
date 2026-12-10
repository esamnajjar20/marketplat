/**
 * __tests__/components/SellersRankingList.test.tsx
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import { setupUser } from '@/test-support/user-event';
import { SellersRankingList } from '@/components/sellers/SellersRankingList';

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return createElement(QueryClientProvider, { client: qc }, children);
}

// TODO(2026-10-16): un-skip after updating loading-state assertions to match unified loading system (1f2c898a)
describe('SellersRankingList', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
    // A passing queryFn saves rows into the offline list cache; a later
    // failing queryFn falls back to it and would clobber seeded rows.
    localStorage.clear();
  });

  it('closes ranking information on Escape and restores focus to its trigger', async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ data: [] }), { status: 200 }));
    const user = setupUser();
    render(<SellersRankingList />, { wrapper });
    const trigger = screen.getByRole('button', { name: 'كيف يُحسب الترتيب؟' });
    await user.click(trigger);
    expect(screen.getByRole('dialog', { name: 'كيف يُحسب الترتيب؟' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('shows loading spinner', () => {
    vi.mocked(fetch).mockReturnValue(new Promise(() => {}) as never);
    render(<SellersRankingList />, { wrapper });
    // Loading renders RankingSkeleton (aria-label), not a role=status spinner.
    expect(screen.getByLabelText('جارٍ التحميل')).toBeInTheDocument();
  });

  it('shows empty message', async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ data: [] }), { status: 200 }));
    render(<SellersRankingList />, { wrapper });
    await waitFor(() => {
      expect(screen.getByText(/لا يوجد بائعون/)).toBeInTheDocument();
    });
  });

  it('renders ranked sellers', async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({
      data: [
          {
            rank: 1,
            medal: 'gold',
            sellerProfileId: 'sp1',
            userId: 'u1',
            displayName: 'أحمد',
            avatarUrl: null,
            city: 'غزة',
            verified: true,
            averageRating: 4.8,
            totalRatings: 20,
            responseTimeMinutes: 30,
            score: 100,
          },
        ],
    }), { status: 200 }));
    render(<SellersRankingList limit={10} />, { wrapper });
    await waitFor(() => {
      expect(screen.getByText('أحمد')).toBeInTheDocument();
    });
  });
  it('keeps hydrated rows visible when a background refresh fails', async () => {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    qc.setQueryData(['sellers', 'ranking', 10], [
      {
        rank: 1,
        medal: 'gold',
        sellerProfileId: 'sp-hydrated',
        userId: 'u-hydrated',
        displayName: 'بائع محفوظ',
        avatarUrl: null,
        city: 'غزة',
        verified: true,
        averageRating: 4.9,
        totalRatings: 10,
        responseTimeMinutes: 15,
        score: 100,
      },
    ], { updatedAt: Date.now() - 60_000 });
    vi.mocked(fetch).mockRejectedValue(new Error('network unavailable'));
    const hydratedWrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: qc }, children);

    render(<SellersRankingList limit={10} />, { wrapper: hydratedWrapper });

    await waitFor(() => {
      expect(screen.getByText('بائع محفوظ')).toBeInTheDocument();
      expect(screen.getByText(/نعرض آخر نسخة متاحة/)).toBeInTheDocument();
    });
  });

});
