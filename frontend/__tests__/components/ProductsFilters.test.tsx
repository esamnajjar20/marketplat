/**
 * __tests__/components/ProductsFilters.test.tsx
 *
 * PROMO-1 (, full scope): mirrors StoresFilters.test.tsx's
 * coverage for the shared search/city behavior, plus the new
 * hasPromotion checkbox — checked state pre-filled from the URL,
 * checking/unchecking sets/clears the param, and page is always
 * cleared on any filter change (same as every other field here).
 *
 * Navigation: ProductsFilters routes through useUnifiedFilters, which
 * writes via native history (writeClientUrl pushState), not router.push.
 * The hook reads the LIVE window.location.search on every update, so
 * tests seed the address bar with replaceState and spy pushState
 * call-through.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';
import { ProductsFilters } from '@/components/stores/ProductsFilters';

let mockSearchParams = new URLSearchParams();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => mockSearchParams,
}));

function setUrl(url: string) {
  window.history.replaceState({}, '', url);
  mockSearchParams = new URLSearchParams(url.split('?')[1] ?? '');
}

function lastPushedUrl(spy: ReturnType<typeof vi.spyOn>): string {
  const calls = spy.mock.calls;
  expect(calls.length).toBeGreaterThan(0);
  return calls[calls.length - 1][2] as string;
}

describe('ProductsFilters', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    setUrl('/products');
  });

  it('applies the search term on Enter and clears the page param', async () => {
    const pushState = vi.spyOn(window.history, 'pushState');
    const user = setupUser();
    render(<ProductsFilters />);

    const input = screen.getByPlaceholderText('ابحث عن منتج…');
    await user.type(input, 'خلاط{Enter}');

    const url = lastPushedUrl(pushState);
    expect(url).toContain('search=');
    expect(url).not.toContain('page=');
  });

  it('applies the search term on blur', async () => {
    const pushState = vi.spyOn(window.history, 'pushState');
    const user = setupUser();
    render(<ProductsFilters />);

    const input = screen.getByPlaceholderText('ابحث عن منتج…');
    await user.click(input);
    await user.type(input, 'سماعات');
    await user.tab();

    expect(lastPushedUrl(pushState)).toContain('search=');
  });

  it('pre-fills the search input from the URL', () => {
    setUrl('/products?search=خلاط');
    render(<ProductsFilters />);

    expect(screen.getByPlaceholderText('ابحث عن منتج…')).toHaveValue('خلاط');
  });

  it('shows "كل المدن" as the default city selection', () => {
    render(<ProductsFilters />);
    expect(screen.getByText('كل المدن')).toBeInTheDocument();
  });

  it('selecting a city updates the URL with that city and clears page', async () => {
    const pushState = vi.spyOn(window.history, 'pushState');
    const user = setupUser();
    render(<ProductsFilters />);

    const triggers = screen.getAllByRole('combobox');
    await user.click(triggers[0]);
    await user.click(await screen.findByText('غزة'));

    const url = lastPushedUrl(pushState);
    expect(url).toContain('city=%D8%BA%D8%B2%D8%A9');
    expect(url).not.toContain('page=');
  });

  it('selecting "كل المدن" again clears the city param entirely', async () => {
    setUrl('/products?city=غزة');
    const pushState = vi.spyOn(window.history, 'pushState');
    const user = setupUser();
    render(<ProductsFilters />);

    const triggers = screen.getAllByRole('combobox');
    await user.click(triggers[0]);
    await user.click((await screen.findAllByText('كل المدن'))[0]);

    expect(lastPushedUrl(pushState)).not.toContain('city=');
  });

  describe('hasPromotion checkbox', () => {
    it('is unchecked by default', () => {
      render(<ProductsFilters />);
      expect(screen.getByRole('checkbox')).not.toBeChecked();
    });

    it('is checked when hasPromotion=true is in the URL', () => {
      setUrl('/products?hasPromotion=true');
      render(<ProductsFilters />);
      expect(screen.getByRole('checkbox')).toBeChecked();
    });

    it('is unchecked when hasPromotion is any value other than the literal "true"', () => {
      setUrl('/products?hasPromotion=false');
      render(<ProductsFilters />);
      expect(screen.getByRole('checkbox')).not.toBeChecked();
    });

    it('checking it sets hasPromotion=true and clears page', async () => {
      const pushState = vi.spyOn(window.history, 'pushState');
      const user = setupUser();
      render(<ProductsFilters />);

      await user.click(screen.getByRole('checkbox'));

      const url = lastPushedUrl(pushState);
      expect(url).toContain('hasPromotion=true');
      expect(url).not.toContain('page=');
    });

    it('unchecking it clears the hasPromotion param entirely', async () => {
      setUrl('/products?hasPromotion=true');
      const pushState = vi.spyOn(window.history, 'pushState');
      const user = setupUser();
      render(<ProductsFilters />);

      await user.click(screen.getByRole('checkbox'));

      expect(lastPushedUrl(pushState)).not.toContain('hasPromotion=');
    });

    it('preserves other active filters (e.g. city) when toggling hasPromotion', async () => {
      setUrl('/products?city=غزة');
      const pushState = vi.spyOn(window.history, 'pushState');
      const user = setupUser();
      render(<ProductsFilters />);

      await user.click(screen.getByRole('checkbox'));

      const url = lastPushedUrl(pushState);
      expect(url).toContain('city=%D8%BA%D8%B2%D8%A9');
      expect(url).toContain('hasPromotion=true');
    });
  });
});
