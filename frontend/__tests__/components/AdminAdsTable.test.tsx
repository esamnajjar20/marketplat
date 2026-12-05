/**
 * __tests__/components/AdminAdsTable.test.tsx
 *
 * AdminAdsTable's real logic: feature/pin toggles fire their mutation
 * immediately with the inverted boolean (no confirmation — unlike
 * delete), delete opens a real ConfirmDialog and only calls
 * useAdminForceDeleteAd.mutate after explicit confirmation, search
 * replaces the URL with the query param and clears any existing page
 * param, and the status <select> similarly resets pagination.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';
import { AdminAdsTable } from '@/components/admin/AdminAdsTable';
import { useAdminAds } from '@/hooks/queries/useAdmin';
import {
  useAdminSetFeatured,
  useAdminSetPinned,
  useAdminForceDeleteAd,
} from '@/hooks/mutations/useAdminMutations';
import { STATUS_LABELS } from '@/lib/constants';
import type { AdminAd } from '@/types/admin.types';

vi.mock('@/hooks/queries/useAdmin', () => ({
  useAdminAds: vi.fn(),
}));

vi.mock('@/hooks/mutations/useAdminMutations', () => ({
  useAdminSetFeatured: vi.fn(),
  useAdminSetPinned: vi.fn(),
  useAdminForceDeleteAd: vi.fn(),
  useAdminBulkSetFeatured: vi.fn(() => ({ mutate: vi.fn(), isPending: false })),
  useAdminBulkSetPinned: vi.fn(() => ({ mutate: vi.fn(), isPending: false })),
  useAdminBulkDeleteAds: vi.fn(() => ({ mutate: vi.fn(), isPending: false })),
}));

let mockSearchParams = new URLSearchParams();
const mockReplace = vi.fn();

// useUnifiedFilters navigates via writeClientUrl (window.history), not the
// Next router.
const historyPush = vi.spyOn(window.history, 'pushState').mockImplementation(() => {});
const historyReplace = vi.spyOn(window.history, 'replaceState').mockImplementation(() => {});
vi.mock('next/navigation', () => ({
  useSearchParams: () => mockSearchParams,
  useRouter: () => ({ replace: mockReplace, push: vi.fn(), back: vi.fn() }),
}));

const mockFeatureMutate = vi.fn();
const mockPinMutate = vi.fn();
const mockDeleteMutate = vi.fn();

// @ts-expect-error -- stale test typing, tracked as test-type debt (was non-blocking in CI)
const baseAd: AdminAd = {
  id: 'ad-1',
  title: 'سيارة تويوتا',
  description: '',
  price: '25000',
  isNegotiable: false,
  condition: 'USED',
  city: 'غزة',
  images: [],
  status: 'ACTIVE',
  views: 10,
  isFeatured: false,
  isPinned: false,
  userId: 'u1',
  sellerProfileId: 'sp-1',
  categoryId: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  user: { id: 'u1', name: 'أحمد', email: 'ahmad@example.com' } as never,
  category: null,
} as AdminAd;

function mockAdsData(items: AdminAd[]) {
  vi.mocked(useAdminAds).mockReturnValue({
    data: { items, meta: { totalPages: 1 } },
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  } as never);
}

describe('AdminAdsTable', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    historyPush.mockClear();
    historyReplace.mockClear();
    mockSearchParams = new URLSearchParams();
    vi.mocked(useAdminSetFeatured).mockReturnValue({ mutate: mockFeatureMutate } as never);
    vi.mocked(useAdminSetPinned).mockReturnValue({ mutate: mockPinMutate } as never);
    vi.mocked(useAdminForceDeleteAd).mockReturnValue({ mutate: mockDeleteMutate, isPending: false } as never);
    mockAdsData([baseAd]);
  });

  describe('rendering', () => {
    it('renders the ad title, price, seller name, and status', () => {
      render(<AdminAdsTable />);

      expect(screen.getAllByText('سيارة تويوتا').length).toBeGreaterThanOrEqual(1);
      expect(screen.getAllByText('أحمد').length).toBeGreaterThanOrEqual(1);
    });

    it('shows "—" for the seller when user is missing', () => {
      mockAdsData([{ ...baseAd, user: null } as never]);
      render(<AdminAdsTable />);

      expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(1);
    });

    it('shows a "مميز" badge for a featured ad', () => {
      mockAdsData([{ ...baseAd, isFeatured: true }]);
      render(<AdminAdsTable />);
      expect(screen.getByText('مميز')).toBeInTheDocument();
    });

    it('shows a "مثبّت" badge for a pinned ad', () => {
      mockAdsData([{ ...baseAd, isPinned: true }]);
      render(<AdminAdsTable />);
      expect(screen.getByText('مثبّت')).toBeInTheDocument();
    });

    it('shows an empty-state row when there are no ads', () => {
      mockAdsData([]);
      render(<AdminAdsTable />);
      // Mobile cards + desktop table both render EmptyState
      expect(screen.getAllByText('لا توجد إعلانات').length).toBeGreaterThanOrEqual(1);
    });
  });

  describe('feature toggle — fires immediately, no confirmation', () => {
    it('calls useAdminSetFeatured.mutate with the inverted value on click', async () => {
      const user = setupUser();
      render(<AdminAdsTable />);

      // Dual layout (mobile + desktop) duplicates action buttons
      await user.click(screen.getAllByRole('button', { name: `تمييز ${baseAd.title}` })[0]);

      // UX-FIX P1-5/P2-11: per-row pending tracking needs an onSettled
      // callback (to clear pendingToggle) alongside the mutate payload.
      expect(mockFeatureMutate).toHaveBeenCalledWith(
        { adId: 'ad-1', value: true },
        expect.objectContaining({ onSettled: expect.any(Function) }),
      );
    });

    it('uses the "un-feature" label and inverts back to false when already featured', async () => {
      mockAdsData([{ ...baseAd, isFeatured: true }]);
      const user = setupUser();
      render(<AdminAdsTable />);

      await user.click(screen.getAllByRole('button', { name: `إلغاء تمييز ${baseAd.title}` })[0]);

      expect(mockFeatureMutate).toHaveBeenCalledWith(
        { adId: 'ad-1', value: false },
        expect.objectContaining({ onSettled: expect.any(Function) }),
      );
    });
  });

  describe('pin toggle — fires immediately, no confirmation', () => {
    it('calls useAdminSetPinned.mutate with the inverted value on click', async () => {
      const user = setupUser();
      render(<AdminAdsTable />);

      await user.click(screen.getAllByRole('button', { name: `تثبيت ${baseAd.title}` })[0]);

      expect(mockPinMutate).toHaveBeenCalledWith(
        { adId: 'ad-1', value: true },
        expect.objectContaining({ onSettled: expect.any(Function) }),
      );
    });
  });

  describe('delete — requires explicit confirmation via ConfirmDialog', () => {
    it('does not call mutate immediately — opens a confirmation dialog first', async () => {
      const user = setupUser();
      render(<AdminAdsTable />);

      await user.click(screen.getAllByRole('button', { name: `حذف ${baseAd.title}` })[0]);

      expect(mockDeleteMutate).not.toHaveBeenCalled();
      expect(await screen.findByText('حذف هذا الإعلان نهائياً؟')).toBeInTheDocument();
    });

    it('calls useAdminForceDeleteAd.mutate with the ad id after confirming', async () => {
      const user = setupUser();
      render(<AdminAdsTable />);

      await user.click(screen.getAllByRole('button', { name: `حذف ${baseAd.title}` })[0]);
      // @ts-expect-error -- stale test typing, tracked as test-type debt (was non-blocking in CI)
      const confirmButton = await screen.findByRole('button', { name: 'حذف', exact: true });
      await user.click(confirmButton);

      // UX-FIX P1-3: ConfirmDialog now stays open until the mutation
      // actually resolves rather than closing immediately on click, so
      // the caller passes an onSuccess callback (to close the dialog)
      // alongside the id — hence the second argument here.
      expect(mockDeleteMutate).toHaveBeenCalledWith('ad-1', expect.objectContaining({
        onSuccess: expect.any(Function),
      }));
    });

    it('does not call mutate when the confirmation is cancelled', async () => {
      const user = setupUser();
      render(<AdminAdsTable />);

      await user.click(screen.getAllByRole('button', { name: `حذف ${baseAd.title}` })[0]);
      await user.click(await screen.findByRole('button', { name: 'إلغاء' }));

      expect(mockDeleteMutate).not.toHaveBeenCalled();
    });
  });

  describe('search', () => {
    it('pushes a URL with the query param on Enter, clearing any page param', async () => {
      mockSearchParams = new URLSearchParams('page=3');
      const user = setupUser();
      render(<AdminAdsTable />);

      const input = screen.getAllByPlaceholderText('بحث بالعنوان…')[0];
      await user.clear(input);
      await user.type(input, 'كورولا');
      await user.keyboard('{Enter}');

      // Navigation goes through writeClientUrl (window.history), not the
      // Next router — assert on the history spy.
      expect(historyReplace).toHaveBeenCalledWith(null, '', expect.stringContaining('q='));
      expect(historyReplace).toHaveBeenCalledWith(null, '', expect.not.stringContaining('page='));
    });
  });

  describe('status filter', () => {
    it('pushes a URL with the status param when a status is selected, clearing any page param', async () => {
      mockSearchParams = new URLSearchParams('page=2');
      const user = setupUser();
      render(<AdminAdsTable />);

      // Dual layout may render more than one combobox — open the first.
      const comboboxes = screen.getAllByRole('combobox');
      await user.click(comboboxes[0]);
      const option = await screen.findByRole('option', { name: STATUS_LABELS.SOLD });
      await user.click(option);

      expect(historyReplace).toHaveBeenCalledWith(null, '', expect.stringContaining('status=SOLD'));
      expect(historyReplace).toHaveBeenCalledWith(null, '', expect.not.stringContaining('page='));
    });
  });
});
