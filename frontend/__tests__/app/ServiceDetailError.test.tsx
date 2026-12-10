import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import ServiceDetailError from '@/app/(public)/services/[id]/error';

describe('ServiceDetailError', () => {
  it('keeps a visible focus ring on the retry and browse actions', () => {
    render(<ServiceDetailError error={new Error('x')} reset={vi.fn()} />);
    // [w1] route error actions must be keyboard-visible.
    expect(screen.getByRole('button', { name: /إعادة المحاولة/ }).className).toContain('focus-visible:ring-2');
    expect(screen.getByRole('link', { name: 'تصفح الخدمات' }).className).toContain('focus-visible:ring-2');
  });
});
