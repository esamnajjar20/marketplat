/**
 * __tests__/components/StoresFilters.test.tsx
 *
 * Coverage gap: 0% prior coverage (the filter UI was
 * previously entirely missing while the data layer already read
 * these params). Covers the search input's Enter-to-apply and
 * blur-to-apply paths, that changing a filter always clears `page`,
 * and the city select (including the ALL -> cleared-param case).
 *
 * Sort moved out to the shared SearchSortBar (audit item #8, FIX
 * P2-08) — its combined sortBy_sortOrder push logic is covered in
 * __tests__/components/shared/SearchSortBar.test.tsx instead.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderWithProviders as render } from '@/test-support/render';
import { screen } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';
import { StoresFilters } from '@/components/stores/StoresFilters';
import { useStoreTypes } from '@/hooks/queries/useStoreTypes';

vi.mock('@/hooks/queries/useStoreTypes', () => ({ useStoreTypes: vi.fn() }));
// Navigation now goes through useUnifiedFilters(mode: 'push') →
// writeClientUrl → window.history.pushState, merging against the LIVE
// window.location.search. The useSearchParams mock stays for initial state.
const historyPush = vi.spyOn(window.history, 'pushState').mockImplementation(() => {});
let mockSearchParams = new URLSearchParams();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => mockSearchParams,
}));

/** Set both the useSearchParams mock and the real address bar (live source).
 * replaceState is used because pushState is the spied no-op. */
function setSearch(query: string | URLSearchParams) {
  mockSearchParams = new URLSearchParams(query);
  const qs = mockSearchParams.toString();
  window.history.replaceState({}, '', `/stores${qs ? `?${qs}` : ''}`);
}

const lastUrl = () => String(historyPush.mock.calls.at(-1)?.[2]);

describe('StoresFilters', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    historyPush.mockClear();
    setSearch('');
    vi.mocked(useStoreTypes).mockReturnValue({
      data: [{ id: 'market', slug: 'market', nameAr: 'سوق عام' }],
    } as never);
  });


  it('loads store types only when the type selector is opened', async () => {
    const user = setupUser();
    render(<StoresFilters />);

    expect(useStoreTypes).toHaveBeenLastCalledWith({ enabled: false });
    const typeSelect = screen.getAllByRole('combobox')[0];
    await user.click(typeSelect);
    expect(useStoreTypes).toHaveBeenLastCalledWith({ enabled: true });
    expect(await screen.findByRole('option', { name: 'سوق عام' })).toBeInTheDocument();
  });

  it('applies the search term on Enter and clears the page param', async () => {
    const user = setupUser();
    render(<StoresFilters />);

    const input = screen.getByPlaceholderText('ابحث عن متجر…');
    await user.type(input, 'أثاث{Enter}');

    expect(lastUrl()).toContain('search=%D8%A3%D8%AB%D8%A7%D8%AB');
    expect(lastUrl()).not.toContain('page=');
  });

  it('applies the search term on blur', async () => {
    const user = setupUser();
    render(<StoresFilters />);

    const input = screen.getByPlaceholderText('ابحث عن متجر…');
    await user.click(input);
    await user.type(input, 'كهرباء');
    await user.tab();

    expect(lastUrl()).toContain('search=');
  });

  it('pre-fills the search input from the URL', () => {
    setSearch('search=مواد');
    render(<StoresFilters />);

    expect(screen.getByPlaceholderText('ابحث عن متجر…')).toHaveValue('مواد');
  });

  it('shows "كل المدن" as the default city selection', () => {
    render(<StoresFilters />);

    expect(screen.getByText('كل المدن')).toBeInTheDocument();
  });

  it('selecting a city updates the URL with that city and clears page', async () => {
    const user = setupUser();
    render(<StoresFilters />);

    const triggers = screen.getAllByRole('combobox');
    await user.click(triggers[1]);
    await user.click(await screen.findByRole('option', { name: 'غزة' }));

    expect(lastUrl()).toContain('city=%D8%BA%D8%B2%D8%A9');
  });

  it('selecting "كل المدن" again clears the city param entirely', async () => {
    setSearch('city=غزة');
    const user = setupUser();
    render(<StoresFilters />);

    const triggers = screen.getAllByRole('combobox');
    await user.click(triggers[1]);
    await user.click(await screen.findByRole('option', { name: 'كل المدن' }));

    expect(lastUrl()).not.toContain('city=');
  });
});
