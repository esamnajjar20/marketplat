import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { PriceInput } from '@/components/shared/forms/PriceInput';

describe('PriceInput accessibility', () => {
  it('marks the input invalid and links it to the error message', () => {
    render(<PriceInput value="-5" onChange={vi.fn()} isNegotiable={false} onNegotiableChange={vi.fn()} error="السعر غير صالح" />);
    const input = screen.getByRole('spinbutton');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    const describedBy = input.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy as string)).toHaveTextContent('السعر غير صالح');
  });

  it('is not invalid without an error', () => {
    render(<PriceInput value="5" onChange={vi.fn()} isNegotiable={false} onNegotiableChange={vi.fn()} />);
    expect(screen.getByRole('spinbutton')).not.toHaveAttribute('aria-invalid');
  });
});
