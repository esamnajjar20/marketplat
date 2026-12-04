/**
 * __tests__/components/SearchFilters.test.tsx
 *
 * Real logic under test:
 *  - filter changes and the reset button stay on the
 *    current pathname (not hardcoded to /search), so this component
 *    works correctly both on /search and on a category page
 *  - selecting a category from the dropdown navigates to that
 *    category's own /categories/:slug page (not a ?categoryId= param)
 *    when the category is found in the tree, including subcategories
 *  - selecting "كل الفئات" clears the category (goes to /search from a
 *    category page, or the bare pathname otherwise)
 *  - city/condition updates set the param, clear ?page
 *  - price inputs debounce (500ms) before pushing, so
 *    rapid typing in both fields doesn't fire once per keystroke/blur
 *
 * Sort moved out to the shared SearchSortBar (audit item #8, FIX
 * P2-08) — its combined sortBy_sortOrder push logic is covered in
 * __tests__/components/shared/SearchSortBar.test.tsx instead, and its
 * usePathname()-based wiring in
 * __tests__/components/ads/SearchSortBarWrapper.test.tsx.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderWithProviders as render } from '@/test-support/render';
import { screen, fireEvent } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';
import { SearchFilters } from '@/components/ads/SearchFilters';
import { useCategories, useCategoryBySlug } from '@/hooks/queries/useCategories';

vi.mock('@/hooks/queries/useCategories', () => ({
  useCategories: vi.fn(),
  useCategoryBySlug: vi.fn(),
}));

let mockSearchParams = new URLSearchParams();
const { mockPush, mockReplace } = vi.hoisted(() => ({ mockPush: vi.fn(), mockReplace: vi.fn() }));
let mockPathname = '/search';
vi.mock('next/navigation', () => ({
  useSearchParams: () => mockSearchParams,
  useRouter: () => ({ push: mockPush, replace: mockReplace, prefetch: vi.fn(), back: vi.fn() }),
  usePathname: () => mockPathname,
}));

const mockUseCategories = vi.mocked(useCategories);
const mockUseCategoryBySlug = vi.mocked(useCategoryBySlug);

// The three <Select>s (category, city, condition) sit under plain
// <label>s with no htmlFor, so getByLabelText can't reach them —
// select by their document order instead. Sort no longer lives
// here (moved to SearchSortBar, ).
const COMBOBOX_ORDER = { category: 0, city: 1, condition: 2 } as const;
function getCombobox(which: keyof typeof COMBOBOX_ORDER) {
  return screen.getAllByRole('combobox')[COMBOBOX_ORDER[which]];
}

const categories = [
  {
    id: 'cat-1', nameAr: 'إلكترونيات', slug: 'electronics',
    children: [{ id: 'cat-1a', nameAr: 'هواتف', slug: 'phones' }],
  },
  { id: 'cat-2', nameAr: 'مركبات', slug: 'vehicles', children: [] },
];

describe('SearchFilters', () => {
  let pushSpy: ReturnType<typeof vi.spyOn>;
  const lastPushedUrl = () => pushSpy.mock.calls.at(-1)![2] as string;

  beforeEach(() => {
    vi.clearAllMocks();
    mockSearchParams = new URLSearchParams();
    mockPathname = '/search';
    mockUseCategories.mockReturnValue({ data: categories } as never);
    mockUseCategoryBySlug.mockReturnValue({ data: undefined } as never);
    // Filter-param changes go through useUnifiedFilters (mode 'push') →
    // window.history.pushState; only category-slug picks still use the
    // Next router. Seed the live URL, then spy call-through.
    window.history.replaceState(null, '', '/search');
    pushSpy = vi.spyOn(window.history, 'pushState');
  });

  it('navigates to the matched category\'s own page when a root category is selected', async () => {
    const user = setupUser();
    render(<SearchFilters />);

    await user.click(getCombobox('category'));
    await user.click(await screen.findByRole('option', { name: 'إلكترونيات' }));

    expect(mockPush).toHaveBeenCalledWith('/categories/electronics');
  });

  it('navigates to a matched subcategory\'s own page when selected', async () => {
    const user = setupUser();
    render(<SearchFilters />);

    await user.click(getCombobox('category'));
    await user.click(await screen.findByRole('option', { name: '— هواتف' }));

    expect(mockPush).toHaveBeenCalledWith('/categories/phones');
  });

  it('does not repeat root categories in the /ads panel when category chips are present', async () => {
    mockPathname = '/ads';
    const user = setupUser();
    render(<SearchFilters />);

    await user.click(getCombobox('category'));
    expect(screen.queryByRole('option', { name: 'إلكترونيات' })).not.toBeInTheDocument();
    expect(await screen.findByRole('option', { name: '— هواتف' })).toBeInTheDocument();
  });

  it('navigates to /search when "كل الفئات" is chosen while on a category page', async () => {
    // Radix Select only fires onValueChange on an actual value change, so
    // the category combobox must start on a real selection (not already
    // 'ALL') for clicking "كل الفئات" to register as a click at all.
    mockSearchParams = new URLSearchParams('categoryId=cat-1');
    mockPathname = '/categories/electronics';
    const user = setupUser();
    render(<SearchFilters categorySlug="electronics" />);

    await user.click(getCombobox('category'));
    await user.click(await screen.findByRole('option', { name: 'كل الفئات' }));

    expect(mockPush).toHaveBeenCalledWith('/search');
  });

  it('navigates to the current pathname when "كل الفئات" is chosen without a categorySlug', async () => {
    mockSearchParams = new URLSearchParams('categoryId=cat-1');
    window.history.replaceState(null, '', '/search?categoryId=cat-1');
    const user = setupUser();
    render(<SearchFilters />);

    await user.click(getCombobox('category'));
    await user.click(await screen.findByRole('option', { name: 'كل الفئات' }));

    expect(lastPushedUrl()).toBe('/search');
  });

  it('sets ?city and clears ?page when a city is selected', async () => {
    const user = setupUser();
    render(<SearchFilters />);

    await user.click(getCombobox('city'));
    await user.click(await screen.findByRole('option', { name: 'غزة' }));

    expect(lastPushedUrl()).toContain('city=%D8%BA%D8%B2%D8%A9');
    expect(lastPushedUrl()).not.toContain('page=');
  });

  it('updates the current pathname (not a hardcoded /search) on a category page (FIX BUG-06)', async () => {
    mockPathname = '/categories/electronics';
    const user = setupUser();
    render(<SearchFilters categorySlug="electronics" />);

    await user.click(getCombobox('city'));
    await user.click(await screen.findByRole('option', { name: 'غزة' }));

    expect(lastPushedUrl()).toContain('/categories/electronics?');
  });

  it('resets to the current pathname with no query string when the reset button is clicked', async () => {
    mockSearchParams = new URLSearchParams('city=غزة&minPrice=100');
    window.history.replaceState(null, '', '/search?city=غزة&minPrice=100');
    const user = setupUser();
    render(<SearchFilters />);

    await user.click(screen.getByRole('button', { name: 'إعادة تعيين الفلاتر' }));

    expect(lastPushedUrl()).toBe('/search');
  });

  it('resets to the category page pathname (not /search) when on a category page', async () => {
    mockPathname = '/categories/electronics';
    const user = setupUser();
    render(<SearchFilters categorySlug="electronics" />);

    await user.click(screen.getByRole('button', { name: 'إعادة تعيين الفلاتر' }));

    expect(lastPushedUrl()).toBe('/categories/electronics');
  });

  describe('price inputs (debounced, FIX P2-5)', () => {
    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('does not push immediately on change', () => {
      render(<SearchFilters />);
      fireEvent.change(screen.getByLabelText('من'), { target: { value: '100' } });
      expect(pushSpy).not.toHaveBeenCalled();
    });

    it('pushes once after the debounce window elapses', () => {
      render(<SearchFilters />);
      fireEvent.change(screen.getByLabelText('من'), { target: { value: '100' } });
      vi.advanceTimersByTime(500);
      expect(lastPushedUrl()).toContain('minPrice=100');
    });

    it('debounces rapid successive changes into a single push using the latest value', () => {
      render(<SearchFilters />);
      const input = screen.getByLabelText('من');
      fireEvent.change(input, { target: { value: '1' } });
      vi.advanceTimersByTime(200);
      fireEvent.change(input, { target: { value: '10' } });
      vi.advanceTimersByTime(200);
      fireEvent.change(input, { target: { value: '100' } });
      vi.advanceTimersByTime(500);

      expect(pushSpy).toHaveBeenCalledTimes(1);
      expect(lastPushedUrl()).toContain('minPrice=100');
    });

    it('clears the param when the price field is emptied', () => {
      mockSearchParams = new URLSearchParams('minPrice=100');
      window.history.replaceState(null, '', '/search?minPrice=100');
      render(<SearchFilters />);
      fireEvent.change(screen.getByLabelText('من'), { target: { value: '' } });
      vi.advanceTimersByTime(500);
      expect(lastPushedUrl()).not.toContain('minPrice');
    });

    it('cancels a pending price navigation when filters are reset', () => {
      // Seed one active filter so the reset actually navigates.
      mockSearchParams = new URLSearchParams('city=غزة');
      window.history.replaceState(null, '', '/search?city=غزة');
      render(<SearchFilters />);
      fireEvent.change(screen.getByLabelText('من'), { target: { value: '100' } });
      fireEvent.click(screen.getByRole('button', { name: 'إعادة تعيين الفلاتر' }));

      expect(pushSpy).toHaveBeenCalledTimes(1);
      expect(lastPushedUrl()).toBe('/search');
      vi.advanceTimersByTime(500);
      expect(pushSpy).toHaveBeenCalledTimes(1);
    });
  });
});
