/**
 * __tests__/components/DebtsPageClient.test.tsx
 *
 * Covers DEBTS-UX-01: the "تذكير واتساب" button was active even when
 * the buyer had no phone (buyerPhone is nullable) — wa.me then opened
 * a contact picker with a prefilled reminder naming the buyer, which
 * is confusing. The button is now disabled with an explanation.
 * Also covers the new inline retry in the error state.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';
import DebtsPageClient from '@/components/sales/DebtsPageClient';
import { useDebts } from '@/hooks/queries/useDebts';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock('@/components/shared/NavigationProgress', () => ({
  signalNavigationStart: vi.fn(),
}));

vi.mock('@/hooks/queries/useDebts', () => ({
  useDebts: vi.fn(),
}));

vi.mock('@/lib/openExternal', () => ({
  openExternal: vi.fn(),
}));

function makeSale(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sale-1',
    buyerName: 'أحمد',
    buyerPhone: '0599123456',
    entityTitle: 'منتج تجريبي',
    invoiceNumber: 'INV-1',
    dueAmount: 50,
    ...overrides,
  };
}

function mockQuery(data: unknown, extra: Record<string, unknown> = {}) {
  vi.mocked(useDebts).mockReturnValue({
    data,
    isLoading: false,
    isError: false,
    isFetching: false,
    refetch: vi.fn(),
    ...extra,
  } as never);
}

describe('DebtsPageClient', () => {
  beforeEach(() => vi.clearAllMocks());

  it('disables the WhatsApp reminder when the buyer has no phone (DEBTS-UX-01)', () => {
    mockQuery({
      debts: {
        rows: [makeSale({ buyerPhone: null })],
        page: 1, totalPages: 1, totalCount: 1,
        hasPrevPage: false, hasNextPage: false,
      },
      failures: {},
    });
    render(<DebtsPageClient />);
    const btn = screen.getByRole('button', { name: 'تذكير واتساب' });
    expect(btn).toBeDisabled();
    expect(btn).toHaveAttribute('title', 'لا يوجد رقم جوال للمشتري');
  });

  it('keeps the WhatsApp reminder enabled when the buyer has a phone', () => {
    mockQuery({
      debts: {
        rows: [makeSale()],
        page: 1, totalPages: 1, totalCount: 1,
        hasPrevPage: false, hasNextPage: false,
      },
      failures: {},
    });
    render(<DebtsPageClient />);
    expect(screen.getByRole('button', { name: 'تذكير واتساب' })).toBeEnabled();
  });

  it('shows an inline retry button in the error state', async () => {
    const refetch = vi.fn();
    mockQuery(undefined, { isError: true, refetch });
    const user = setupUser();
    render(<DebtsPageClient />);
    await user.click(screen.getByRole('button', { name: 'إعادة المحاولة' }));
    expect(refetch).toHaveBeenCalled();
  });
});
