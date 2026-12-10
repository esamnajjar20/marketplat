import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import ContactPage from '@/app/(public)/contact/page';

vi.mock('@/lib/env', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/env')>()),
  getRawSupportEmail: () => 'support@example.com',
}));

describe('ContactPage', () => {
  it('renders the support email as a mailto link with explicit LTR direction', () => {
    render(<ContactPage />);
    const link = screen.getByRole('link', { name: /@/ });
    // [w1] latin email inside an RTL paragraph keeps its own direction.
    expect(link).toHaveAttribute('dir', 'ltr');
    expect(link.getAttribute('href')).toMatch(/^mailto:/);
  });
});
