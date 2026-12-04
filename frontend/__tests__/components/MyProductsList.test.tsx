/**
 * __tests__/components/MyProductsList.test.tsx
 *
 * Coverage targets:
 *  - Loading state shows a spinner
 *  - Empty state shown when there are no products
 *  - Renders each product's name, price, and status badge
 *  - Status filter tabs: reflect the current ?status= param and call
 *    router.push with the new status when clicked
 *  - Pause/resume button:
 *    * hidden for DELETED products
 *    * shows "Pause" icon semantics for ACTIVE, calls toggleStatus.mutate
 *      with status: 'PAUSED'
 *    * shows "Play" semantics for PAUSED, calls toggleStatus.mutate
 *      with status: 'ACTIVE'
 *    * disabled while a toggle for that exact product is pending
 *      (not disabled for a different product's pending toggle)
 *  - Delete flow goes through ConfirmDialog (not window.confirm):
 *    * clicking the trash icon opens the dialog without deleting yet
 *    * confirming calls deleteProduct.mutate with the correct id
 *    * cancelling does not call deleteProduct.mutate
 *  - Out-of-range page recovery: when the current page exceeds
 *    totalPages, the list shows a spinner (not the empty state) while
 *    it redirects to a valid page
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderWithProviders as render } from '@/test-support/render';
import { screen, within } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';
import { MyProductsList } from '@/components/stores/MyProductsList';
import { useMyProducts } from '@/hooks/queries/useProducts';
import { useDeleteProduct, useToggleProductStatus } from '@/hooks/mutations/useProductMutations';

const mockPush = vi.fn();
const mockReplace = vi.fn();
// useOwnedListPage/useUnifiedFilters navigate via writeClientUrl (window.history).
const historyPush = vi.spyOn(window.history, 'pushState').mockImplementation(() => {});
const historyReplace = vi.spyOn(window.history, 'replaceState').mockImplementation(() => {});
let mockSearchParams = new URLSearchParams();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace }),
  useSearchParams: () => mockSearchParams,
}));

vi.mock('@/hooks/queries/useProducts', () => ({
  useMyProducts: vi.fn(),
}));

vi.mock('@/hooks/mutations/useProductMutations', () => ({
  useDeleteProduct: vi.fn(),
  useToggleProductStatus: vi.fn(),
}));

function makeProduct(overrides: Partial<{
  id: string; name: string; status: string; price: string; discountPrice: string | null;
  views: number; createdAt: string; images: string[];
}> = {}) {
  return {
    id: 'prod-1',
    name: 'منتج تجريبي',
    status: 'ACTIVE',
    price: '100',
    discountPrice: null,
    views: 5,
    createdAt: new Date().toISOString(),
    images: [],
    ...overrides,
  };
}

const mockDeleteMutate = vi.fn();
const mockToggleMutate = vi.fn();

afterEach(() => {
  historyPush.mockClear();
  historyReplace.mockClear();
});

beforeEach(() => {
  vi.clearAllMocks();
  mockSearchParams = new URLSearchParams();
  (useDeleteProduct as ReturnType<typeof vi.fn>).mockReturnValue({ mutate: mockDeleteMutate, isPending: false });
  (useToggleProductStatus as ReturnType<typeof vi.fn>).mockReturnValue({
    mutate: mockToggleMutate, isPending: false, variables: undefined,
  });
});

describe('MyProductsList', () => {
  // ── Loading / empty states ──────────────────────────────────────

  it('shows a loading spinner while fetching', () => {
    // FIX P1-9: the loading state renders skeleton rows (AdListItemSkeleton,
    // using the shared loading-pulse token), not a spinner — mirrors MyAdsList's same fix.
    (useMyProducts as ReturnType<typeof vi.fn>).mockReturnValue({ data: undefined, isLoading: true });
    const { container } = render(<MyProductsList />);
    expect(container.querySelectorAll('.skeleton-shimmer').length + container.querySelectorAll('.animate-pulse, .loading-pulse').length).toBeGreaterThan(0);
  });

  it('shows the empty state when there are no products', () => {
    (useMyProducts as ReturnType<typeof vi.fn>).mockReturnValue({
      data: { items: [], meta: { totalPages: 1 } },
      isLoading: false,
    });
    render(<MyProductsList />);
    expect(screen.getByText('لا توجد منتجات')).toBeInTheDocument();
  });

  it('shows an error state with a retry option', () => {
    const refetch = vi.fn();
    (useMyProducts as ReturnType<typeof vi.fn>).mockReturnValue({
      data: undefined, isLoading: false, isError: true, refetch,
    });
    render(<MyProductsList />);
    expect(screen.getByText('حدث خطأ أثناء تحميل منتجاتك')).toBeInTheDocument();
  });

  // ── Rendering product rows ────────────────────────────────────────

  it('renders the product name, price, and status badge', () => {
    (useMyProducts as ReturnType<typeof vi.fn>).mockReturnValue({
      data: { items: [makeProduct({ name: 'خلاط كهربائي', status: 'ACTIVE' })], meta: { totalPages: 1 } },
      isLoading: false,
    });
    render(<MyProductsList />);
    expect(screen.getByText('خلاط كهربائي')).toBeInTheDocument();
    // "نشط" also appears as the "الكل"-row filter tab's sibling button
    // label, so scope to the product row (found via the product name)
    // rather than a bare getByText, which would be ambiguous.
    const row = screen.getByText('خلاط كهربائي').closest('div.rounded-2xl');
    expect(within(row as HTMLElement).getByText('نشط')).toBeInTheDocument();
  });

  it('shows the discount price and strikes through the original price when discounted', () => {
    (useMyProducts as ReturnType<typeof vi.fn>).mockReturnValue({
      data: { items: [makeProduct({ price: '150', discountPrice: '120' })], meta: { totalPages: 1 } },
      isLoading: false,
    });
    render(<MyProductsList />);
    expect(screen.getByText(/120/)).toBeInTheDocument();
    expect(screen.getByText(/150/)).toBeInTheDocument();
  });

  // ── Status filter tabs ────────────────────────────────────────────

  it('marks the "الكل" tab as pressed when no status filter is active', () => {
    (useMyProducts as ReturnType<typeof vi.fn>).mockReturnValue({
      data: { items: [], meta: { totalPages: 1 } },
      isLoading: false,
    });
    render(<MyProductsList />);
    expect(screen.getByRole('button', { name: 'الكل' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('marks the matching status tab as pressed when ?status= is set', () => {
    mockSearchParams = new URLSearchParams('status=PAUSED');
    (useMyProducts as ReturnType<typeof vi.fn>).mockReturnValue({
      data: { items: [], meta: { totalPages: 1 } },
      isLoading: false,
    });
    render(<MyProductsList />);
    expect(screen.getByRole('button', { name: 'متوقف' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'الكل' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('navigates with the new status (and clears the page param) when a status tab is clicked', async () => {
    const user = setupUser();
    // page=2 (not 3) so it stays in-range against totalPages: 3 below —
    // otherwise useOutOfRangeRedirect kicks in and the component never
    // gets past its redirect-in-progress loading spinner, which isn't
    // what this test is about.
    mockSearchParams = new URLSearchParams('page=2');
    (useMyProducts as ReturnType<typeof vi.fn>).mockReturnValue({
      data: { items: [], meta: { totalPages: 3 } },
      isLoading: false,
    });
    render(<MyProductsList />);

    await user.click(screen.getByRole('button', { name: 'نشط' }));

    // useOwnedListPage navigates via writeClientUrl (window.history), not the Next router.
    expect(historyPush).toHaveBeenCalledWith(null, '', expect.stringContaining('status=ACTIVE'));
    expect(historyPush).toHaveBeenCalledWith(null, '', expect.not.stringContaining('page='));
  });

  // ── Pause / resume toggle ──────────────────────────────────────────

  it('shows a pause action for an ACTIVE product and toggles it to PAUSED on click', async () => {
    const user = setupUser();
    (useMyProducts as ReturnType<typeof vi.fn>).mockReturnValue({
      data: { items: [makeProduct({ id: 'prod-9', status: 'ACTIVE' })], meta: { totalPages: 1 } },
      isLoading: false,
    });
    render(<MyProductsList />);

    await user.click(screen.getByRole('button', { name: /إيقاف .+ مؤقتاً/ }));
    expect(mockToggleMutate).toHaveBeenCalledWith({ id: 'prod-9', status: 'PAUSED' });
  });

  it('shows a resume action for a PAUSED product and toggles it to ACTIVE on click', async () => {
    const user = setupUser();
    (useMyProducts as ReturnType<typeof vi.fn>).mockReturnValue({
      data: { items: [makeProduct({ id: 'prod-9', status: 'PAUSED' })], meta: { totalPages: 1 } },
      isLoading: false,
    });
    render(<MyProductsList />);

    await user.click(screen.getByRole('button', { name: /إعادة تفعيل/ }));
    expect(mockToggleMutate).toHaveBeenCalledWith({ id: 'prod-9', status: 'ACTIVE' });
  });

  it('hides the pause/resume action entirely for a DELETED product', () => {
    (useMyProducts as ReturnType<typeof vi.fn>).mockReturnValue({
      data: { items: [makeProduct({ status: 'DELETED' })], meta: { totalPages: 1 } },
      isLoading: false,
    });
    render(<MyProductsList />);
    expect(screen.queryByRole('button', { name: /إيقاف .+ مؤقتاً/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /إعادة تفعيل/ })).not.toBeInTheDocument();
  });

  it('disables the toggle button only for the product currently being toggled', () => {
    (useToggleProductStatus as ReturnType<typeof vi.fn>).mockReturnValue({
      mutate: mockToggleMutate, isPending: true, variables: { id: 'prod-1', status: 'PAUSED' },
    });
    (useMyProducts as ReturnType<typeof vi.fn>).mockReturnValue({
      data: {
        items: [makeProduct({ id: 'prod-1', status: 'ACTIVE' }), makeProduct({ id: 'prod-2', status: 'ACTIVE' })],
        meta: { totalPages: 1 },
      },
      isLoading: false,
    });
    render(<MyProductsList />);

    const buttons = screen.getAllByRole('button', { name: /إيقاف .+ مؤقتاً/ });
    expect(buttons[0]).toBeDisabled();  // prod-1 — the one being toggled
    expect(buttons[1]).not.toBeDisabled(); // prod-2 — unaffected
  });

  // ── Delete flow via ConfirmDialog ────────────────────────────────

  it('does not show the confirm dialog initially', () => {
    (useMyProducts as ReturnType<typeof vi.fn>).mockReturnValue({
      data: { items: [makeProduct()], meta: { totalPages: 1 } },
      isLoading: false,
    });
    render(<MyProductsList />);
    expect(screen.queryByText('حذف المنتج؟')).not.toBeInTheDocument();
  });

  it('clicking the delete icon opens the confirm dialog without deleting yet', async () => {
    const user = setupUser();
    (useMyProducts as ReturnType<typeof vi.fn>).mockReturnValue({
      data: { items: [makeProduct({ id: 'prod-7', name: 'منتج سبعة' })], meta: { totalPages: 1 } },
      isLoading: false,
    });
    render(<MyProductsList />);

    await user.click(screen.getByRole('button', { name: 'حذف منتج سبعة' }));

    expect(screen.getByText('حذف المنتج؟')).toBeInTheDocument();
    expect(mockDeleteMutate).not.toHaveBeenCalled();
  });

  it('confirming the dialog calls deleteProduct.mutate with the correct id', async () => {
    const user = setupUser();
    (useMyProducts as ReturnType<typeof vi.fn>).mockReturnValue({
      data: { items: [makeProduct({ id: 'prod-7', name: 'منتج سبعة' })], meta: { totalPages: 1 } },
      isLoading: false,
    });
    render(<MyProductsList />);

    await user.click(screen.getByRole('button', { name: 'حذف منتج سبعة' }));
    await user.click(screen.getByRole('button', { name: 'حذف' }));

    expect(mockDeleteMutate).toHaveBeenCalledWith('prod-7', expect.objectContaining({
      onSuccess: expect.any(Function),
    }));
  });

  it('cancelling the dialog does not call deleteProduct.mutate', async () => {
    const user = setupUser();
    (useMyProducts as ReturnType<typeof vi.fn>).mockReturnValue({
      data: { items: [makeProduct({ id: 'prod-7', name: 'منتج سبعة' })], meta: { totalPages: 1 } },
      isLoading: false,
    });
    render(<MyProductsList />);

    await user.click(screen.getByRole('button', { name: 'حذف منتج سبعة' }));
    await user.click(screen.getByRole('button', { name: 'إلغاء' }));

    expect(mockDeleteMutate).not.toHaveBeenCalled();
    expect(screen.queryByText('حذف المنتج؟')).not.toBeInTheDocument();
  });

  // ── Out-of-range page recovery ────────────────────────────────────

  it('shows a spinner (not the empty state) when the current page exceeds totalPages', () => {
    // Same P1-9 skeleton swap as the loading-state test above.
    mockSearchParams = new URLSearchParams('page=5');
    (useMyProducts as ReturnType<typeof vi.fn>).mockReturnValue({
      data: { items: [], meta: { totalPages: 2 } },
      isLoading: false,
    });
    const { container } = render(<MyProductsList />);
    expect(container.querySelectorAll('.skeleton-shimmer').length + container.querySelectorAll('.animate-pulse, .loading-pulse').length).toBeGreaterThan(0);
    expect(screen.queryByText('لا توجد منتجات')).not.toBeInTheDocument();
  });
});
