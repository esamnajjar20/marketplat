/**
 * __tests__/components/search/SearchBox.test.tsx
 *
 * Covers components/search/SearchBox.tsx:
 *   - submit navigates to /search with q set (trimmed) and page removed,
 *     while preserving other existing filters already on the URL.
 *   - submitting an empty/whitespace query removes q instead of setting it.
 *   - the suggestions dropdown only shows after focus/typing, and
 *     selecting a suggestion updates the input, closes the dropdown, and
 *     navigates immediately with that suggestion (not the stale `value`).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';
import { SearchBox } from '@/components/search/SearchBox';
import { ROUTES } from '@/lib/constants';

// Navigation now goes through useUnifiedFilters(mode: 'push') →
// writeClientUrl → window.history.pushState, merging against the LIVE
// window.location.search. The useSearchParams mock stays for initial state.
const historyPush = vi.spyOn(window.history, 'pushState').mockImplementation(() => {});
let mockSearchParams = new URLSearchParams();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn(), back: vi.fn() }),
  useSearchParams: () => mockSearchParams,
}));

/** Set both the useSearchParams mock and the real address bar (live source).
 * replaceState is used because pushState is the spied no-op. */
function setSearch(query: string | Record<string, string> | URLSearchParams) {
  mockSearchParams = new URLSearchParams(query);
  const qs = mockSearchParams.toString();
  window.history.replaceState({}, '', `/search${qs ? `?${qs}` : ''}`);
}

// SearchSuggestions is exercised in its own test file — stub it here so
// SearchBox's own navigation/submit logic is what's under test, and so
// we can assert exactly when it is/isn't rendered without depending on
// its internal debounce/query-gating behavior.
vi.mock('@/components/search/SearchSuggestions', () => ({
  SearchSuggestions: ({ query, onSelect }: { query: string; onSelect: (s: string) => void }) => (
    <div data-testid="suggestions" data-query={query}>
      <button type="button" onClick={() => onSelect('لابتوب مستعمل')}>
        pick-suggestion
      </button>
    </div>
  ),
}));

describe('SearchBox', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    historyPush.mockClear();
    setSearch('');
    // SearchBox shows recent-search history when the field is focused with
    // a short/empty query. Clear localStorage so those rows never mask
    // the SearchSuggestions stub under test.
    window.localStorage.clear();
  });

  it('resubmits the current query without an extra history entry', async () => {
    setSearch({ q: 'هاتف' });
    const user = setupUser();
    const onResubmit = vi.fn();
    render(<SearchBox defaultValue="هاتف" onResubmit={onResubmit} />);
    await user.click(screen.getByRole('button', { name: 'بحث' }));
    expect(onResubmit).toHaveBeenCalledTimes(1);
    expect(historyPush).not.toHaveBeenCalled();
  });

  it('navigates to /search with the trimmed query on submit', async () => {
    const user = setupUser();
    render(<SearchBox />);

    await user.type(screen.getByRole('searchbox', { name: 'بحث' }), '  لابتوب  ');
    await user.click(screen.getByRole('button', { name: 'بحث' }));

    expect(historyPush).toHaveBeenCalledWith(null, '', `${ROUTES.search}?q=%D9%84%D8%A7%D8%A8%D8%AA%D9%88%D8%A8`);
  });

  it('removes q instead of setting it when the query is empty', async () => {
    setSearch({ q: 'old', city: 'رام الله' });
    const user = setupUser();
    render(<SearchBox defaultValue="old" />);

    await user.clear(screen.getByRole('searchbox', { name: 'بحث' }));
    await user.click(screen.getByRole('button', { name: 'بحث' }));

    const url = String(historyPush.mock.calls.at(-1)?.[2]);
    const params = new URLSearchParams(url.split('?')[1]);
    expect(params.has('q')).toBe(false);
    expect(params.get('city')).toBe('رام الله');
  });

  it('preserves existing filters and drops page on submit', async () => {
    setSearch({ city: 'نابلس', type: 'products', page: '3' });
    const user = setupUser();
    render(<SearchBox />);

    await user.type(screen.getByRole('searchbox', { name: 'بحث' }), 'هاتف');
    await user.click(screen.getByRole('button', { name: 'بحث' }));

    const url = String(historyPush.mock.calls.at(-1)?.[2]);
    const params = new URLSearchParams(url.split('?')[1]);
    expect(params.get('city')).toBe('نابلس');
    expect(params.get('type')).toBe('products');
    expect(params.has('page')).toBe(false);
    expect(params.get('q')).toBe('هاتف');
  });

  it('does not show suggestions before the input is focused or typed into', () => {
    render(<SearchBox />);
    expect(screen.queryByTestId('suggestions')).not.toBeInTheDocument();
  });

  // SearchSuggestions only mounts once the typed query is ≥2 chars;
  // empty/short focus shows recent searches instead (when any exist).
  it('shows suggestions after typing at least 2 characters', async () => {
    const user = setupUser();
    render(<SearchBox />);

    await user.click(screen.getByRole('searchbox', { name: 'بحث' }));
    expect(screen.queryByTestId('suggestions')).not.toBeInTheDocument();

    await user.type(screen.getByRole('searchbox', { name: 'بحث' }), 'لا');
    expect(screen.getByTestId('suggestions')).toBeInTheDocument();
  });

  it('selecting a suggestion updates the input, hides the dropdown, and navigates with that suggestion', async () => {
    const user = setupUser();
    render(<SearchBox />);

    await user.type(screen.getByRole('searchbox', { name: 'بحث' }), 'لا');
    expect(screen.getByTestId('suggestions')).toBeInTheDocument();
    await user.click(screen.getByText('pick-suggestion'));

    expect(historyPush).toHaveBeenCalledWith(null, '', `${ROUTES.search}?q=%D9%84%D8%A7%D8%A8%D8%AA%D9%88%D8%A8+%D9%85%D8%B3%D8%AA%D8%B9%D9%85%D9%84`);
    await waitFor(() => expect(screen.queryByTestId('suggestions')).not.toBeInTheDocument());
    expect(screen.getByRole('searchbox', { name: 'بحث' })).toHaveValue('لابتوب مستعمل');
  });
});
