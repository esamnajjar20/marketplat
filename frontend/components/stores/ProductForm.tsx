'use client';

import { signalNavigationStart } from '@/components/shared/NavigationProgress';
import { safeBack } from '@/lib/navigation';

import { useCallback, useRef, useState, useEffect } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { Button } from '@/components/shared/ui/Button';
import { ConfirmDialog } from '@/components/shared/feedback/ConfirmDialog';
import { Input } from '@/components/shared/ui/Input';
import { FormField } from '@/components/shared/forms/FormField';
import { FormSteps } from '@/components/shared/forms/FormSteps';
import { ImageUpload } from '@/components/shared/forms/ImageUpload';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/shared/ui/Select';
import { useProductCategories } from '@/hooks/queries/useProductCategories';
import { useMyStore } from '@/hooks/queries/useStores';
import { useStoreTypeFields, useStoreTypes } from '@/hooks/queries/useStoreTypes';
import { useFormDraft, readFormDraft } from '@/hooks/useFormDraft';
import { useFormDraftAttachments } from '@/hooks/useFormDraftAttachments';
import { useUnsavedChangesWarning } from '@/hooks/useUnsavedChangesWarning';
import { FormDraftStatus } from '@/components/shared/forms/FormDraftStatus';
import { PublishMutationErrorNotice } from '@/components/shared/forms/PublishMutationErrorNotice';
import { getAdDraft } from '@/lib/offlineAdDrafts';
import {
  setActiveOfflineDraftId,
  productFieldsFromDraftPayload,
} from '@/lib/offlineDraftResume';
import {
  useCreateProduct,
  useUpdateProduct,
  useAddProductImages,
  useRemoveProductImage,
  useReorderProductImages,
} from '@/hooks/mutations/useProductMutations';
import { parseApiError } from '@/lib/errorParser';
import { isNetworkLikeFailure } from '@/lib/isNetworkLikeFailure';
import { reconcileImages } from '@/lib/reconcileImages';
import { MAX_IMAGES, ROUTES } from '@/lib/constants';
import { CheckCircle2 } from 'lucide-react';
import { CreateFormLayout } from '@/components/shared/forms/CreateFormLayout';
import { toast } from 'sonner';
import { ProductFormPreview } from '@/components/stores/ProductFormPreview';
import type { Product, ProductAvailability, UpdateProductPayload, ProductFormValues } from '@/types/product.types';
import { getStoreTypeLabels, type StoreAttributes, type StoreTypeField } from '@/types/store.types';
import { DOMAIN_STATUS_LABELS } from '@marketplat/contracts/labels';
import { productComposerFieldsSchema } from '@marketplat/contracts';
import { focusFirstInvalid } from '@/lib/focusFirstInvalid';
import { prepareProductImageIntents, type PreparedImageIntents } from '@/api/direct-upload';
import { useAuthStore, selectUser, selectHasAccessToken } from '@/store/auth.store';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';

interface Props {
  mode: 'create' | 'edit';
  product?: Product & { storeTypeId?: string };
}

interface Errors {
  categoryId?: string;
  name?: string;
  description?: string;
  price?: string;
  discountPrice?: string;
  wholesalePrice?: string;
  costPrice?: string;
  stockQuantity?: string;
  images?: string;
  attributes?: string;
}

const AVAILABILITY_LABELS: Record<ProductAvailability, string> = DOMAIN_STATUS_LABELS.productAvailability;

// PHASE-OFFLINE-DRAFTS: نفس نمط AdForm.tsx's DraftValues بالضبط — كل
// شيء عدا images/existingImages (ملفات File حية غير قابلة لـ JSON، أو
// بيانات سيرفر بوضع التعديل لا داعي لمسودة عنها).
type ProductDraftValues = Omit<ProductFormValues, 'images' | 'existingImages'>;

function ProductTypeFieldInput({
  field,
  value,
  onChange,
  error,
}: {
  field: StoreTypeField;
  // FIX DYN-FIELD-UNDEF: field may be empty before first edit —
  // the parent stores optional attributes, so allow undefined here.
  value: StoreAttributes[string] | undefined;
  onChange: (value: StoreAttributes[string]) => void;
  error?: string;
}) {
  const id = `product-attribute-${field.key}`;
  if (field.type === 'BOOLEAN') {
    return (
      <div dir="rtl" className="rounded-lg border border-border/60 px-3 py-2.5 text-start">
      <label className="flex items-center gap-2 text-sm leading-6">
        <input id={id} type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} />
        <span>{field.labelAr}{field.required ? ' *' : ''}</span>
      </label>
      {error && <p className="mt-1 text-xs text-destructive" role="alert">{error}</p>}
      </div>
    );
  }
  if (field.type === 'SELECT') {
    return (
      <FormField label={field.labelAr} htmlFor={id} required={field.required} error={error}>
        <Select value={typeof value === 'string' ? value : ''} onValueChange={onChange}>
          <SelectTrigger dir="rtl" id={id}><SelectValue placeholder={`اختر ${field.labelAr}`} /></SelectTrigger>
          <SelectContent>{(field.options ?? []).map((option) => <SelectItem key={option.value} value={option.value}>{option.labelAr}</SelectItem>)}</SelectContent>
        </Select>
      </FormField>
    );
  }
  return (
    <FormField label={field.labelAr} htmlFor={id} required={field.required} error={error}>
      <Input
        dir={field.type === 'NUMBER' ? 'ltr' : 'rtl'}
        id={id}
        type={field.type === 'NUMBER' ? 'number' : 'text'}
        value={value === undefined ? '' : String(value)}
        onChange={(e) => onChange(field.type === 'NUMBER' ? (e.target.value === '' ? '' : Number(e.target.value)) : e.target.value)}
      />
    </FormField>
  );
}

