import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import UpdatePage from '@/app/update/page';

vi.mock('@/components/pwa/UpdatePrompt', () => ({
  onPwaUpdateAvailable: () => () => {},
  getPwaUpdateRegistration: () => null,
}));

describe('UpdatePage', () => {
  it('announces status changes and hides decorative icons from screen readers', () => {
    render(<UpdatePage />);
    // [w1] the h1 swaps its text as the update progresses — it must be a live region.
    expect(screen.getByRole('heading', { level: 1 })).toHaveAttribute('aria-live', 'polite');
    // [w1] the big status icon is decorative; the text beside it carries the meaning.
    expect(document.querySelector('main h1')?.previousSibling?.textContent ?? '').toBe('');
    for (const svg of document.querySelectorAll('main > span svg')) {
      expect(svg).toHaveAttribute('aria-hidden', 'true');
    }
  });
});
