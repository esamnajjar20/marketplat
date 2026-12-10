/**
 * __tests__/components/AdForm.readiness.test.tsx
 *
 * Covers ADFORM-READY-01 (round 2, approved): the publish-readiness
 * checklist shown in the wizard sidebar. It must mirror the exact
 * isFormIncomplete rules (title ≥5, description ≥20, city, ≥1 image)
 * and must NOT appear in edit mode (the flat form keeps its plain
 * preview).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderWithProviders as render } from '@/test-support/render';
import { screen, cleanup } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';
import { AdForm } from '@/components/ads/AdForm';
import { useCategories } from '@/hooks/queries/useCategories';
import { useCreateAd, useUpdateAd, useAddAdImages, useRemoveAdImage, useReorderAdImages } from '@/hooks/mutations/useAdMutations';
import { useMyStore } from '@/hooks/queries/useStores';
import type { Ad } from '@/types/ad.types';

vi.mock('@/hooks/queries/useCategories', () => ({
  useCategories: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn(), back: vi.fn() }),
  usePathname: () => '/dashboard',
  useSearchParams: () => new URLSearchParams(),
  redirect: vi.fn(),
}));

vi.mock('@/hooks/mutations/useAdMutations', () => ({
  useCreateAd: vi.fn(),
  useUpdateAd: vi.fn(),
  useAddAdImages: vi.fn(),
  useRemoveAdImage: vi.fn(),
  useReorderAdImages: vi.fn(),
}));

vi.mock('@/hooks/queries/useStores', () => ({
  useMyStore: vi.fn(() => ({ data: null, isLoading: false })),
}));

vi.mock('@/components/shared/forms/ImageUpload', () => ({
  ImageUpload: () => <div data-testid="image-upload" />,
}));

const existingAd: Ad = {
  id: 'ad-1',
  title: 'إعلان قديم للتعديل',
  description: 'وصف الإعلان القديم بما يكفي من الأحرف للمرور من التحقق',
  price: '500',
  isNegotiable: true,
  condition: 'USED',
  city: 'غزة',
  images: ['https://cdn.example.com/a.jpg'],
  status: 'ACTIVE',
  views: 10,
  isFeatured: false,
  isPinned: false,
  userId: 'user-1',
  sellerProfileId: 'sp-1',
  categoryId: 'cat-1',
  createdAt: new Date().toISOString(),
} as Ad;

describe('AdForm — publish readiness checklist (ADFORM-READY-01)', () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    vi.resetAllMocks();
    (useMyStore as ReturnType<typeof vi.fn>).mockReturnValue({ data: null, isLoading: false });
    (useCategories as ReturnType<typeof vi.fn>).mockReturnValue({ data: [] });
    (useCreateAd as ReturnType<typeof vi.fn>).mockReturnValue({ mutate: vi.fn(), isPending: false });
    (useUpdateAd as ReturnType<typeof vi.fn>).mockReturnValue({ mutate: vi.fn(), isPending: false });
    (useAddAdImages as ReturnType<typeof vi.fn>).mockReturnValue({ mutate: vi.fn(), mutateAsync: vi.fn().mockResolvedValue(undefined), isPending: false });
    (useRemoveAdImage as ReturnType<typeof vi.fn>).mockReturnValue({ mutate: vi.fn(), mutateAsync: vi.fn().mockResolvedValue(undefined), isPending: false });
    (useReorderAdImages as ReturnType<typeof vi.fn>).mockReturnValue({ mutate: vi.fn(), mutateAsync: vi.fn().mockResolvedValue(undefined), isPending: false });
  });

  it('shows 0 of 4 ready on a fresh create form', () => {
    render(<AdForm mode="create" />);
    expect(screen.getByText(/من 4 جاهزة/)).toHaveTextContent('0 من 4 جاهزة');
    expect(screen.getByRole('progressbar', { name: 'تقدم خطوات النشر' })).toHaveAttribute('aria-valuenow', '1');
    expect(screen.getByText('عنوان من 5 أحرف على الأقل')).toBeInTheDocument();
    expect(screen.getByText('وصف من 20 حرفاً على الأقل')).toBeInTheDocument();
    expect(screen.getByText('اختيار المدينة')).toBeInTheDocument();
    expect(screen.getByText('صورة واحدة على الأقل')).toBeInTheDocument();
  });

  it('ticks items off as fields are filled', async () => {
    const user = setupUser();
    render(<AdForm mode="create" />);

    await user.type(screen.getByLabelText(/عنوان الإعلان/), 'دراجة هوائية');
    expect(screen.getByText(/من 4 جاهزة/)).toHaveTextContent('1 من 4 جاهزة');

    await user.type(screen.getByLabelText(/الوصف/), 'دراجة هوائية بحالة ممتازة للبيع');
    expect(screen.getByText(/من 4 جاهزة/)).toHaveTextContent('2 من 4 جاهزة');

    // city lives on step 2 — advance, then pick غزة
    await user.click(screen.getByRole('button', { name: 'التالي' }));
    expect(screen.getByRole('progressbar', { name: 'تقدم خطوات النشر' })).toHaveAttribute('aria-valuenow', '2');
    await user.click(screen.getByLabelText(/المدينة/));
    await user.click(await screen.findByRole('option', { name: 'غزة' }));
    expect(screen.getByText(/من 4 جاهزة/)).toHaveTextContent('3 من 4 جاهزة');
  });

  it('does not render in edit mode', () => {
    render(<AdForm mode="edit" ad={existingAd} />);
    expect(screen.queryByText('جاهزية النشر')).not.toBeInTheDocument();
  });
});
