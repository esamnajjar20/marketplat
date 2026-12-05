/**
 * __tests__/components/search/SearchFilters.test.tsx
 *
 * Covers components/search/SearchFilters.tsx:
 *   - advanced category filters load taxonomies only after the user opens them,
 *     and type-specific searches load only the relevant taxonomy.
 *   - city/category selects replace the URL params and drop page.
 *   - reset preserves q but drops every other filter.
 *
 * Sort moved out to the shared SearchSortBar (audit item #8, FIX
 * P2-08) — its own coverage (single-param mode, the sort/page
 * interaction, and the wrapper's distance-option logic) lives in
 * __tests__/components/shared/SearchSortBar.test.tsx and
 * __tests__/components/search/SearchSortBarWrapper.test.tsx instead.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';
import { SearchFilters } from '@/components/search/SearchFilters';
import { useCategories } from '@/hooks/queries/useCategories';
import { useProductCategories } from '@/hooks/queries/useProductCategories';
import { useServiceCategories } from '@/hooks/queries/useServiceCategories';
import { ROUTES } from '@/lib/constants';

// Navigation now goes through useUnifiedFilters(mode: 'replace') →
// writeClientUrl → window.history.replaceState, merging against the LIVE
// window.location.search. The useSearchParams mock stays for initial state.
const historyReplace = vi.spyOn(window.history, 'replaceState').mockImplementation(() => {});
let mockSearchParams = new URLSearchParams();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn(), back: vi.fn() }),
  useSearchParams: () => mockSearchParams,
}));

/** Set both the useSearchParams mock and the real address bar (live source).
 * pushState is used because replaceState is the spied no-op. */
function setSearch(query: string | Record<string, string> | URLSearchParams) {
  mockSearchParams = new URLSearchParams(query);
  const qs = mockSearchParams.toString();
  window.history.pushState({}, '', `/search${qs ? `?${qs}` : ''}`);
}

vi.mock('@/hooks/queries/useCategories', () => ({ useCategories: vi.fn() }));
vi.mock('@/hooks/queries/useProductCategories', () => ({ useProductCategories: vi.fn() }));
vi.mock('@/hooks/queries/useServiceCategories', () => ({ useServiceCategories: vi.fn() }));

// SearchNearbyToggle has its own dedicated test file — stub it here so
// SearchFilters' own city/category/sort/reset logic is what's under test.
vi.mock('@/components/search/SearchNearbyToggle', () => ({
  SearchNearbyToggle: () => <div data-testid="nearby-toggle" />,
}));

function paramsFromReplace() {
  const url = String(historyReplace.mock.calls.at(-1)?.[2]);
  return new URLSearchParams(url.split('?')[1] ?? '');
}

