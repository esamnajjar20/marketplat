/**
 * Unit tests for the shared filter primitives.
 * Place under: frontend/__tests__/components/shared/FilterPrimitives.test.tsx
 * Run: npx vitest run __tests__/components/shared/FilterPrimitives.test.tsx
 */

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';

vi.mock('@/components/shared/ui/Select', () => ({
  Select: ({ value, onValueChange, children }: any) => (
    <div data-testid="select" data-value={value}>
      <button type="button" data-testid="pick-all" onClick={() => onValueChange('ALL')}>all</button>
      <button type="button" data-testid="pick-first" onClick={() => onValueChange('v1')}>first</button>
      {children}
    </div>
  ),
  SelectContent: ({ children }: any) => <div>{children}</div>,
  SelectItem: ({ children, value }: any) => <span data-value={value}>{children}</span>,
  SelectTrigger: ({ children }: any) => <div>{children}</div>,
  SelectValue: ({ placeholder }: any) => <span>{placeholder}</span>,
}));
vi.mock('@/components/shared/ui/Checkbox', () => ({
  Checkbox: ({ checked, disabled, onChange }: any) => (
    <input type="checkbox" checked={checked} disabled={disabled} onChange={onChange} aria-label="checkbox" />
  ),
}));

import { FilterSearchInput } from '@/components/shared/filters/FilterSearchInput';
import { FilterResetButton } from '@/components/shared/filters/FilterResetButton';
import { FilterCheckbox } from '@/components/shared/filters/FilterCheckbox';
import { FilterPriceRangeFields } from '@/components/shared/filters/FilterPriceRangeFields';
import { FilterField } from '@/components/shared/filters/FilterField';
import { FilterSelect } from '@/components/shared/filters/FilterSelect';

describe('FilterSearchInput', () => {
  it('commits on Enter and blur without duplicate commits', async () => {
    const user = setupUser();
    const onApply = vi.fn();
    render(<FilterSearchInput id="q" value="" placeholder="ابحث" onApply={onApply} />);
    const input = screen.getByPlaceholderText('ابحث');
    await user.type(input, 'كرسي');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply).toHaveBeenCalledWith('كرسي');
    fireEvent.blur(input);
    expect(onApply).toHaveBeenCalledTimes(1);
  });

  it('does not commit when the value is unchanged', () => {
    const onApply = vi.fn();
    render(<FilterSearchInput id="q" value="قديم" placeholder="ابحث" onApply={onApply} />);
    fireEvent.blur(screen.getByPlaceholderText('ابحث'));
    expect(onApply).not.toHaveBeenCalled();
  });

  it('resyncs the draft when the external value changes', () => {
    const { rerender } = render(<FilterSearchInput id="q" value="أ" placeholder="ابحث" onApply={vi.fn()} />);
    rerender(<FilterSearchInput id="q" value="ب" placeholder="ابحث" onApply={vi.fn()} />);
    expect(screen.getByPlaceholderText('ابحث')).toHaveValue('ب');
  });
});

describe('FilterResetButton', () => {
  it('calls onClick and honors disabled', async () => {
    const user = setupUser();
    const onClick = vi.fn();
    const { rerender } = render(<FilterResetButton onClick={onClick} />);
    await user.click(screen.getByRole('button', { name: /إعادة تعيين الفلاتر/ }));
    expect(onClick).toHaveBeenCalledTimes(1);
    rerender(<FilterResetButton onClick={onClick} disabled />);
    expect(screen.getByRole('button', { name: /إعادة تعيين الفلاتر/ })).toBeDisabled();
  });
});

describe('FilterCheckbox', () => {
  it('toggles through the shared checkbox', async () => {
    const user = setupUser();
    const onChange = vi.fn();
    render(<FilterCheckbox checked={false} onChange={onChange}>فقط المتاح</FilterCheckbox>);
    await user.click(screen.getByLabelText('checkbox'));
    expect(onChange).toHaveBeenCalledWith(true);
    expect(screen.getByText('فقط المتاح')).toBeInTheDocument();
  });
});

describe('FilterPriceRangeFields', () => {
  const base = {
    minId: 'min', maxId: 'max',
    onMinChange: vi.fn(), onMaxChange: vi.fn(),
  };

  it('flags a reversed range with an alert and aria-invalid', () => {
    render(<FilterPriceRangeFields {...base} minValue="100" maxValue="50" />);
    expect(screen.getByRole('alert')).toHaveTextContent('الحد الأدنى أكبر من الحد الأعلى.');
    expect(document.getElementById('min')).toHaveAttribute('aria-invalid', 'true');
  });

  it('stays quiet for valid or partial ranges', () => {
    const { rerender } = render(<FilterPriceRangeFields {...base} minValue="50" maxValue="100" />);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    rerender(<FilterPriceRangeFields {...base} minValue="" maxValue="100" />);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('forwards change and commit callbacks', () => {
    const onMinCommit = vi.fn();
    render(<FilterPriceRangeFields {...base} minValue="" maxValue="" onMinCommit={onMinCommit} />);
    const min = document.getElementById('min')!;
    fireEvent.change(min, { target: { value: '25' } });
    expect(base.onMinChange).toHaveBeenCalledWith('25');
    fireEvent.blur(min, { target: { value: '25' } });
    expect(onMinCommit).toHaveBeenCalledWith('25');
  });
});

describe('FilterField', () => {
  it('links the label when an id is given and uses a div otherwise', () => {
    const { container, rerender } = render(<FilterField label="المدينة" id="city"><input id="city" /></FilterField>);
    expect(container.querySelector('label')).toHaveAttribute('for', 'city');
    rerender(<FilterField label="المدينة"><input /></FilterField>);
    expect(container.querySelector('label')).toBeNull();
  });
});

describe('FilterSelect', () => {
  it('maps the all-option back to an empty value', async () => {
    const user = setupUser();
    const onChange = vi.fn();
    render(
      <FilterSelect id="s" label="الحالة" value="" onChange={onChange} allLabel="الكل"
        options={[{ value: 'v1', label: 'خيار' }]} />,
    );
    expect(screen.getByTestId('select')).toHaveAttribute('data-value', 'ALL');
    await user.click(screen.getByTestId('pick-first'));
    expect(onChange).toHaveBeenCalledWith('v1');
    await user.click(screen.getByTestId('pick-all'));
    expect(onChange).toHaveBeenCalledWith('');
  });
});
