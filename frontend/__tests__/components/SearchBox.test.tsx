import { describe, it, expect, vi } from 'vitest';
import { renderWithProviders as render } from '@/test-support/render';
import { screen } from '@testing-library/react';
import { SearchBox } from '@/components/search/SearchBox';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

describe('SearchBox', () => {
  it('gives the "clear recent searches" control a visible focus ring', async () => {
    localStorage.setItem('marketplat:recent-searches-v2:guest', JSON.stringify([{ query: 'حذاء', count: 1, lastUsedAt: new Date().toISOString() }]));
    render(<SearchBox />);
    const input = screen.getByRole('searchbox');
    input.focus();
    const clear = await screen.findByRole('button', { name: 'مسح' });
    // [w1] keyboard focus on the tiny text button must be visible.
    expect(clear.className).toContain('focus-visible:ring-2');
  });
});
