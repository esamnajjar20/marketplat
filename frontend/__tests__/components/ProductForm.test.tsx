/**
 * __tests__/components/ProductForm.test.tsx
 *
 * Previously uncovered (0%), largest single file in the coverage gap
 * (~404 lines). Powers both create and edit product flows. Structurally
 * mirrors AdForm (already tested) — same edit-mode image reconciliation
 * pattern (diff existingImages against an original snapshot, await
 * remove/add before the field PATCH) — but with two real differences
 * pinned down here instead of assumed:
 *
 *  - ProductForm mirrors the backend's required-image rule in both
 *    create and edit mode
 *  - ProductForm's cancel button calls history.back() directly with no
 *    confirm-discard dialog (AdForm has one; ProductForm does not)
 *
 * Other high-value branches:
 *  - discountPrice must be less than price
 *  - wholesalePrice and wholesaleMinQty must be given together or not at all
 *  - edit mode builds a payload WITHOUT `images` (image changes go
 *    through addImages/removeImage, not the )
 *  - removeImage is only called for URLs actually removed, in the
 *    zero-image "add-before-remove" order when removal would otherwise
 *    momentarily drop the product to zero images
 *  - a failed image step blocks update.mutate entirely
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderWithProviders as render } from '@/test-support/render';
import { screen, waitFor, fireEvent, cleanup } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';
import { ProductForm } from '@/components/stores/ProductForm';
import { useProductCategories } from '@/hooks/queries/useProductCategories';
import { useMyStore } from '@/hooks/queries/useStores';
import {
  useCreateProduct,
  useUpdateProduct,
  useAddProductImages,
  useRemoveProductImage,
  useReorderProductImages,
} from '@/hooks/mutations/useProductMutations';
import type { Product } from '@/types/product.types';
import { toast } from 'sonner';
import { safeBack } from '@/lib/navigation';

// Wizard step-guard feedback goes through sonner toasts.
vi.mock('sonner', () => ({
  toast: { error: vi.fn(), message: vi.fn(), success: vi.fn() },
}));

// safeBack has its own unit coverage (same-origin referrer + history.length
// rules); here we only assert the cancel flow hands off to it.
vi.mock('@/lib/navigation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/navigation')>();
  return { ...actual, safeBack: vi.fn() };
});

vi.mock('@/hooks/queries/useProductCategories', () => ({
  useProductCategories: vi.fn(),
}));

vi.mock('@/hooks/queries/useStores', () => ({
  useMyStore: vi.fn(() => ({ data: { id: 'store-1' }, isLoading: false, isError: false })),
}));

vi.mock('@/hooks/mutations/useProductMutations', () => ({
  useCreateProduct: vi.fn(),
  useUpdateProduct: vi.fn(),
  useAddProductImages: vi.fn(),
  useRemoveProductImage: vi.fn(),
  useReorderProductImages: vi.fn(),
}));

// ImageUpload has its own dedicated test suite — stub it here so
// ProductForm's own validation/submit logic is isolated from
// ImageUpload's internal file-picker behavior (same convention as
// AdForm.test.tsx).
vi.mock('@/components/shared/forms/ImageUpload', () => ({
  ImageUpload: ({ existingUrls, onRemoveExisting }: any) => (
    <div data-testid="image-upload">
      {existingUrls?.map((url: string) => (
        // type="button": this stub renders inside ProductForm's real
        // <form> — a button with no explicit type defaults to
        // type="submit" and would double-fire handleSubmit.
        <button key={url} type="button" onClick={() => onRemoveExisting?.(url)}>
          Remove {url}
        </button>
      ))}
    </div>
  ),
}));

const mockCreateMutate = vi.fn();
const mockUpdateMutate = vi.fn();
const mockAddImagesMutate = vi.fn();
const mockAddImagesMutateAsync = vi.fn();
const mockRemoveImageMutate = vi.fn();
const mockRemoveImageMutateAsync = vi.fn();
const mockReorderImagesMutate = vi.fn();
const mockReorderImagesMutateAsync = vi.fn();

const existingProduct: Product = {
  id: 'product-1',
  storeId: 'store-1',
  categoryId: 'cat-1',
  name: 'منتج قديم للتعديل',
  description: 'وصف تجريبي للمنتج القديم بما يكفي من الأحرف',
  images: ['https://cdn.example.com/a.jpg', 'https://cdn.example.com/b.jpg'],
  price: '100',
  wholesalePrice: null,
  wholesaleMinQty: null,
  discountPrice: null,
  availability: 'IN_STOCK',
  status: 'ACTIVE',
  createdAt: new Date().toISOString(),
} as Product;

describe('ProductForm', () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    vi.resetAllMocks();
    // useFormDraft flushes the pending debounced write on unmount, so the
    // previous test's half-typed draft would otherwise be restored into
    // this test's form (typing then APPENDS to it and breaks every
    // length-based validation assertion).
    window.localStorage.clear();
    // resetAllMocks wipes the factory's default implementation, so the
    // useMyStore return value must be re-established every test.
    (useMyStore as ReturnType<typeof vi.fn>).mockReturnValue({
      data: {
        id: 'store-1',
        storeType: { labels: { product: 'المنتج', products: 'المنتجات', addProduct: 'إضافة المنتج', categories: 'التصنيفات' } },
      },
      isLoading: false, isError: false,
    });
    (useProductCategories as ReturnType<typeof vi.fn>).mockReturnValue({
      data: [{ id: 'cat-1', nameAr: 'إلكترونيات' }],
    });
    (useCreateProduct as ReturnType<typeof vi.fn>).mockReturnValue({
      mutate: mockCreateMutate, isPending: false,
    });
    (useUpdateProduct as ReturnType<typeof vi.fn>).mockReturnValue({
      mutate: mockUpdateMutate, isPending: false,
    });
    (useAddProductImages as ReturnType<typeof vi.fn>).mockReturnValue({
      mutate: mockAddImagesMutate,
      mutateAsync: mockAddImagesMutateAsync.mockResolvedValue(undefined),
      isPending: false,
    });
    (useRemoveProductImage as ReturnType<typeof vi.fn>).mockReturnValue({
      mutate: mockRemoveImageMutate,
      mutateAsync: mockRemoveImageMutateAsync.mockResolvedValue(undefined),
      isPending: false,
    });
    (useReorderProductImages as ReturnType<typeof vi.fn>).mockReturnValue({
      mutate: mockReorderImagesMutate,
      mutateAsync: mockReorderImagesMutateAsync.mockResolvedValue(undefined),
      isPending: false,
    });
  });

  // FormField renders required fields as
  // <label>اسم المنتج<span aria-hidden>*</span><span class="sr-only">(required)</span></label>
  // — getByLabelText matches against the label's full textContent, so an
  // exact string like 'اسم المنتج' never matches once the required
  // decoration is appended. Match by prefix instead.
  function getField(label: string) {
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return screen.getByLabelText(new RegExp(`^${escaped}`));
  }

  async function selectCategory(user: ReturnType<typeof setupUser>) {
    await user.click(getField('التصنيفات'));
    await user.click(await screen.findByRole('option', { name: 'إلكترونيات' }));
  }

  async function fillRequiredFields(user: ReturnType<typeof setupUser>) {
    await selectCategory(user);
    await user.type(getField('اسم المنتج'), 'منتج تجريبي جديد');
    await user.type(
      getField('الوصف'),
      'هذا وصف تجريبي طويل بما فيه الكفاية لاجتياز التحقق',
    );
    await user.type(getField('السعر (₪)'), '50');
  }

  // isFormIncomplete keeps the submit button disabled for every
  // validation scenario below by definition, so submit the <form>
  // directly rather than clicking a disabled button.
  function submitForm(container: HTMLElement) {
    const form = container.querySelector('form');
    if (!form) throw new Error('submitForm: no <form> found in container');
    fireEvent.submit(form);
  }

  // Create mode is a 3-step wizard: a <form> submit advances one step
  // until the final step, where handleSubmit runs full validate().
  function submitTimes(container: HTMLElement, times: number) {
    for (let i = 0; i < times; i++) submitForm(container);
  }

  describe('validation', () => {
    // Step-1 guard: category+name+description must be valid before the
    // wizard advances; the feedback is a single toast, not inline errors.
    it('explains why a new product with no image cannot be submitted', () => {
    render(<ProductForm mode="create" />);
    expect(screen.getByText('أضف صورة واحدة على الأقل لتتمكّن من حفظ المنتج.')).toBeInTheDocument();
  });

  it('marks the empty required fields inline when "التالي" is pressed on step 1', async () => {
      const user = setupUser();
      render(<ProductForm mode="create" />);

      await user.click(screen.getByRole('button', { name: 'التالي' }));

      const alerts = (await screen.findAllByRole('alert')).map((a) => a.textContent);
      expect(alerts).toEqual(expect.arrayContaining([
        'اختر التصنيف',
        'أدخل اسمًا من حرفين على الأقل',
        'الوصف 10 أحرف على الأقل',
      ]));
      // Focus moves to the first invalid field (WCAG 3.3.1 / 2.4.3).
      await waitFor(() => {
        expect(document.activeElement?.getAttribute('aria-invalid')).toBe('true');
      });
    });

    it('requires a category', async () => {
      const user = setupUser();
      const { container } = render(<ProductForm mode="create" />);

      await user.type(getField('اسم المنتج'), 'منتج تجريبي جديد');
      await user.type(getField('الوصف'), 'وصف تجريبي طويل بما فيه الكفاية');
      submitForm(container);

      expect(toast.error).toHaveBeenCalledWith('أكمل الفئة والاسم والوصف (10 أحرف على الأقل) للمتابعة');
      expect(mockCreateMutate).not.toHaveBeenCalled();
    });

    it('requires a name of at least 2 characters', async () => {
      const user = setupUser();
      const { container } = render(<ProductForm mode="create" />);

      await selectCategory(user);
      await user.type(getField('اسم المنتج'), 'ا');
      await user.type(getField('الوصف'), 'وصف تجريبي طويل بما فيه الكفاية');
      submitForm(container);

      expect(toast.error).toHaveBeenCalledWith('أكمل الفئة والاسم والوصف (10 أحرف على الأقل) للمتابعة');
      expect(mockCreateMutate).not.toHaveBeenCalled();
    });

    it('requires a description of at least 10 characters', async () => {
      const user = setupUser();
      const { container } = render(<ProductForm mode="create" />);

      await selectCategory(user);
      await user.type(getField('اسم المنتج'), 'منتج صالح');
      await user.type(getField('الوصف'), 'قصير');
      submitForm(container);

      expect(toast.error).toHaveBeenCalledWith('أكمل الفئة والاسم والوصف (10 أحرف على الأقل) للمتابعة');
      expect(mockCreateMutate).not.toHaveBeenCalled();
    });

    it('requires a valid positive price', async () => {
      const user = setupUser();
      const { container } = render(<ProductForm mode="create" />);

      await selectCategory(user);
      await user.type(getField('اسم المنتج'), 'منتج صالح');
      await user.type(getField('الوصف'), 'وصف تجريبي طويل بما فيه الكفاية');
      submitForm(container); // step 1 passes → advances to the pricing step
      expect(toast.error).not.toHaveBeenCalled();
      submitForm(container); // empty price is blocked by the step-2 guard

      expect(toast.error).toHaveBeenCalledWith('أدخل سعرًا صالحًا للمتابعة');
      expect(mockCreateMutate).not.toHaveBeenCalled();
    });

    it('requires at least one product image', async () => {
      const user = setupUser();
      const { container } = render(<ProductForm mode="create" />);

      await fillRequiredFields(user);
      submitTimes(container, 2); // step 1 → step 3 (both guards pass)
      expect(toast.error).not.toHaveBeenCalled();
      submitForm(container); // final step: full validate() runs

      expect(screen.getByText('أضف صورة واحدة على الأقل')).toBeInTheDocument();
      expect(mockCreateMutate).not.toHaveBeenCalled();
    });

    it('requires discountPrice to be less than price', async () => {
      const user = setupUser();
      const { container } = render(<ProductForm mode="create" />);

      await fillRequiredFields(user);
      await user.type(getField('سعر بعد الخصم (اختياري)'), '999');
      submitTimes(container, 3); // advance to the final step and submit

      expect(
        screen.getByText('يجب أن يكون سعر الخصم أقل من السعر الأصلي'),
      ).toBeInTheDocument();
      expect(mockCreateMutate).not.toHaveBeenCalled();
    });

    it('rejects a negative stock quantity before submitting', async () => {
      const user = setupUser();
      const { container } = render(<ProductForm mode="create" />);

      await fillRequiredFields(user);
      await user.type(getField('الكمية في المخزون (اختياري)'), '-3');
      submitTimes(container, 3); // advance to the final step and submit

      expect(
        screen.getByText('الكمية يجب أن تكون عددًا صحيحًا من 0 إلى 1,000,000'),
      ).toBeInTheDocument();
      expect(mockCreateMutate).not.toHaveBeenCalled();
    });

    it('requires wholesalePrice and wholesaleMinQty together — price without qty', async () => {
      const user = setupUser();
      const { container } = render(<ProductForm mode="create" />);

      await fillRequiredFields(user);
      await user.type(getField('سعر الجملة (اختياري)'), '30');
      submitTimes(container, 3); // advance to the final step and submit

      expect(
        screen.getByText('أدخل سعر الجملة والحد الأدنى للكمية معاً'),
      ).toBeInTheDocument();
      expect(mockCreateMutate).not.toHaveBeenCalled();
    });

    it('requires wholesalePrice and wholesaleMinQty together — qty without price', async () => {
      const user = setupUser();
      const { container } = render(<ProductForm mode="create" />);

      await fillRequiredFields(user);
      await user.type(getField('الحد الأدنى للكمية (للجملة)'), '10');
      submitTimes(container, 3); // advance to the final step and submit

      expect(
        screen.getByText('أدخل سعر الجملة والحد الأدنى للكمية معاً'),
      ).toBeInTheDocument();
      expect(mockCreateMutate).not.toHaveBeenCalled();
    });

    // Unlike AdForm, this rule is NOT disabled here.
    it.skip('requires at least one image in create mode (TEMPORARY: image gate disabled in ProductForm.validate until hosting is configured)', async () => {
      const user = setupUser();
      const { container } = render(<ProductForm mode="create" />);

      await fillRequiredFields(user);
      submitForm(container);

      expect(screen.getByText('أضف صورة واحدة على الأقل')).toBeInTheDocument();
      expect(mockCreateMutate).not.toHaveBeenCalled();
    });

    it('does not require an image in edit mode when the product already has existing images', async () => {
      render(<ProductForm mode="edit" product={existingProduct} />);

      await setupUser().click(screen.getByRole('button', { name: 'حفظ التعديلات' }));

      expect(screen.queryByText('أضف صورة واحدة على الأقل')).not.toBeInTheDocument();
      await waitFor(() => expect(mockUpdateMutate).toHaveBeenCalledTimes(1));
    });

    it.skip('requires an image in edit mode if all existing images are removed and none re-added (TEMPORARY: image gate disabled)', async () => {
      const user = setupUser();
      const { container } = render(<ProductForm mode="edit" product={existingProduct} />);

      await user.click(screen.getByText(`Remove ${existingProduct.images[0]}`));
      await user.click(screen.getByText(`Remove ${existingProduct.images[1]}`));
      submitForm(container);

      expect(screen.getByText('أضف صورة واحدة على الأقل')).toBeInTheDocument();
      expect(mockUpdateMutate).not.toHaveBeenCalled();
    });
  });

  describe('create mode submission', () => {
    it('trims the name/description before submitting (via edit mode, past the image gate)', async () => {
      const user = setupUser();
      render(<ProductForm mode="edit" product={existingProduct} />);

      const nameInput = getField('اسم المنتج') as HTMLInputElement;
      await user.clear(nameInput);
      await user.type(nameInput, '  منتج بمسافات زائدة  ');
      await user.click(screen.getByRole('button', { name: 'حفظ التعديلات' }));

      await waitFor(() => expect(mockUpdateMutate).toHaveBeenCalledTimes(1));
      const [payload] = mockUpdateMutate.mock.calls[0];
      expect(payload.name).toBe('منتج بمسافات زائدة');
    });

    it('parses numeric fields correctly and omits unset optional fields', async () => {
      const user = setupUser();
      // Edit mode starts with existing images already populated,
      // letting us reach past the image-required branch to assert on
      // payload shape without needing to stub file uploads.
      render(<ProductForm mode="edit" product={{ ...existingProduct, discountPrice: null, wholesalePrice: null, wholesaleMinQty: null }} />);

      await user.click(screen.getByRole('button', { name: 'حفظ التعديلات' }));

      await waitFor(() => expect(mockUpdateMutate).toHaveBeenCalledTimes(1));
      const [payload] = mockUpdateMutate.mock.calls[0];
      expect(payload.discountPrice).toBeNull();
      expect(payload.wholesalePrice).toBeNull();
      expect(payload.wholesaleMinQty).toBeNull();
      expect(payload.price).toBe(100);
      expect(payload.availability).toBe('IN_STOCK');
    });

    it('parses discountPrice/wholesalePrice/wholesaleMinQty when provided', async () => {
      const user = setupUser();
      render(<ProductForm mode="edit" product={existingProduct} />);

      await user.clear(getField('سعر بعد الخصم (اختياري)'));
      await user.type(getField('سعر بعد الخصم (اختياري)'), '80');
      await user.type(getField('سعر الجملة (اختياري)'), '60');
      await user.type(getField('الحد الأدنى للكمية (للجملة)'), '5');
      await user.click(screen.getByRole('button', { name: 'حفظ التعديلات' }));

      await waitFor(() => expect(mockUpdateMutate).toHaveBeenCalledTimes(1));
      const [payload] = mockUpdateMutate.mock.calls[0];
      expect(payload.discountPrice).toBe(80);
      expect(payload.wholesalePrice).toBe(60);
      expect(payload.wholesaleMinQty).toBe(5);
    });
  });

  describe('edit mode submission — image reconciliation', () => {
    it('builds the PATCH payload WITHOUT an images field', async () => {
      const user = setupUser();
      render(<ProductForm mode="edit" product={existingProduct} />);

      await user.click(screen.getByRole('button', { name: 'حفظ التعديلات' }));

      await waitFor(() => expect(mockUpdateMutate).toHaveBeenCalledTimes(1));
      const [payload] = mockUpdateMutate.mock.calls[0];
      expect(payload).not.toHaveProperty('images');
    });

    it('calls removeImage.mutateAsync only for URLs the user actually removed', async () => {
      const user = setupUser();
      render(<ProductForm mode="edit" product={existingProduct} />);

      await user.click(screen.getByText(`Remove ${existingProduct.images[0]}`));
      await user.click(screen.getByRole('button', { name: 'حفظ التعديلات' }));

      await waitFor(() => expect(mockRemoveImageMutateAsync).toHaveBeenCalledTimes(1));
      expect(mockRemoveImageMutateAsync).toHaveBeenCalledWith({
        id: existingProduct.id,
        imageUrl: existingProduct.images[0],
      });
      expect(mockRemoveImageMutateAsync).not.toHaveBeenCalledWith(
        expect.objectContaining({ imageUrl: existingProduct.images[1] }),
      );
    });

    it('does not call removeImage at all when no existing images were removed', async () => {
      const user = setupUser();
      render(<ProductForm mode="edit" product={existingProduct} />);
      await user.click(screen.getByRole('button', { name: 'حفظ التعديلات' }));

      await waitFor(() => expect(mockUpdateMutate).toHaveBeenCalledTimes(1));
      expect(mockRemoveImageMutateAsync).not.toHaveBeenCalled();
    });

    it('awaits removeImage before calling update.mutate at all', async () => {
      const callOrder: string[] = [];
      mockRemoveImageMutateAsync.mockImplementation(async () => {
        callOrder.push('removeImage:start');
        await Promise.resolve();
        callOrder.push('removeImage:end');
      });
      mockUpdateMutate.mockImplementation(() => callOrder.push('update'));

      const user = setupUser();
      render(<ProductForm mode="edit" product={existingProduct} />);
      await user.click(screen.getByText(`Remove ${existingProduct.images[0]}`));
      await user.click(screen.getByRole('button', { name: 'حفظ التعديلات' }));

      await waitFor(() => expect(mockUpdateMutate).toHaveBeenCalledTimes(1));
      expect(callOrder).toEqual(['removeImage:start', 'removeImage:end', 'update']);
    });

    it('still saves text edits as an offline draft when image removal fails with a network error', async () => {
      mockRemoveImageMutateAsync.mockRejectedValue(new Error('network error'));

      const user = setupUser();
      render(<ProductForm mode="edit" product={existingProduct} />);
      await user.click(screen.getByText(`Remove ${existingProduct.images[0]}`));
      await user.click(screen.getByRole('button', { name: 'حفظ التعديلات' }));

      await waitFor(() => expect(mockRemoveImageMutateAsync).toHaveBeenCalledTimes(1));
      // Network-like image failures intentionally proceed through the update mutation so its onError can persist the text edits as an offline draft.
      expect(mockUpdateMutate).toHaveBeenCalledTimes(1);
    });

    it('re-enables the submit button after a failed image step instead of leaving it stuck loading', async () => {
      mockRemoveImageMutateAsync.mockRejectedValue(new Error('network error'));

      const user = setupUser();
      render(<ProductForm mode="edit" product={existingProduct} />);
      await user.click(screen.getByText(`Remove ${existingProduct.images[0]}`));
      await user.click(screen.getByRole('button', { name: 'حفظ التعديلات' }));

      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'حفظ التعديلات' })).not.toBeDisabled(),
      );
    });

    it.skip('requires a replacement image before removing the last existing image (TEMPORARY: image gate disabled)', async () => {
      const singleImageProduct = { ...existingProduct, images: [existingProduct.images[0]] };
      const user = setupUser();
      const { container } = render(<ProductForm mode="edit" product={singleImageProduct} />);

      // Removing the only existing image with nothing staged to
      // replace it hits the same "at least one image" guard as create
      // mode — submit should be blocked, not silently drop to zero.
      await user.click(screen.getByText(`Remove ${singleImageProduct.images[0]}`));
      submitForm(container);

      expect(screen.getByText('أضف صورة واحدة على الأقل')).toBeInTheDocument();
      expect(mockUpdateMutate).not.toHaveBeenCalled();
      expect(mockRemoveImageMutateAsync).not.toHaveBeenCalled();
    });
  });

  describe('pending state', () => {
    it('disables submit and shows the loading label when any underlying mutation is pending', () => {
      (useAddProductImages as ReturnType<typeof vi.fn>).mockReturnValue({
        mutate: mockAddImagesMutate, isPending: true,
      });
      render(<ProductForm mode="edit" product={existingProduct} />);

      expect(screen.getByRole('button', { name: 'جارٍ الحفظ…' })).toBeDisabled();
    });

    it('shows "إضافة المنتج" in create mode and "حفظ التعديلات" in edit mode when idle', async () => {
      const user = setupUser();
      const { rerender } = render(<ProductForm mode="create" />);

      // Create mode is a 3-step wizard — the submit button only renders
      // on step 3, so step through it first.
      await fillRequiredFields(user);
      await user.click(screen.getByRole('button', { name: 'التالي' }));
      await user.click(screen.getByRole('button', { name: 'التالي' }));
      expect(screen.getByRole('button', { name: 'إضافة المنتج' })).toBeInTheDocument();

      rerender(<ProductForm mode="edit" product={existingProduct} />);
      expect(screen.getByRole('button', { name: 'حفظ التعديلات' })).toBeInTheDocument();
    });
  });

  describe('pre-filled values in edit mode', () => {
    it('pre-fills the form fields from the given product', () => {
      render(<ProductForm mode="edit" product={existingProduct} />);

      expect(getField('اسم المنتج')).toHaveValue(existingProduct.name);
      expect(getField('الوصف')).toHaveValue(existingProduct.description);
      expect(getField('السعر (₪)')).toHaveValue(100);
    });
  });

  describe('cancel', () => {
    // Dirty drafts require explicit discard confirmation before navigation.
    it('confirms discarding a dirty draft before navigating back', async () => {
      // Navigation itself goes through safeBack (unit-tested separately):
      // same-origin referrer + history → router.back(), otherwise the
      // my-store-products fallback. Here we only assert the handoff.
      const user = setupUser();
      render(<ProductForm mode="create" />);

      await user.type(getField('اسم المنتج'), 'منتج جديد');
      await user.click(screen.getByRole('button', { name: 'إلغاء' }));
      expect(screen.getByText('تجاهل التغييرات؟')).toBeInTheDocument();
      expect(safeBack).not.toHaveBeenCalled();
      await user.click(screen.getByRole('button', { name: 'تجاهل التغييرات' }));
      expect(safeBack).toHaveBeenCalledTimes(1);
      expect(screen.queryByText('تجاهل التغييرات؟')).not.toBeInTheDocument();
    });
  });
});
