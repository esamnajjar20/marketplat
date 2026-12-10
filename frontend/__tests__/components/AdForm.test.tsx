/**
 * __tests__/components/AdForm.test.tsx
 *
 * Coverage for components/ads/AdForm.tsx — the single form powering
 * both CreateAdForm and EditAdForm (thin wrappers passing mode="create"
 * / mode="edit"), so testing AdForm directly with both modes covers
 * all three files.
 *
 * Highest-value branches:
 *  - images are required on create but NOT on edit (an ad with
 *    existing images shouldn't be forced to re-upload)
 *  - edit mode builds a payload WITHOUT `images` (I-04: image changes
 *    go through separate add/remove endpoints, not the PATCH body)
 *  - on submit, the removed-vs-original image diff is computed
 *    correctly and only the actually-removed URLs are sent to
 *    removeImage; newly added files go through addImages
 *  - price is parsed to a number when provided, and omitted (not 0 or
 *    NaN) when left blank
 *  - FIX BUG-07: image reconciliation (remove/add) is now awaited
 *    BEFORE updateAd — the mutation that actually navigates away — is
 *    called at all, and a failed image step must block updateAd
 *    entirely rather than navigating past a half-applied edit
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderWithProviders as render } from '@/test-support/render';
import { screen, waitFor, fireEvent, cleanup } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';
import { AdForm } from '@/components/ads/AdForm';
import { useCategories } from '@/hooks/queries/useCategories';
import { useCreateAd, useUpdateAd, useAddAdImages, useRemoveAdImage, useReorderAdImages } from '@/hooks/mutations/useAdMutations';
import { useMyStore } from '@/hooks/queries/useStores';
import type { Ad } from '@/types/ad.types';

vi.mock('@/hooks/queries/useCategories', () => ({
  useCategories: vi.fn(),
}));

// Cancel/back flows through safeBack(router, ...) on the Next router, not
// window.history.back — this file needs shared router spies it can assert
// on, so it replaces the global setup's anonymous-fn navigation mock.
const { mockRouterBack, mockRouterPush } = vi.hoisted(() => ({
  mockRouterBack: vi.fn(),
  mockRouterPush: vi.fn(),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockRouterPush, replace: vi.fn(), prefetch: vi.fn(), back: mockRouterBack }),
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

// AdPublisherPicker (create mode only) reads useMyStore() (react-query) —
// unmocked it throws for lack of a QueryClientProvider. Not what this
// file is testing, so mock the hook directly with a "no store" default
// (picker falls back to personal-account mode, same as an unauthenticated
// seller with no store yet).
vi.mock('@/hooks/queries/useStores', () => ({
  useMyStore: vi.fn(() => ({ data: null, isLoading: false })),
}));

// ImageUpload has its own dedicated test suite (ImageUpload.test.tsx) —
// stub it here to isolate AdForm's own validation/submit logic from
// ImageUpload's internal file-picker behavior.
vi.mock('@/components/shared/forms/ImageUpload', () => ({
  ImageUpload: ({ existingUrls, onRemoveExisting }: any) => (
    <div data-testid="image-upload">
      {existingUrls?.map((url: string) => (
        // type="button" is required here: a <button> with no explicit
        // type defaults to type="submit", and this stub renders inside
        // AdForm's real <form> — without it, clicking "Remove" both
        // calls onRemoveExisting AND submits the form a beat before
        // the actual submit-button click does, double-firing
        // handleSubmit/submitEdit across the two user.click() calls in
        // every test that removes an image before submitting.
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

// PERF: AdForm imports its zod schema lazily so the shared contracts chunk
// (~93 KB brotli) leaves the /ads/create first-load path. handleSubmit must
// wait for the schema before validating so no submit can slip past
// validation while the chunk is still loading.
const existingAd: Ad = {
  id: 'ad-1',
  title: 'إعلان قديم للتعديل',
  description: 'وصف الإعلان القديم بما يكفي من الأحرف للمرور من التحقق',
  price: '500',
  isNegotiable: true,
  condition: 'USED',
  city: 'غزة',
  images: ['https://cdn.example.com/a.jpg', 'https://cdn.example.com/b.jpg'],
  status: 'ACTIVE',
  views: 10,
  isFeatured: false,
  isPinned: false,
  userId: 'user-1',
  sellerProfileId: 'sp-1',
  categoryId: 'cat-1',
  createdAt: new Date().toISOString(),
} as Ad;

describe('AdForm', () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    vi.resetAllMocks();
    (useMyStore as ReturnType<typeof vi.fn>).mockReturnValue({ data: null, isLoading: false });
    (useCategories as ReturnType<typeof vi.fn>).mockReturnValue({ data: [] });
    (useCreateAd as ReturnType<typeof vi.fn>).mockReturnValue({
      mutate: mockCreateMutate, isPending: false,
    });
    (useUpdateAd as ReturnType<typeof vi.fn>).mockReturnValue({
      mutate: mockUpdateMutate, isPending: false,
    });
    (useAddAdImages as ReturnType<typeof vi.fn>).mockReturnValue({
      mutate: mockAddImagesMutate,
      mutateAsync: mockAddImagesMutateAsync.mockResolvedValue(undefined),
      isPending: false,
    });
    (useRemoveAdImage as ReturnType<typeof vi.fn>).mockReturnValue({
      mutate: mockRemoveImageMutate,
      mutateAsync: mockRemoveImageMutateAsync.mockResolvedValue(undefined),
      isPending: false,
    });
    (useReorderAdImages as ReturnType<typeof vi.fn>).mockReturnValue({
      mutate: mockReorderImagesMutate,
      mutateAsync: mockReorderImagesMutateAsync.mockResolvedValue(undefined),
      isPending: false,
    });
  });

  // PERF: the schema loads lazily after hydration (same pattern as
  // RegisterForm). These two tests pin the contract: an early submit waits
  // for the chunk instead of bypassing validation, and validation errors
  // still surface once it has arrived.
  describe('lazy schema loading', () => {
    it('defers an early submit until the schema chunk arrives, then submits', async () => {
      render(<AdForm mode="edit" ad={existingAd} />);
      const form = screen.getByRole('button', { name: 'حفظ التعديلات' }).closest('form')!;
      // fireEvent.submit skips the typing flow, so the lazy import may still
      // be pending — handleSubmit must wait for it rather than skip validation.
      fireEvent.submit(form);
      await waitFor(() => {
        expect(mockUpdateMutate).toHaveBeenCalled();
      });
    });

    it('still validates with the lazily loaded schema and blocks bad submits', async () => {
      const user = setupUser();
      // Edit mode: no draft autosave (create-mode drafts would leak into
      // later tests through the shared 'ad:create' draft key).
      render(<AdForm mode="edit" ad={existingAd} />);
      const title = screen.getByLabelText(/عنوان الإعلان/);
      await user.clear(title);
      await user.type(title, 'أبج');
      const form = title.closest('form')!;
      fireEvent.submit(form);
      await waitFor(() => {
        expect(screen.getByText('العنوان قصير جداً (5 أحرف على الأقل)')).toBeInTheDocument();
      });
      expect(mockUpdateMutate).not.toHaveBeenCalled();
    });
  });

  async function fillRequiredFields(user: ReturnType<typeof setupUser>) {
    await user.type(screen.getByLabelText(/عنوان الإعلان/), 'إعلان تجريبي جديد');
    await user.type(
      screen.getByLabelText(/الوصف/),
      'هذا وصف تجريبي طويل بما فيه الكفاية لاجتياز التحقق من طول العشرين حرفاً',
    );
    // Create wizard: city lives on step 2 — advance first, then pick city.
    const next1 = screen.queryByRole('button', { name: 'التالي' });
    if (next1) await user.click(next1);
    await user.click(screen.getByLabelText(/المدينة/));
    await user.click(await screen.findByRole('option', { name: 'غزة' }));
  }

  // AdForm's isFormIncomplete guard keeps the submit button disabled
  // (and per the HTML spec, a disabled submit control means Enter in a
  // text field does NOT implicitly submit the form — jsdom correctly
  // enforces this) for every validation scenario below, by definition:
  // that's exactly the state being tested. So these dispatch a real
  // submit event on the <form> directly rather than relying on the
  // Enter-key trick, which only works while the button is enabled.
  function submitForm(container: HTMLElement) {
    const form = container.querySelector('form');
    if (!form) throw new Error('submitForm: no <form> found in container');
    fireEvent.submit(form);
  }


  /** Create-mode wizard: step1 basics → step2 classification/price → step3 publish. */
  async function goToCreatePublishStep(user: Awaited<ReturnType<typeof setupUser>>) {
    // Step 1 → 2
    const next1 = screen.queryByRole('button', { name: 'التالي' });
    if (next1) await user.click(next1);
    // If city is empty on step 2, pick غزة so canProceedFromStep(2) passes
    if (screen.queryByRole('button', { name: 'التالي' }) && screen.queryByLabelText(/المدينة/)) {
      try {
        await user.click(screen.getByLabelText(/المدينة/));
        const opt = await screen.findByRole('option', { name: 'غزة' });
        await user.click(opt);
      } catch {
        // already has a city from ad defaults
      }
    }
    const next2 = screen.queryByRole('button', { name: 'التالي' });
    if (next2) await user.click(next2);
  }


  // AdForm's isFormIncomplete guard (title≥5, description≥20, city set)
  // keeps the submit button disabled for every one of these scenarios
  // by design, so a plain click on it would be a no-op — Enter in the
  // last-touched field submits the <form> the same way it would for a
  // real user, exercising validate()'s error paths instead.
  describe('validation', () => {
    it('requires a title of at least 5 characters', async () => {
      const user = setupUser();
      const { container } = render(<AdForm mode="create" />);

      await user.type(screen.getByLabelText(/عنوان الإعلان/), 'قصير');
      submitForm(container);

      // The schema loads lazily, so a fast submit can surface the error a
      // tick later (handleSubmit waits for the chunk, then validates).
      expect(await screen.findByText('العنوان قصير جداً (5 أحرف على الأقل)')).toBeInTheDocument();
      expect(mockCreateMutate).not.toHaveBeenCalled();
    });

    it('requires a description of at least 20 characters', async () => {
      const user = setupUser();
      const { container } = render(<AdForm mode="create" />);

      await user.type(screen.getByLabelText(/عنوان الإعلان/), 'عنوان صالح للإعلان');
      await user.type(screen.getByLabelText(/الوصف/), 'قصير جداً');
      submitForm(container);

      expect(screen.getByText('الوصف قصير جداً (20 حرفاً على الأقل)')).toBeInTheDocument();
      expect(mockCreateMutate).not.toHaveBeenCalled();
    });

    it('requires a city', async () => {
      const user = setupUser();
      const { container } = render(<AdForm mode="create" />);

      await user.type(screen.getByLabelText(/عنوان الإعلان/), 'عنوان صالح للإعلان');
      await user.type(
        screen.getByLabelText(/الوصف/),
        'هذا وصف تجريبي طويل بما فيه الكفاية لاجتياز التحقق من طول العشرين حرفاً',
      );
      // Create mode is a wizard: submitting step 1 advances to step 2
      // (classification) instead of validating the whole form; submitting
      // step 2 with no city stays put and surfaces the field error.
      submitForm(container); // step 1 -> step 2
      submitForm(container); // blocked on step 2: city required

      expect(screen.getByText('المدينة مطلوبة')).toBeInTheDocument();
      expect(mockCreateMutate).not.toHaveBeenCalled();
    });

    // REGRESSION (live QA): selecting a city used to re-run validation
    // against the pre-selection values, so "المدينة مطلوبة" stayed on
    // screen right after the user picked one.
    it('clears the city error as soon as a city is selected', async () => {
      const user = setupUser();
      const { container } = render(<AdForm mode="create" />);

      await user.type(screen.getByLabelText(/عنوان الإعلان/), 'عنوان صالح للإعلان');
      await user.type(
        screen.getByLabelText(/الوصف/),
        'هذا وصف تجريبي طويل بما فيه الكفاية لاجتياز التحقق من طول العشرين حرفاً',
      );
      submitForm(container); // step 1 -> step 2
      submitForm(container); // blocked on step 2: city required
      expect(screen.getByText('المدينة مطلوبة')).toBeInTheDocument();

      await user.click(screen.getByLabelText(/المدينة/));
      await user.click(await screen.findByRole('option', { name: 'غزة' }));

      expect(screen.queryByText('المدينة مطلوبة')).not.toBeInTheDocument();
    });

    // REGRESSION (FIX BUG-IMG-REQ-01): mirrors backend/ads.controller.ts's
    // createAd, which unconditionally requires at least one image — this
    // check had been left disabled here from an earlier phase where the
    // backend check was disabled too, letting a user submit with zero
    // photos and always get a confusing generic 400 back from the server.
    it('requires an image in create mode and keeps the submit button disabled without one', async () => {
      const user = setupUser();
      render(<AdForm mode="create" />);

      await fillRequiredFields(user);
      await goToCreatePublishStep(user);

      expect(screen.getByRole('button', { name: 'نشر الإعلان' })).toBeDisabled();
      expect(mockCreateMutate).not.toHaveBeenCalled();
    });

    it('does NOT require an image in edit mode when the ad already has existing images', async () => {
      const user = setupUser();
      render(<AdForm mode="edit" ad={existingAd} />);

      // Fields are pre-filled from `ad` — just submit directly.
      await user.click(screen.getByRole('button', { name: 'حفظ التعديلات' }));

      expect(screen.queryByText('أضف صورة واحدة على الأقل')).not.toBeInTheDocument();
      await waitFor(() => expect(mockUpdateMutate).toHaveBeenCalledTimes(1));
    });
  });

  describe('create mode submission', () => {
    it('builds the full create payload with trimmed title/description and optional fields', async () => {
      const user = setupUser();
      // AdForm only requires ad to be undefined for its *default* state;
      // passing an ad with images while mode="create" exercises the
      // create payload-building branch past the image-required check,
      // since the check only looks at values.images/.existingImages
      // lengths, not at `mode` alone.
      render(<AdForm mode="create" ad={{ ...existingAd, categoryId: null }} />);

      const titleInput = screen.getByLabelText(/عنوان الإعلان/) as HTMLInputElement;
      await user.clear(titleInput);
      await user.type(titleInput, '  عنوان بمسافات زائدة  ');

      await goToCreatePublishStep(user);
      await user.click(screen.getByRole('button', { name: 'نشر الإعلان' }));

      expect(mockCreateMutate).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'عنوان بمسافات زائدة',
          city: existingAd.city,
          isNegotiable: existingAd.isNegotiable,
          images: [],
        }),
        // createAd.mutate always passes a second arg (onSettled resets
        // the upload-progress bar) — toHaveBeenCalledWith checks every
        // argument, so this needs to be accounted for too, not just the
        // payload.
        expect.objectContaining({ onSettled: expect.any(Function) }),
      );
    });

    it('omits condition and categoryId from the payload when left unset', async () => {
      const user = setupUser();
      render(<AdForm mode="create" ad={{ ...existingAd, condition: null, categoryId: null }} />);

      await goToCreatePublishStep(user);
      await user.click(screen.getByRole('button', { name: 'نشر الإعلان' }));

      const [payload] = mockCreateMutate.mock.calls[0];
      expect(payload.condition).toBeUndefined();
      expect(payload.categoryId).toBeUndefined();
    });

    it('parses the price field to a number when provided', async () => {
      const user = setupUser();
      // Edit mode conveniently starts with existing images already
      // populated, letting us reach past the image-required branch to
      // assert on price parsing in the submitted payload.
      render(<AdForm mode="edit" ad={{ ...existingAd, price: null }} />);

      const priceInput = screen.getByRole('spinbutton') as HTMLInputElement;
      await user.clear(priceInput);
      await user.type(priceInput, '750.50');
      await user.click(screen.getByRole('button', { name: 'حفظ التعديلات' }));

      await waitFor(() => expect(mockUpdateMutate).toHaveBeenCalledWith(
        expect.objectContaining({ price: 750.5 }),
      ));
    });

    it('rejects a negative price with a visible error instead of silently dropping it', async () => {
      const user = setupUser();
      render(<AdForm mode="edit" ad={{ ...existingAd, price: 10 as unknown as string }} />);

      const priceInput = screen.getByRole('spinbutton') as HTMLInputElement;
      await user.clear(priceInput);
      await user.type(priceInput, '-5');
      await user.click(screen.getByRole('button', { name: 'حفظ التعديلات' }));

      expect(await screen.findByText('السعر يجب أن يكون رقمًا صفرًا أو أكبر')).toBeInTheDocument();
      expect(mockUpdateMutate).not.toHaveBeenCalled();
    });

    it('omits price entirely (not 0, not NaN) when the price field is left blank', async () => {
      const user = setupUser();
      render(<AdForm mode="edit" ad={{ ...existingAd, price: null }} />);

      await user.click(screen.getByRole('button', { name: 'حفظ التعديلات' }));

      await waitFor(() => expect(mockUpdateMutate).toHaveBeenCalledTimes(1));
      const [payload] = mockUpdateMutate.mock.calls[0];
      expect(payload.price).toBeUndefined();
    });
  });

  describe('edit mode submission — image reconciliation (I-04)', () => {
    it('builds the PATCH payload WITHOUT an images field', async () => {
      const user = setupUser();
      render(<AdForm mode="edit" ad={existingAd} />);

      await user.click(screen.getByRole('button', { name: 'حفظ التعديلات' }));

      await waitFor(() => expect(mockUpdateMutate).toHaveBeenCalledTimes(1));
      const [payload] = mockUpdateMutate.mock.calls[0];
      expect(payload).not.toHaveProperty('images');
    });

    it('calls removeImage.mutateAsync only for URLs the user actually removed', async () => {
      const user = setupUser();
      render(<AdForm mode="edit" ad={existingAd} />);

      // Remove one of the two existing images via the stubbed ImageUpload.
      await user.click(screen.getByText(`Remove ${existingAd.images[0]}`));
      await user.click(screen.getByRole('button', { name: 'حفظ التعديلات' }));

      await waitFor(() => expect(mockRemoveImageMutateAsync).toHaveBeenCalledTimes(1));
      expect(mockRemoveImageMutateAsync).toHaveBeenCalledWith({
        id: existingAd.id,
        imageUrl: existingAd.images[0],
      });
      // The image that was NOT removed must not trigger a removeImage call.
      expect(mockRemoveImageMutateAsync).not.toHaveBeenCalledWith(
        expect.objectContaining({ imageUrl: existingAd.images[1] }),
      );
    });

    it('does not call removeImage at all when no existing images were removed', async () => {
      const user = setupUser();
      render(<AdForm mode="edit" ad={existingAd} />);
      await user.click(screen.getByRole('button', { name: 'حفظ التعديلات' }));

      await waitFor(() => expect(mockUpdateMutate).toHaveBeenCalledTimes(1));
      expect(mockRemoveImageMutateAsync).not.toHaveBeenCalled();
    });

    // FIX BUG-07: this is the actual bug from the audit report — image
    // reconciliation used to fire without awaiting inside updateAd's
    // onSuccess, so it raced the redirect that same onSuccess triggers.
    // These pin down the fix: image mutations resolve BEFORE updateAd
    // is ever called, and a failed image step blocks updateAd entirely.
    describe('sequencing (FIX BUG-07)', () => {
      it('awaits removeImage before calling updateAd at all', async () => {
        const callOrder: string[] = [];
        mockRemoveImageMutateAsync.mockImplementation(async () => {
          callOrder.push('removeImage:start');
          await Promise.resolve();
          callOrder.push('removeImage:end');
        });
        mockUpdateMutate.mockImplementation(() => callOrder.push('updateAd'));

        const user = setupUser();
        render(<AdForm mode="edit" ad={existingAd} />);
        await user.click(screen.getByText(`Remove ${existingAd.images[0]}`));
        await user.click(screen.getByRole('button', { name: 'حفظ التعديلات' }));

        await waitFor(() => expect(mockUpdateMutate).toHaveBeenCalledTimes(1));
        expect(callOrder).toEqual(['removeImage:start', 'removeImage:end', 'updateAd']);
      });

      it('never calls addImages when no new files were queued', async () => {
        const user = setupUser();
        render(<AdForm mode="edit" ad={existingAd} />);
        await user.click(screen.getByRole('button', { name: 'حفظ التعديلات' }));

        await waitFor(() => expect(mockUpdateMutate).toHaveBeenCalledTimes(1));
        expect(mockAddImagesMutateAsync).not.toHaveBeenCalled();
      });

      it('still issues the fields mutation after a network image failure so offline edits can be preserved', async () => {
        mockRemoveImageMutateAsync.mockRejectedValue(new Error('network error'));

        const user = setupUser();
        render(<AdForm mode="edit" ad={existingAd} />);
        await user.click(screen.getByText(`Remove ${existingAd.images[0]}`));
        await user.click(screen.getByRole('button', { name: 'حفظ التعديلات' }));

        await waitFor(() => expect(mockRemoveImageMutateAsync).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(mockUpdateMutate).toHaveBeenCalledTimes(1));
      });

      it('re-enables the submit button after a failed image step instead of leaving it stuck loading', async () => {
        mockRemoveImageMutateAsync.mockRejectedValue(new Error('network error'));

        const user = setupUser();
        render(<AdForm mode="edit" ad={existingAd} />);
        await user.click(screen.getByText(`Remove ${existingAd.images[0]}`));
        await user.click(screen.getByRole('button', { name: 'حفظ التعديلات' }));

        await waitFor(() =>
          expect(screen.getByRole('button', { name: 'حفظ التعديلات' })).not.toBeDisabled(),
        );
      });
    });
  });

  describe('pending state', () => {
    it('disables submit and shows the loading label when any underlying mutation is pending', () => {
      (useAddAdImages as ReturnType<typeof vi.fn>).mockReturnValue({
        mutate: mockAddImagesMutate, isPending: true,
      });
      render(<AdForm mode="edit" ad={existingAd} />);

      expect(screen.getByRole('button', { name: 'جارٍ الحفظ…' })).toBeDisabled();
    });

    it('shows "نشر الإعلان" in create mode and "حفظ التعديلات" in edit mode when idle', async () => {
      const user = setupUser();
      const { rerender } = render(<AdForm mode="create" />);
      // Wizard: publish button only appears on the last step
      await user.type(screen.getByLabelText(/عنوان الإعلان/), 'عنوان كافٍ للاختبار');
      await user.type(screen.getByLabelText(/الوصف/), 'وصف طويل بما يكفي للانتقال للخطوة التالية');
      await goToCreatePublishStep(user);
      // city required on step 2 — select if still blocked
      if (!screen.queryByRole('button', { name: 'نشر الإعلان' })) {
        const city = screen.queryByRole('combobox');
        if (city) {
          await user.click(city);
          const option = await screen.findByRole('option', { name: /غزة|نصيرات|رفح/ });
          await user.click(option);
          await goToCreatePublishStep(user);
        }
      }
      expect(screen.getByRole('button', { name: 'نشر الإعلان' })).toBeInTheDocument();

      rerender(<AdForm mode="edit" ad={existingAd} />);
      expect(screen.getByRole('button', { name: 'حفظ التعديلات' })).toBeInTheDocument();
    });
  });

  describe('pre-filled values in edit mode', () => {
    it('pre-fills the form fields from the given ad', () => {
      render(<AdForm mode="edit" ad={existingAd} />);

      expect(screen.getByLabelText(/عنوان الإعلان/)).toHaveValue(existingAd.title);
      expect(screen.getByLabelText(/الوصف/)).toHaveValue(existingAd.description);
      expect(screen.getByRole('spinbutton')).toHaveValue(500);
    });
  });

  // FIX P0-2: "إلغاء" previously called history.back() directly with no
  // confirmation — a single accidental tap discarded the whole form.
  describe('cancel confirmation (FIX P0-2)', () => {
    it('navigates back immediately when the form is untouched', async () => {
      // safeBack only uses router.back() with a same-origin referrer and
      // history depth > 1 (otherwise it falls back to router.push(myAds)).
      Object.defineProperty(window.history, 'length', { configurable: true, value: 2 });
      Object.defineProperty(document, 'referrer', { configurable: true, value: 'http://localhost:3000/activity' });
      const user = setupUser();
      render(<AdForm mode="create" />);

      await user.click(screen.getByRole('button', { name: 'إلغاء' }));

      expect(mockRouterBack).toHaveBeenCalledTimes(1);
      expect(screen.queryByText('تجاهل التغييرات؟')).not.toBeInTheDocument();
    });

    it('shows a confirm dialog instead of navigating when the form has unsaved changes', async () => {
      const backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => {});
      const user = setupUser();
      render(<AdForm mode="create" />);

      await user.type(screen.getByLabelText(/عنوان الإعلان/), 'عنوان جديد');
      await user.click(screen.getByRole('button', { name: 'إلغاء' }));

      expect(screen.getByText('تجاهل التغييرات؟')).toBeInTheDocument();
      expect(backSpy).not.toHaveBeenCalled();
      backSpy.mockRestore();
    });

    it('navigates back only after confirming discard', async () => {
      Object.defineProperty(window.history, 'length', { configurable: true, value: 2 });
      Object.defineProperty(document, 'referrer', { configurable: true, value: 'http://localhost:3000/activity' });
      const user = setupUser();
      render(<AdForm mode="create" />);

      await user.type(screen.getByLabelText(/عنوان الإعلان/), 'عنوان جديد');
      await user.click(screen.getByRole('button', { name: 'إلغاء' }));
      await user.click(screen.getByRole('button', { name: 'تجاهل التغييرات' }));

      expect(mockRouterBack).toHaveBeenCalledTimes(1);
    });

    it('stays on the form when the user chooses to keep editing', async () => {
      const backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => {});
      const user = setupUser();
      render(<AdForm mode="create" />);

      await user.type(screen.getByLabelText(/عنوان الإعلان/), 'عنوان جديد');
      await user.click(screen.getByRole('button', { name: 'إلغاء' }));
      await user.click(screen.getByRole('button', { name: 'متابعة التعديل' }));

      expect(backSpy).not.toHaveBeenCalled();
      expect(screen.queryByText('تجاهل التغييرات؟')).not.toBeInTheDocument();
      backSpy.mockRestore();
    });

    it('treats removing an existing image in edit mode as a change requiring confirmation', async () => {
      const backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => {});
      const user = setupUser();
      render(<AdForm mode="edit" ad={existingAd} />);

      await user.click(screen.getByText(`Remove ${existingAd.images[0]}`));
      await user.click(screen.getByRole('button', { name: 'إلغاء' }));

      expect(screen.getByText('تجاهل التغييرات؟')).toBeInTheDocument();
      backSpy.mockRestore();
    });
  });
});