describe('SearchFilters', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    historyReplace.mockClear();
    setSearch('');
    vi.mocked(useCategories).mockReturnValue({
      data: [{ id: 'ad-cat-1', nameAr: 'إلكترونيات', children: [] }],
    } as never);
    vi.mocked(useProductCategories).mockReturnValue({
      data: [{ id: 'prod-cat-1', nameAr: 'أثاث' }],
    } as never);
    vi.mocked(useServiceCategories).mockReturnValue({
      data: [{ id: 'svc-cat-1', nameAr: 'صيانة' }],
    } as never);
  });

  describe('category filter visibility', () => {
    it('shows advanced filters for type=all without loading taxonomies until expanded', async () => {
      const user = setupUser();
      render(<SearchFilters />);

      expect(screen.getByText('خيارات أكثر')).toBeInTheDocument();
      expect(useCategories).toHaveBeenLastCalledWith({ enabled: false });
      expect(useProductCategories).toHaveBeenLastCalledWith({ enabled: false });
      expect(useServiceCategories).toHaveBeenLastCalledWith({ enabled: false });

      await user.click(screen.getByRole('button', { name: /خيارات أكثر/ }));
      expect(useCategories).toHaveBeenLastCalledWith({ enabled: true });
      expect(useProductCategories).toHaveBeenLastCalledWith({ enabled: true });
      expect(useServiceCategories).toHaveBeenLastCalledWith({ enabled: true });
    });

    it('is hidden for store searches and keeps all category queries disabled', () => {
      setSearch({ type: 'stores' });
      render(<SearchFilters />);
      expect(screen.queryByText('خيارات أكثر')).not.toBeInTheDocument();
      expect(useCategories).toHaveBeenLastCalledWith({ enabled: false });
      expect(useProductCategories).toHaveBeenLastCalledWith({ enabled: false });
      expect(useServiceCategories).toHaveBeenLastCalledWith({ enabled: false });
    });

    it('is shown for type=ads and lists ad categories', async () => {
      setSearch({ type: 'ads' });
      const user = setupUser();
      render(<SearchFilters />);

      expect(useCategories).toHaveBeenLastCalledWith({ enabled: false });
      expect(useProductCategories).toHaveBeenLastCalledWith({ enabled: false });
      expect(useServiceCategories).toHaveBeenLastCalledWith({ enabled: false });
      await user.click(screen.getByRole('button', { name: /خيارات أكثر/ }));
      expect(useCategories).toHaveBeenLastCalledWith({ enabled: true });
      expect(useProductCategories).toHaveBeenLastCalledWith({ enabled: false });
      expect(useServiceCategories).toHaveBeenLastCalledWith({ enabled: false });
      expect(screen.getByText('الفئة')).toBeInTheDocument();
      const combos = screen.getAllByRole('combobox');
      await user.click(combos[1]); // city is first; category select appears second once expanded
      expect(await screen.findByRole('option', { name: 'إلكترونيات' })).toBeInTheDocument();
    });

    it('is shown for type=products and lists product categories', async () => {
      setSearch({ type: 'products' });
      const user = setupUser();
      render(<SearchFilters />);

      expect(useCategories).toHaveBeenLastCalledWith({ enabled: false });
      expect(useProductCategories).toHaveBeenLastCalledWith({ enabled: false });
      expect(useServiceCategories).toHaveBeenLastCalledWith({ enabled: false });
      await user.click(screen.getByRole('button', { name: /خيارات أكثر/ }));
      expect(useCategories).toHaveBeenLastCalledWith({ enabled: false });
      expect(useProductCategories).toHaveBeenLastCalledWith({ enabled: true });
      expect(useServiceCategories).toHaveBeenLastCalledWith({ enabled: false });
      const combos = screen.getAllByRole('combobox');
      await user.click(combos[1]);
      expect(await screen.findByRole('option', { name: 'أثاث' })).toBeInTheDocument();
    });

    it('is shown for type=services and lists service categories', async () => {
      setSearch({ type: 'services' });
      const user = setupUser();
      render(<SearchFilters />);

      expect(useCategories).toHaveBeenLastCalledWith({ enabled: false });
      expect(useProductCategories).toHaveBeenLastCalledWith({ enabled: false });
      expect(useServiceCategories).toHaveBeenLastCalledWith({ enabled: false });
      await user.click(screen.getByRole('button', { name: /خيارات أكثر/ }));
      expect(useCategories).toHaveBeenLastCalledWith({ enabled: false });
      expect(useProductCategories).toHaveBeenLastCalledWith({ enabled: false });
      expect(useServiceCategories).toHaveBeenLastCalledWith({ enabled: true });
      const combos = screen.getAllByRole('combobox');
      await user.click(combos[1]);
      expect(await screen.findByRole('option', { name: 'صيانة' })).toBeInTheDocument();
    });
  });

  it('sets categoryId and drops page when a category is picked', async () => {
    setSearch({ type: 'products', page: '2' });
    const user = setupUser();
    render(<SearchFilters />);

    await user.click(screen.getByRole('button', { name: /خيارات أكثر/ }));
    const combos = screen.getAllByRole('combobox');
    await user.click(combos[1]);
    await user.click(await screen.findByRole('option', { name: 'أثاث' }));

    const params = paramsFromReplace();
    expect(params.get('categoryId')).toBe('prod-cat-1');
    expect(params.has('page')).toBe(false);
  });

  it('deletes categoryId when "كل الفئات" is chosen', async () => {
    setSearch({ type: 'products', categoryId: 'prod-cat-1' });
    const user = setupUser();
    render(<SearchFilters />);

    // hasCategory is true -> the "خيارات أكثر" section starts expanded,
    // no click needed to reveal the category select.
    const combos = screen.getAllByRole('combobox');
    await user.click(combos[1]);
    await user.click(await screen.findByRole('option', { name: 'كل الفئات' }));

    const params = paramsFromReplace();
    expect(params.has('categoryId')).toBe(false);
  });

  it('sets the city param and drops page when a city is picked', async () => {
    setSearch({ page: '4' });
    const user = setupUser();
    render(<SearchFilters />);

    // type=all -> only the city combo is rendered (no category select,
    // sort lives in SearchSortBar now).
    const combos = screen.getAllByRole('combobox');
    await user.click(combos[0]);
    await user.click(await screen.findByRole('option', { name: 'غزة' }));

    const params = paramsFromReplace();
    expect(params.get('city')).toBe('غزة');
    expect(params.has('page')).toBe(false);
    expect(String(historyReplace.mock.calls.at(-1)?.[2])).not.toMatch(/\?$/);
  });

  it('removes the query delimiter when clearing the last active filter', async () => {
    setSearch({ city: 'غزة' });
    const user = setupUser();
    render(<SearchFilters />);

    await user.click(screen.getAllByRole('combobox')[0]);
    await user.click(await screen.findByRole('option', { name: 'كل المدن' }));

    expect(historyReplace).toHaveBeenCalledWith(null, '', ROUTES.search);
  });

  it('reset keeps q but drops every other filter', async () => {
    setSearch({
      q: 'هاتف', type: 'products', categoryId: 'prod-cat-1', city: 'غزة', sort: 'newest', page: '2',
    });
    const user = setupUser();
    render(<SearchFilters />);

    await user.click(screen.getByRole('button', { name: 'إعادة تعيين الفلاتر' }));

    // Reset preserves q AND type (filters.clear(['q', 'type'])).
    expect(historyReplace).toHaveBeenCalledWith(null, '', `${ROUTES.search}?q=${encodeURIComponent('هاتف')}&type=products`);
  });

  it('reset navigates to the bare search route when there is no q', async () => {
    setSearch({ city: 'غزة', sort: 'newest' });
    const user = setupUser();
    render(<SearchFilters />);

    await user.click(screen.getByRole('button', { name: 'إعادة تعيين الفلاتر' }));

    expect(historyReplace).toHaveBeenCalledWith(null, '', ROUTES.search);
  });

  it('renders the city filter', () => {
    // The nearby toggle moved out of this panel into SearchResults.
    render(<SearchFilters />);
    expect(screen.getByText('المدينة')).toBeInTheDocument();
  });
});
