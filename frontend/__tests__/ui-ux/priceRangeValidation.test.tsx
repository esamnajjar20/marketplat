import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { FilterPriceRangeFields } from '@/components/shared/filters/FilterPriceRangeFields';

const base = { minId: 'min', maxId: 'max', onMinChange: () => {}, onMaxChange: () => {} };

describe('FilterPriceRangeFields validation', () => {
  it('shows an alert and marks both inputs invalid when min > max', () => {
    render(<FilterPriceRangeFields {...base} minValue="500" maxValue="100" />);
    expect(screen.getByRole('alert')).toHaveTextContent('الحد الأدنى أكبر من الحد الأعلى');
    expect(screen.getByLabelText('من')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('إلى')).toHaveAttribute('aria-describedby', 'min-range-error');
  });
  it.each([['100', '500'], ['', '500'], ['100', ''], ['', ''], ['200', '200']])(
    'no alert for valid range %s-%s',
    (a, b) => {
      render(<FilterPriceRangeFields {...base} minValue={a} maxValue={b} />);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByLabelText('من')).not.toHaveAttribute('aria-invalid');
    },
  );
});