export function ProductForm({ mode, product }: Props) {
  const { data: categories } = useProductCategories();
  const { data: myStore } = useMyStore();
  const storeTypeId = product?.storeTypeId ?? myStore?.storeTypeId;
  const isOtherStoreType = Boolean(product?.storeTypeId && product.storeTypeId !== myStore?.storeTypeId);
  const { data: storeTypes } = useStoreTypes({ enabled: isOtherStoreType });
  const storeType = isOtherStoreType ? storeTypes?.find((type) => type.id === storeTypeId) : myStore?.storeType;
  const { data: fetchedStoreTypeFields } = useStoreTypeFields(storeTypeId, {
    enabled: !storeType?.fields?.length && !!storeTypeId,
  });
  const productFields = (storeType?.fields?.length ? storeType.fields : fetchedStoreTypeFields ?? [])
    .filter((field) => field.scope === 'PRODUCT' && field.isActive !== false);
  const storeTypeLabels = getStoreTypeLabels(storeType);
  const availableCategories = (categories ?? []).filter((cat) => !cat.storeTypeId || cat.storeTypeId === storeTypeId);
  const hasCategories = availableCategories.length > 0;
  const searchParams = useSearchParams();
  const offlineDraftId = searchParams.get('draftId');
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const userId = useAuthStore(selectUser)?.id;
  const hasToken = useAuthStore(selectHasAccessToken);
  const isOnline = useOnlineStatus();
  const preparedIntents = useRef<PreparedImageIntents | undefined>(undefined);
  const consumeIntents = useCallback<PreparedImageIntents>((count) => preparedIntents.current?.(count), []);
  const create = useCreateProduct((p) => setUploadProgress(p), consumeIntents);
  const update = useUpdateProduct(product?.id ?? '');
  // Gap #3 fix: same pattern as AdForm — addImages/removeImage drive the
  // edit-mode image changes, awaited before the field-only PATCH fires.
  const addImages = useAddProductImages((p) => setUploadProgress(p));
  const removeImage = useRemoveProductImage();
  const reorderImages = useReorderProductImages();
  const [isSavingImages, setIsSavingImages] = useState(false);
  const isSubmittingRef = useRef(false);
  const isPending = create.isPending || update.isPending
    || addImages.isPending || removeImage.isPending || reorderImages.isPending || isSavingImages;

  // Snapshot of the product's images as they were when the form
  // mounted, so we can diff against values.existingImages on submit to
  // know which ones the user actually removed — same as AdForm's
  // originalImages (FIX I-04).
  const [originalImages] = useState<string[]>(() => product?.images ?? []);

  const [values, setValues] = useState<ProductFormValues>(() => {
    if (product) {
      return {
        categoryId: product.categoryId,
        name: product.name,
        description: product.description,
        price: product.price,
        discountPrice: product.discountPrice ?? '',
        wholesalePrice: product.wholesalePrice ?? '',
        costPrice: product.costPrice ?? '',
        wholesaleMinQty: product.wholesaleMinQty ? String(product.wholesaleMinQty) : '',
        availability: product.availability,
        stockQuantity: product.stockQuantity != null ? String(product.stockQuantity) : '',
        attributes: product.attributes ?? {},
        images: [],
        existingImages: product.images,
      };
    }
    const empty = {
      categoryId: '',
      name: '',
      description: '',
      price: '',
      discountPrice: '',
      wholesalePrice: '',
      costPrice: '',
      wholesaleMinQty: '',
      availability: 'IN_STOCK' as ProductAvailability,
      stockQuantity: '',
      attributes: {},
      images: [] as File[],
      existingImages: [] as string[],
    };
    if (offlineDraftId) return empty;
    return {
      ...empty,
      ...(readFormDraft<ProductDraftValues>('product:create') ?? {}),
      images: [],
      existingImages: [],
    };
  });
  const [errors, setErrors] = useState<Errors>({});
  const [serverErrors, setServerErrors] = useState<Record<string, string[]> | undefined>();

  // استئناف مسودة IndexedDB من مركز المزامنة (?draftId=)
  useEffect(() => {
    if (!offlineDraftId) return;
    let cancelled = false;
    void (async () => {
      try {
        const d = await getAdDraft(offlineDraftId);
        if (cancelled || !d || d.kind !== 'product') return;
        const fields = productFieldsFromDraftPayload(d.payload);
        setValues((prev) => ({
          ...prev,
          ...fields,
          attributes: fields.attributes ?? {},
          availability: (fields.availability as ProductAvailability) || prev.availability,
          images: [],
          existingImages: prev.existingImages,
        }));
        setActiveOfflineDraftId(d.id);
        const labels = d.payload.imageLabels;
        if (Array.isArray(labels) && labels.length > 0) {
          toast.message('استُعيدت حقول المسودة', {
            description: 'أعد اختيار الصور إن لزم — النسخ الأصلية غير محفوظة في المسودة المحلية.',
          });
        } else {
          toast.message('استُعيدت المسودة المحلية');
        }
      } catch {
        /* ignore */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [offlineDraftId]);

  // PHASE-OFFLINE-DRAFTS: يحفظ الحقول النصية دوريًا بينما المستخدم
  // يملأ نموذج منتج *جديد* — بوضع create فقط (نفس استثناء AdForm.tsx:
  // بوضع edit توجد بيانات منتج حقيقية بالسيرفر، فاستعادة مسودة قديمة
  // فوقها سيكون مربكًا لا مفيدًا).
  const { clearDraft, lastSavedAt, isSaving, saveError } = useFormDraft<ProductDraftValues>(
    'product:create',
    {
      categoryId: values.categoryId,
      name: values.name,
      description: values.description,
      price: values.price,
      discountPrice: values.discountPrice,
      wholesalePrice: values.wholesalePrice,
      costPrice: values.costPrice,
      wholesaleMinQty: values.wholesaleMinQty,
      availability: values.availability,
      stockQuantity: values.stockQuantity,
      attributes: values.attributes,
    },
    { enabled: mode === 'create' },
  );
  const { attachmentError, isSavingAttachments, savedAttachmentCount, clearAttachments, retrySaveAttachments } = useFormDraftAttachments(
    'product:create',
    values.images,
    (images) => setValues((current) => ({ ...current, images })),
    { enabled: mode === 'create' },
  );
  const intentSession = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    intentSession.current = controller;
    return () => {
      controller.abort();
      preparedIntents.current = undefined;
    };
  }, [mode, userId]);

  useEffect(() => {
    if (mode !== 'create' || !userId || !hasToken || !isOnline || !values.images.length || preparedIntents.current) return;
    // Wait briefly for staged file selection to settle. Avoid signing on
    // form open: each batch is persisted and the endpoint is rate-limited.
    const timer = window.setTimeout(() => {
      const signal = intentSession.current?.signal;
      if (!signal || isSubmittingRef.current || preparedIntents.current) return;
      preparedIntents.current = prepareProductImageIntents(values.images, signal);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [mode, userId, hasToken, isOnline, values.images]);
  const combinedDraftError = saveError ?? attachmentError;
  const combinedDraftSaving = isSaving || isSavingAttachments;
  async function clearDraftAndAttachments() {
    clearDraft();
    await clearAttachments();
  }


  function fieldError(field: keyof Errors): string | undefined {
    return errors[field] ?? serverErrors?.[field]?.[0];
  }

  function set<K extends keyof ProductFormValues>(key: K, val: ProductFormValues[K]) {
    setValues((v) => ({ ...v, [key]: val }));
    // Once the user edits a field, remove stale client/server feedback for it.
    // Dynamic attributes share one server key, so editing one clears that group.
    setErrors((current) => ({ ...current, [key]: undefined }));
    setServerErrors((current) => {
      if (!current) return current;
      const next = { ...current };
      delete next[key];
      if (key === 'attributes') delete next.attributes;
      return Object.keys(next).length > 0 ? next : undefined;
    });
  }

  function validate(): boolean {
    const e: Errors = {};
    const result = productComposerFieldsSchema.safeParse({
      categoryId: values.categoryId,
      name: values.name,
      description: values.description,
      price: values.price,
      discountPrice: values.discountPrice,
      wholesalePrice: values.wholesalePrice,
      wholesaleMinQty: values.wholesaleMinQty,
    });
    if (!result.success) {
      for (const issue of result.error.issues) {
        const field = issue.path[0];
        if (field === 'categoryId' || field === 'name' || field === 'description'
          || field === 'price' || field === 'discountPrice' || field === 'wholesalePrice') {
          if (!e[field]) e[field] = issue.message;
        }
      }
    }
    const stockText = values.stockQuantity.trim();
    if (stockText !== '') {
      const stock = Number(stockText);
      if (!Number.isInteger(stock) || stock < 0 || stock > 1_000_000) {
        e.stockQuantity = 'الكمية يجب أن تكون عددًا صحيحًا من 0 إلى 1,000,000';
      }
    }
    for (const field of productFields) {
      if (!field.required) continue;
      const value = values.attributes[field.key];
      if (value === undefined || value === null || value === '' || (field.type === 'SELECT' && value === '')) {
        e.attributes = 'أكمل الحقول الخاصة بهذا النوع من المتجر';
        break;
      }
    }
    // Keep the client-side rule aligned with productsService.createProduct:
    // a published product must always have at least one image. In edit mode
    // staged files and existing server images count as one combined gallery.
    const totalImages = mode === 'create'
      ? values.images.length
      : values.images.length + values.existingImages.length;
    if (totalImages === 0) {
      e.images = 'أضف صورة واحدة على الأقل';
    }
    setErrors(e);
    setServerErrors(undefined);
    return Object.keys(e).length === 0;
  }

  // Keep the submit affordance aligned with validate(): incomplete
  // required fields or an empty gallery should never expose an action
  // that the backend is guaranteed to reject.
  const totalImageCount = values.images.length + values.existingImages.length;
  const isFormIncomplete =
    !values.categoryId ||
    values.name.trim().length < 2 ||
    values.description.trim().length < 10 ||
    !values.price || parseFloat(values.price) <= 0 ||
    totalImageCount === 0;

  // Safe back returns to the product list for deep links or external
  // entry points. Unsaved changes require explicit confirmation because
  // this form can contain product details, prices, stock and images.
  const router = useRouter();
  const [showCancelConfirm, setShowCancelConfirm] = useState(false);
  const [initialValues] = useState(() => values);
  const isDirty =
    values.categoryId !== initialValues.categoryId ||
    values.name !== initialValues.name ||
    values.description !== initialValues.description ||
    values.price !== initialValues.price ||
    values.discountPrice !== initialValues.discountPrice ||
    values.wholesalePrice !== initialValues.wholesalePrice ||
    values.costPrice !== initialValues.costPrice ||
    values.wholesaleMinQty !== initialValues.wholesaleMinQty ||
    values.stockQuantity !== initialValues.stockQuantity ||
    JSON.stringify(values.attributes) !== JSON.stringify(initialValues.attributes) ||
    values.availability !== initialValues.availability ||
    values.images.length > 0 ||
    values.existingImages.length !== initialValues.existingImages.length ||
    values.existingImages.some((url, i) => url !== initialValues.existingImages[i]);
  // P2: Unsaved image attachments must also trigger the unsaved-changes
  // warning — otherwise a user who fails to persist image bytes (quota,
  // IndexedDB unavailable, files too large) can navigate away and lose
  // them silently. Text-draft errors are covered by FormDraftStatus.
  useUnsavedChangesWarning(isDirty || Boolean(attachmentError));

  function goBackSafely() {
    safeBack(router, ROUTES.myStoreProducts, signalNavigationStart);
  }

  function handleCancel() {
    if (isDirty) {
      setShowCancelConfirm(true);
    } else {
      if (mode === 'create') clearDraftAndAttachments();
      goBackSafely();
    }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (isSubmittingRef.current) return;
    // FIX WIZARD-ENTER-BYPASS: Enter in a text field submits the form
    // regardless of the visible wizard step. Advance instead of publishing.
    if (isWizard && step < totalSteps) {
      goNextStep();
      return;
    }
    if (!validate()) return;

    if (mode === 'create') {
      isSubmittingRef.current = true;
      setUploadProgress(values.images.length > 0 ? 0 : null);
      create.mutate(
        {
          categoryId: values.categoryId,
          name: values.name.trim(),
          description: values.description.trim(),
          price: parseFloat(values.price),
          discountPrice: values.discountPrice ? parseFloat(values.discountPrice) : undefined,
          wholesalePrice: values.wholesalePrice ? parseFloat(values.wholesalePrice) : undefined,
          costPrice: values.costPrice !== '' ? parseFloat(values.costPrice) : undefined,
          wholesaleMinQty: values.wholesaleMinQty ? parseInt(values.wholesaleMinQty, 10) : undefined,
          availability: values.availability,
          ...(values.stockQuantity.trim() !== '' ? { stockQuantity: Number(values.stockQuantity) } : {}),
          ...(Object.keys(values.attributes).length > 0 ? { attributes: values.attributes } : {}),
          images: values.images,
        },
        {
          onError: (err) => {
            setServerErrors(parseApiError(err).fieldErrors);
          },
          // PHASE-OFFLINE-DRAFTS: clear local draft only after real publish.
          onSuccess: () => clearDraftAndAttachments(),
          // FIX SUBMIT-REF-STUCK: reset de-dupe guard on both success and
          // failure. onError-only left the form stuck if navigation after
          // success failed (same bug ServiceListingForm already fixed).
          onSettled: () => {
            setUploadProgress(null);
            isSubmittingRef.current = false;
          },
        }
      );
      return;
    }

    if (!product) return;
    isSubmittingRef.current = true;
    void submitEdit(product);
  }

  // Gap #3 fix: mirrors AdForm's submitEdit exactly — awaits the image
  // add/remove calls first (each reports its own error via its hook's
  // onError), and only fires the field-only PATCH once both resolve,
  // so a failure surfaces on the page the user is still looking at
  // instead of racing a redirect. Also mirrors the "don't go to zero
  // images even momentarily" reordering for the min-1-image backend guard.
  async function submitEdit(currentProduct: Product) {
    setIsSavingImages(true);

    // T792 — build the product-fields payload up front so the catch
    // block below can fire update.mutate() itself if the image steps
    // fail due to a network error. Without this, an offline edit that
    // changes both text AND images lost the text edits: addImages
    // threw first, the catch block returned, update.mutate() never
    // ran, and useUpdateProduct's own onError — the only place a
    // draft is saved — was never invoked. Same fix as AdForm and
    // ServiceListingForm.
    const payload = {
      categoryId: values.categoryId,
      name: values.name.trim(),
      description: values.description.trim(),
      price: parseFloat(values.price),
      discountPrice: values.discountPrice ? parseFloat(values.discountPrice) : null,
      wholesalePrice: values.wholesalePrice ? parseFloat(values.wholesalePrice) : null,
      costPrice: values.costPrice === '' ? null : Number(values.costPrice),
      wholesaleMinQty: values.wholesaleMinQty ? parseInt(values.wholesaleMinQty, 10) : null,
      availability: values.availability,
      stockQuantity: values.stockQuantity.trim() === '' ? null : Number(values.stockQuantity),
      ...(Object.keys(values.attributes).length > 0 ? { attributes: values.attributes } : {}),
    } satisfies UpdateProductPayload;

    try {
      // Shared with the other two entity forms — see lib/reconcileImages.ts
      // for the ordering rules (EPIC 1.5 add-before-remove, Gap #11 reorder).
      await reconcileImages(
        { originalImages, existingImages: values.existingImages, newFiles: values.images },
        {
          addImages: (files) => addImages.mutateAsync({ id: currentProduct.id, files }),
          removeImage: (imageUrl) => removeImage.mutateAsync({ id: currentProduct.id, imageUrl }),
          reorderImages: (images) => reorderImages.mutateAsync({ id: currentProduct.id, images }),
          onUploadStart: () => setUploadProgress(0),
        },
      );
    } catch (err) {
      const parsed = parseApiError(err);
      // T792 — a network failure here means update.mutate will also
      // fail offline. Firing it anyway lets useUpdateProduct's onError
      // save the text edits as an offline draft, instead of losing
      // them because only the image step was attempted.
      if (isNetworkLikeFailure(parsed)) {
        setIsSavingImages(false);
        setUploadProgress(null);
        update.mutate(payload, {
          onError: (mutErr) => setServerErrors(parseApiError(mutErr).fieldErrors),
        });
        isSubmittingRef.current = false;
        return;
      }
      // Non-network failure (4xx — bad image, payload mismatch): the
      // user must fix the offending input before the product's own
      // fields should be saved. Before this fix the catch block was a
      // bare `catch { return; }` — the user saw no feedback at all,
      // and the product silently kept its old field values.
      // The image mutations' own onError (toastMutationError) already showed the
      // specific message — toasting again here produced a duplicate. Same as AdForm.
      setIsSavingImages(false);
      isSubmittingRef.current = false;
      setUploadProgress(null);
      return;
    }

    // Success path — image reconciliation completed without error.
    // SW-FIX-PRODFORM-SUBMIT-RACE: isSubmittingRef stays true until
    // update.mutate actually settles, mirroring create mode. Previously
    // it was cleared immediately after mutate() was fired (mutate is
    // fire-and-forget), which opened a small race where an Enter keypress
    // in any field could re-trigger handleSubmit and fire a duplicate
    // PATCH before the first one's isPending flips the button state.
    setIsSavingImages(false);
    setUploadProgress(null);
    update.mutate(payload, {
      onError: (err) => setServerErrors(parseApiError(err).fieldErrors),
      onSettled: () => { isSubmittingRef.current = false; },
    });
  }


  // Multi-step wizard for create mode only (edit stays one page).
  const isWizard = mode === 'create';
  const totalSteps = 3;
  const [step, setStep] = useState(1);

  function hasMissingRequiredAttributes(): boolean {
    return productFields.some((field) => {
      if (!field.required) return false;
      const value = values.attributes[field.key];
      return value === undefined || value === null || value === '';
    });
  }

  function canProceedFromStep(s: number): boolean {
    if (s === 1) {
      return (
        Boolean(values.categoryId) &&
        values.name.trim().length >= 2 &&
        values.description.trim().length >= 10
      );
    }
    if (s === 2) {
      return Boolean(values.price.trim()) && Number(values.price) > 0 && !hasMissingRequiredAttributes() && !discountIsInvalid();
    }
    return true;
  }

  function discountIsInvalid(): boolean {
    const text = values.discountPrice.trim();
    if (!text) return false;
    const discount = Number(text);
    const price = Number(values.price);
    return !Number.isFinite(discount) || discount <= 0 || !Number.isFinite(price) || discount >= price;
  }

  function goNextStep() {
    if (!canProceedFromStep(step)) {
      // Besides the toast, mark the offending fields so the error is
      // announced next to the field (WCAG 3.3.1), not only in a toast.
      const e: Errors = {};
      if (step === 1) {
        if (!values.categoryId) e.categoryId = 'اختر التصنيف';
        if (values.name.trim().length < 2) e.name = 'أدخل اسمًا من حرفين على الأقل';
        if (values.description.trim().length < 10) e.description = 'الوصف 10 أحرف على الأقل';
        toast.error('أكمل الفئة والاسم والوصف (10 أحرف على الأقل) للمتابعة');
      } else if (step === 2) {
        if (!values.price.trim() || Number(values.price) <= 0) e.price = 'أدخل سعرًا أكبر من صفر';
        if (hasMissingRequiredAttributes()) e.attributes = 'أكمل الحقول الخاصة بهذا النوع من المتجر';
        if (discountIsInvalid()) e.discountPrice = 'يجب أن يكون سعر الخصم أقل من السعر الأصلي';
        toast.error(e.price ? 'أدخل سعرًا صالحًا للمتابعة' : 'أكمل الحقول المطلوبة للمتابعة');
      }
      setErrors((current) => ({ ...current, ...e }));
      focusFirstInvalid();
      return;
    }
    setStep((s) => Math.min(totalSteps, s + 1));
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  function goPrevStep() {
    setStep((s) => Math.max(1, s - 1));
  }

  const formElement = (
    <form dir="rtl" onSubmit={handleSubmit} noValidate className="space-y-6 text-start">
      <FormDraftStatus savedAt={lastSavedAt} saving={combinedDraftSaving} saveError={combinedDraftError} onRetry={!saveError && attachmentError ? retrySaveAttachments : undefined} enabled={mode === 'create'} />
      {mode === 'create' && savedAttachmentCount > 0 && !attachmentError && !isSavingAttachments && <p className="text-xs text-muted-foreground" role="status">تم حفظ {savedAttachmentCount} من الصور محليًا لاستعادتها دون اتصال.</p>}
      <PublishMutationErrorNotice error={mode === 'create' ? create.error : update.error} />
      {isWizard && (
        <div className="-mx-1 space-y-3 rounded-xl border border-border bg-card/95 p-3 shadow-sm backdrop-blur supports-[backdrop-filter]:bg-card/90 sm:static sm:shadow-xs">
          <FormSteps
            steps={[
              { id: 'basics', label: 'الأساسيات', description: 'الفئة والاسم والوصف' },
              { id: 'pricing', label: 'التسعير', description: 'السعر والتوفر' },
              { id: 'photos', label: 'الصور', description: 'صور المنتج' },
            ]}
            current={step - 1}
            onStepClick={(index) => {
              if (index + 1 < step) setStep(index + 1);
            }}
          />
          <div
            className="h-1.5 overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-valuenow={step}
            aria-valuemin={1}
            aria-valuemax={totalSteps}
            aria-label="تقدم خطوات النموذج"
          >
            <div
              className="h-full rounded-full bg-primary transition-all duration-300"
              style={{ width: `${(step / totalSteps) * 100}%` }}
            />
          </div>
          <p className="text-center text-xs text-muted-foreground">
            الخطوة {step} من {totalSteps}
          </p>
        </div>
      )}
      <div className={`space-y-4 rounded-xl border border-border bg-card p-4 shadow-xs ${isWizard && step !== 1 ? "hidden" : ""}`}>
        <div>
          {/* VISUAL-BATCH7-02: the batch-3 «الـ» prefix renders with a
              tatweel («معلومات الـمنتج») which reviewers read as broken —
              attach ال directly for a proper idafa: «معلومات المنتج». */}
          <h2 className="font-semibold">معلومات ال{storeTypeLabels.product.replace(/^ال/, '')}</h2>
          <p className="mt-1 text-xs text-muted-foreground">اختر التصنيف المناسب ثم أضف بيانات {storeTypeLabels.product} الأساسية.</p>
        </div>

        {/* FIX BUG-XX: this field required Select but was hand-rolled
            outside FormField — its error <p> had no role="alert"/
            aria-live (unlike every sibling FormField's error, which
            gets both), and the Select itself had no aria-describedby/
            aria-invalid pointing at that error. FormField's auto-clone
            (UX-FIX P2-11) wires both automatically. */}
        <FormField label={storeTypeLabels.categories} htmlFor="categoryId" required error={fieldError('categoryId')}>
          {hasCategories ? (
            <Select value={values.categoryId} onValueChange={(v) => set('categoryId', v)}>
              <SelectTrigger id="categoryId" aria-invalid={errors.categoryId ? true : undefined}><SelectValue placeholder={`اختر ${storeTypeLabels.categories}`} /></SelectTrigger>
              <SelectContent>
                {availableCategories.map((cat) => (
                  <SelectItem key={cat.id} value={cat.id}>{cat.nameAr}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <div className="rounded-lg border border-dashed border-border bg-muted/30 px-3 py-3 text-sm text-muted-foreground" role="status">
              لا توجد {storeTypeLabels.categories} متاحة لهذا النوع حاليًا.
            </div>
          )}
        </FormField>

        <FormField label={`اسم ${storeTypeLabels.product}`} htmlFor="name" required error={fieldError('name')}>
          <Input
            id="name"
            value={values.name}
            maxLength={200}
            onChange={(e) => set('name', e.target.value)}
            placeholder={storeTypeLabels.product === 'طبق' ? 'مثال: مقلوبة دجاج' : storeTypeLabels.product === 'دواء' ? 'مثال: اسم الدواء وتركيزه' : 'أدخل الاسم بوضوح'}
          />
        </FormField>

        <FormField label="الوصف" htmlFor="description" required error={fieldError('description')}>
          <textarea
            id="description"
            rows={5}
            maxLength={2000}
            value={values.description}
            onChange={(e) => set('description', e.target.value)}
            placeholder="اشرح تفاصيل المنتج ومواصفاته…"
            className="w-full resize-none rounded-md border border-input bg-background px-3 py-2 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          <p className="text-xs text-muted-foreground text-end">{values.description.length}/2000</p>
        </FormField>
      </div>

      {productFields.length > 0 && (
        <div className={`space-y-4 rounded-xl border border-border bg-card p-4 shadow-xs ${isWizard && step !== 2 ? "hidden" : ""}`}>
          <div>
            <div className="flex items-center justify-between gap-3">
              <h2 className="font-semibold">بيانات {storeTypeLabels.product} الخاصة</h2>
              <span className="shrink-0 rounded-full bg-muted px-2.5 py-1 text-2xs-tight text-muted-foreground">{productFields.length} {productFields.length === 1 ? 'حقل' : 'حقول'}</span>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">حقول إضافية يحددها الأدمن لهذا النوع. الحقول المعلّمة بنجمة مطلوبة.</p>
          </div>
          <div className="grid gap-4 md:grid-cols-2">
          {productFields.map((field) => (
            <ProductTypeFieldInput
              key={field.id}
              field={field}
              value={values.attributes[field.key]}
              onChange={(value) => set('attributes', { ...values.attributes, [field.key]: value })}
              error={errors.attributes && field.required && (values.attributes[field.key] === undefined || values.attributes[field.key] === '') ? 'هذا الحقل مطلوب' : undefined}
            />
          ))}
          </div>
          {fieldError('attributes') && <p className="text-sm text-destructive" role="alert">{fieldError('attributes')}</p>}
        </div>
      )}

      <div className={`space-y-4 rounded-xl border border-border bg-card p-4 shadow-xs ${isWizard && step !== 2 ? "hidden" : ""}`}>
        <h2 className="font-semibold">التسعير والتوفر</h2>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <FormField label="السعر (₪)" htmlFor="price" required error={fieldError('price')}>
            {/* VISUAL-BATCH3-F: currency adjacent to the value, not only in the label */}
            <div className="relative">
              <span className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground" aria-hidden>₪</span>
              <Input
                id="price"
                type="number"
                inputMode="decimal"
                min="0"
                step="0.01"
                className="ps-8"
                value={values.price}
                onChange={(e) => set('price', e.target.value)}
                placeholder="0.00"
              />
            </div>
          </FormField>

          <FormField label="سعر بعد الخصم (اختياري)" htmlFor="discountPrice" error={fieldError('discountPrice')}>
            <div className="relative">
              <span className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground" aria-hidden>₪</span>
              <Input
                id="discountPrice"
                type="number"
                inputMode="decimal"
                min="0"
                step="0.01"
                className="ps-8"
                value={values.discountPrice}
                onChange={(e) => set('discountPrice', e.target.value)}
                placeholder="0.00"
              />
            </div>
          </FormField>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <FormField label="سعر التكلفة (اختياري)" htmlFor="costPrice" error={fieldError('costPrice')}>
            <Input
              id="costPrice"
              type="number"
              inputMode="decimal"
              min="0"
              step="0.01"
              value={values.costPrice}
              onChange={(e) => set('costPrice', e.target.value)}
              placeholder="يُستخدم لحساب الربح"
            />
          </FormField>

          <FormField label="سعر الجملة (اختياري)" htmlFor="wholesalePrice" error={fieldError('wholesalePrice')}>
            <Input
              id="wholesalePrice"
              type="number"
              inputMode="decimal"
              min="0"
              step="0.01"
              value={values.wholesalePrice}
              onChange={(e) => set('wholesalePrice', e.target.value)}
              placeholder="0.00"
            />
          </FormField>

          <FormField label="الحد الأدنى للكمية (للجملة)" htmlFor="wholesaleMinQty">
            <Input
              id="wholesaleMinQty"
              type="number"
              inputMode="numeric"
              min="1"
              step="1"
              value={values.wholesaleMinQty}
              onChange={(e) => set('wholesaleMinQty', e.target.value)}
              placeholder="مثال: 10"
            />
          </FormField>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="availability" className="text-sm font-medium">التوفر</label>
          <Select value={values.availability} onValueChange={(v) => set('availability', v as ProductAvailability)}>
            <SelectTrigger id="availability"><SelectValue /></SelectTrigger>
            <SelectContent>
              {(Object.entries(AVAILABILITY_LABELS) as [ProductAvailability, string][]).map(
                ([value, label]) => (
                  <SelectItem key={value} value={value}>{label}</SelectItem>
                )
              )}
            </SelectContent>
          </Select>
        </div>

        {/* SW-FIX-PRODFORM-JSX-INDENT: the stockQuantity FormField was
            nested inside the availability <Select>'s space-y-1.5 wrapper —
            its closing </div> sat after the FormField, giving the field an
            unintended extra top margin. */}
        <FormField label="الكمية في المخزون (اختياري)" htmlFor="stockQuantity" error={fieldError('stockQuantity')}>
          <Input
            id="stockQuantity"
            type="number"
            min={0}
            inputMode="numeric"
            value={values.stockQuantity}
            onChange={(e) => set('stockQuantity', e.target.value)}
            placeholder="مثال: 25"
          />
          <p className="text-xs text-muted-foreground mt-1">
            0 = غير متوفر، 1–5 = محدود، أكثر = متوفر (يُحدَّث التوفر تلقائيًا عند الحفظ).
          </p>
        </FormField>
      </div>

      {/* Gap #3 fix: images are now editable after creation too, via the
          dedicated add/remove endpoints — same ImageUpload usage as AdForm. */}
      <div className={`space-y-4 rounded-xl border border-border bg-card p-4 shadow-xs ${isWizard && step !== 3 ? "hidden" : ""}`}>
        <h2 className="font-semibold">الصور</h2>
        {fieldError('images') ? (
          <p className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">{fieldError('images')}</p>
        ) : totalImageCount === 0 ? (
          <p id="product-image-required" className="text-sm text-muted-foreground">أضف صورة واحدة على الأقل لتتمكّن من حفظ المنتج.</p>
        ) : (
          // VISUAL-BATCH3-F: met state once the product has images.
          <p className="flex items-center gap-1.5 text-xs font-semibold text-success">
            <CheckCircle2 className="h-4 w-4" aria-hidden />
            تمت إضافة الصور ({totalImageCount}/{MAX_IMAGES}).
          </p>
        )}
        <ImageUpload
          value={values.images}
          existingUrls={mode === 'edit' ? values.existingImages : undefined}
          maxFiles={MAX_IMAGES}
          onChange={(files) => set('images', files)}
          onRemoveExisting={
            mode === 'edit'
              ? (url) => set('existingImages', values.existingImages.filter((u) => u !== url))
              : undefined
          }
          onReorderExisting={
            mode === 'edit'
              ? (reordered) => set('existingImages', reordered)
              : undefined
          }
          uploadProgress={uploadProgress}
        />
      </div>

      <div className="sticky bottom-[calc(4.25rem+env(safe-area-inset-bottom,0px))] z-40 -mx-1 border-t border-border/80 bg-background/95 p-3 shadow-[0_-4px_16px_-8px_hsl(var(--shadow-color)/0.12)] backdrop-blur supports-[backdrop-filter]:bg-background/90 sm:static sm:bottom-auto sm:border-0 sm:bg-transparent sm:p-0 sm:shadow-none">
        <div className="flex flex-col-reverse items-stretch gap-3 sm:flex-row sm:items-center sm:justify-between">
          <Button
            type="button"
            variant="outline"
            onClick={handleCancel}
          >
            إلغاء
          </Button>
          <div className="flex flex-wrap gap-2 sm:justify-end">
            {isWizard && step > 1 && (
              <Button type="button" variant="outline" onClick={goPrevStep}>السابق</Button>
            )}
            {isWizard && step < totalSteps && (
              <Button type="button" className="min-w-[7rem] font-semibold" onClick={goNextStep}>
                التالي
              </Button>
            )}
            {(!isWizard || step === totalSteps) && (
              <Button type="submit" className="min-w-[8rem] font-semibold" disabled={isFormIncomplete} aria-describedby={totalImageCount === 0 && !fieldError('images') ? 'product-image-required' : undefined} loading={isPending} loadingText="جارٍ الحفظ…">
                {mode === 'create' ? 'إضافة المنتج' : 'حفظ التعديلات'}
              </Button>
            )}
          </div>
        </div>
      </div>
    </form>
  );

  // FIX DESKTOP-WIDTH-02: previously create-mode only. `values` is
  // seeded from `product` in edit mode too (see the useState above),
  // and ProductFormPreview already reads existingImages for the
  // edit-mode image source, so the same lg+ split view now applies to
  // both modes — a seller editing a product gets the same live preview
  // a seller creating one gets, instead of a bare single column.
  const cancelDialog = (
    <ConfirmDialog
      open={showCancelConfirm}
      onOpenChange={setShowCancelConfirm}
      title="تجاهل التغييرات؟"
      description="لديك تغييرات غير محفوظة في هذا النموذج. إذا تابعت، ستفقد كل ما أدخلته."
      confirmLabel="تجاهل التغييرات"
      cancelLabel="متابعة التعديل"
      destructive
      onConfirm={() => {
        // SW-PRODFORM-HISTORY-GUARD-01: an explicit "discard changes"
        // confirmation is a clear signal to also drop the autosaved
        // draft — otherwise it would silently resurrect on the next
        // visit to /my-store/products/new despite the user just
        // having said no to exactly that content.
        if (mode === 'create') clearDraftAndAttachments();
        goBackSafely();
      }}
    />
  );

  return (
    <>
      <CreateFormLayout form={formElement} preview={<ProductFormPreview values={values} />} />
      {cancelDialog}
    </>
  );
}
