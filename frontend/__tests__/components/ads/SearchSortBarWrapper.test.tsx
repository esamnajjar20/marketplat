/**
 * __tests__/components/ads/SearchSortBarWrapper.test.tsx
 *
 * Covers components/ads/SearchSortBarWrapper.tsx — the URL-binding
 * layer around the shared SearchSortBar for the ads category page.
 * Moved out of ads/SearchFilters (audit item #8, ). The one
 * thing specific to this wrapper (beyond what SearchSortBar's own
 * suite already covers) is 's usePathname() convention: sort
 * changes must stay on the current category page, not redirect to a
 * hardcoded /search.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderWithProviders as render } from '@/test-support/render';
import { screen } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';
import { SearchSortBarWrapper } from '@/components/ads/SearchSortBarWrapper';
import { usePathname } from 'next/navigation';

const mockPush = vi.fn();
const mockReplace = vi.fn();
let mockSearchParams = new URLSearchParams();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace }),
  useSearchParams: () => mockSearchParams,
  usePathname: vi.fn(),
}));

const mockUsePathname = vi.mocked(usePathname);

describe('SearchSortBarWrapper (ads)', () => {
  let replaceSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockSearchParams = new URLSearchParams();
    mockUsePathname.mockReturnValue('/categories/electronics');
    // useUnifiedFilters navigates via writeClientUrl → window.history
    // (mode 'replace'), not the Next router. Seed the live URL first,
    // then spy call-through and read the URL from the last call.
    window.history.replaceState(null, '', '/categories/electronics');
    replaceSpy = vi.spyOn(window.history, 'replaceState');
  });

  it('defaults to newest (createdAt_desc) when no sort params are set', () => {
    render(<SearchSortBarWrapper />);
    expect(screen.getByText('الأحدث')).toBeInTheDocument();
  });

  it('sets sortBy/sortOrder and drops page, staying on the current pathname (FIX BUG-06)', async () => {
    mockSearchParams = new URLSearchParams({ page: '2' });
    window.history.replaceState(null, '', '/categories/electronics?page=2');
    const user = setupUser();
    render(<SearchSortBarWrapper />);

    await user.click(screen.getByRole('combobox'));
    await user.click(await screen.findByRole('option', { name: 'السعر (أقل)' }));

    const url = replaceSpy.mock.calls.at(-1)![2] as string;
    const [path] = url.split('?');
    expect(path).toBe('/categories/electronics');
    const params = new URLSearchParams(url.split('?')[1]);
    expect(params.get('sortBy')).toBe('price');
    expect(params.get('sortOrder')).toBe('asc');
    expect(params.has('page')).toBe(false);
  });

  it('pushes to a different pathname when rendered on a different category page', async () => {
    mockUsePathname.mockReturnValue('/categories/vehicles');
    const user = setupUser();
    render(<SearchSortBarWrapper />);

    await user.click(screen.getByRole('combobox'));
    await user.click(await screen.findByRole('option', { name: 'الأكثر مشاهدة' }));

    const [path] = (replaceSpy.mock.calls.at(-1)![2] as string).split('?');
    expect(path).toBe('/categories/vehicles');
  });
});
