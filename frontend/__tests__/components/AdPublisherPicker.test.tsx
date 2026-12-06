/**
 * __tests__/components/AdPublisherPicker.test.tsx
 *
 * Batch 26 — AdPublisherPicker: personal vs store publishing choice.
 * The store option is disabled unless the user owns an ACTIVE store.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderWithProviders as render } from '@/test-support/render';
import { screen, fireEvent, cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';
import { AdPublisherPicker } from '@/components/ads/AdPublisherPicker';
import { useMyStore } from '@/hooks/queries/useStores';

vi.mock('@/hooks/queries/useStores', () => ({
  useMyStore: vi.fn(),
}));

function mockStore(store: unknown, isLoading = false) {
  (useMyStore as ReturnType<typeof vi.fn>).mockReturnValue({ data: store, isLoading });
}

const activeStore = { id: 'store-1', name: 'متجر النور', status: 'ACTIVE' };

describe('AdPublisherPicker', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => cleanup());

  it('shows a spinner while the store query is loading', () => {
    mockStore(undefined, true);
    render(<AdPublisherPicker mode="personal" storeId={null} onChange={vi.fn()} />);
    expect(screen.queryByText('من ينشر هذا الإعلان؟')).not.toBeInTheDocument();
  });

  it('selects the personal account', () => {
    mockStore(activeStore);
    const onChange = vi.fn();
    render(<AdPublisherPicker mode="store" storeId="store-1" onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: /حسابي الشخصي/ }));
    expect(onChange).toHaveBeenCalledWith('personal', null);
  });

  it('selects the active store with its id', () => {
    mockStore(activeStore);
    const onChange = vi.fn();
    render(<AdPublisherPicker mode="personal" storeId={null} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: /متجري: متجر النور/ }));
    expect(onChange).toHaveBeenCalledWith('store', 'store-1');
  });

  it('disables the store option with guidance when the user has no store', () => {
    mockStore(null);
    render(<AdPublisherPicker mode="personal" storeId={null} onChange={vi.fn()} />);
    expect(screen.getByRole('button', { name: /متجري/ })).toBeDisabled();
    expect(screen.getByText('أنشئ متجرًا أولًا من لوحة المتجر')).toBeInTheDocument();
  });

  it('disables the store option while the store is pending approval', () => {
    mockStore({ ...activeStore, status: 'PENDING' });
    render(<AdPublisherPicker mode="personal" storeId={null} onChange={vi.fn()} />);
    expect(screen.getByRole('button', { name: /متجري: متجر النور/ })).toBeDisabled();
    expect(screen.getByText(/المتجر غير مفعّل بعد/)).toBeInTheDocument();
  });
});
