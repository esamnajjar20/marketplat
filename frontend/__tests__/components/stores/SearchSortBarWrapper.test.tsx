/**
 * __tests__/components/stores/SearchSortBarWrapper.test.tsx
 *
 * Covers components/stores/SearchSortBarWrapper.tsx — the URL-binding
 * layer around the shared SearchSortBar for /stores. Moved out of
 * StoresFilters (audit item #8, ); replaces that component's
 * former "renders all sort options and applies sortBy/sortOrder
 * together" test.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';
import { SearchSortBarWrapper } from '@/components/stores/SearchSortBarWrapper';
import { ROUTES } from '@/lib/constants';

// Navigation now goes through useUnifiedFilters(mode: 'replace') →
// writeClientUrl → window.history.replaceState, which reads the LIVE
// window.location.search when merging params.
const historyReplace = vi.spyOn(window.history, 'replaceState').mockImplementation(() => {});

function setSearch(query: string) {
  // Set the real address bar via pushState — replaceState is the spied no-op
  // (component mode: 'replace'), so it cannot move the location.
  window.history.pushState({}, '', `/stores${query ? `?${query}` : ''}`);
}

describe('SearchSortBarWrapper (stores)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    historyReplace.mockClear();
    setSearch('');
  });

  it('defaults to newest (createdAt_desc) when no sort params are set', () => {
    render(<SearchSortBarWrapper />);
    expect(screen.getByText('الأحدث')).toBeInTheDocument();
  });

  it('sets sortBy/sortOrder and drops page on ROUTES.stores when a sort option is picked', async () => {
    setSearch('page=3');
    const user = setupUser();
    render(<SearchSortBarWrapper />);

    await user.click(screen.getByRole('combobox'));
    await user.click(await screen.findByRole('option', { name: 'الاسم (أ-ي)' }));

    const url = String(historyReplace.mock.calls.at(-1)?.[2]);
    expect(url.startsWith(ROUTES.stores)).toBe(true);
    const params = new URLSearchParams(url.split('?')[1]);
    expect(params.get('sortBy')).toBe('name');
    expect(params.get('sortOrder')).toBe('asc');
    expect(params.has('page')).toBe(false);
  });

  it('preserves other existing params (e.g. search, city) when pushing', async () => {
    setSearch('search=أثاث&city=غزة');
    const user = setupUser();
    render(<SearchSortBarWrapper />);

    await user.click(screen.getByRole('combobox'));
    await user.click(await screen.findByRole('option', { name: 'الاسم (أ-ي)' }));

    const params = new URLSearchParams(String(historyReplace.mock.calls.at(-1)?.[2]).split('?')[1]);
    expect(params.get('search')).toBe('أثاث');
    expect(params.get('city')).toBe('غزة');
  });
});
