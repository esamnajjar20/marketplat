'use client';

import { useRef, useState, useEffect } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { Button } from '@/components/shared/ui/Button';
import { ConfirmDialog } from '@/components/shared/feedback/ConfirmDialog';
import { Input } from '@/components/shared/ui/Input';
import { FormField } from '@/components/shared/forms/FormField';
import { FormSteps } from '@/components/shared/forms/FormSteps';
import { ImageUpload } from '@/components/shared/forms/ImageUpload';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/shared/ui/Select';
import { useServiceCategories } from '@/hooks/queries/useServiceCategories';
import { useServiceTypes } from '@/hooks/queries/useServiceTypes';
import { ServiceTypeFieldsForm } from '@/components/services/ServiceTypeFieldsForm';
import { useFormDraft, readFormDraft } from '@/hooks/useFormDraft';
import { useFormDraftAttachments } from '@/hooks/useFormDraftAttachments';
import { useUnsavedChangesWarning } from '@/hooks/useUnsavedChangesWarning';
import { FormDraftStatus } from '@/components/shared/forms/FormDraftStatus';
import { PublishMutationErrorNotice } from '@/components/shared/forms/PublishMutationErrorNotice';
import { getAdDraft } from '@/lib/offlineAdDrafts';
import {
  setActiveOfflineDraftId,
  serviceFieldsFromDraftPayload,
} from '@/lib/offlineDraftResume';
import {
  useCreateServiceListing,
  useUpdateServiceListing,
  useAddServiceListingImages,
  useRemoveServiceListingImage,
  useReorderServiceListingImages,
} from '@/hooks/mutations/useServiceListingMutations';
import { parseApiError } from '@/lib/errorParser';
import { isNetworkLikeFailure } from '@/lib/isNetworkLikeFailure';
import { reconcileImages } from '@/lib/reconcileImages';
import { MAX_IMAGES, ROUTES } from '@/lib/constants';
import { signalNavigationStart } from '@/components/shared/NavigationProgress';
import { safeBack } from '@/lib/navigation';
import { CreateFormLayout } from '@/components/shared/forms/CreateFormLayout';
import { toast } from 'sonner';
import { ServiceListingFormPreview } from '@/components/services/ServiceListingFormPreview';
import type {
  ServiceListing,
  ServicePricingType,
  ServiceLocationType,
  UpdateServiceListingPayload,
  ServiceListingFormValues,
  ServiceTypeField,
} from '@/types/service.types';
import { DOMAIN_STATUS_LABELS } from '@marketplat/contracts/labels';
import { serviceListingComposerFieldsSchema } from '@marketplat/contracts';
import { focusFirstInvalid } from '@/lib/focusFirstInvalid';

interface Props {
  mode: 'create' | 'edit';
  listing?: ServiceListing;
}

interface Errors {
  serviceTypeId?: string;
  categoryId?: string;
  title?: string;
  description?: string;
  price?: string;
  images?: string;
  attributes?: Record<string, string>;
}

const PRICING_LABELS: Record<ServicePricingType, string> = DOMAIN_STATUS_LABELS.servicePricing;

const LOCATION_LABELS: Record<ServiceLocationType, string> = DOMAIN_STATUS_LABELS.serviceLocation;

// PHASE-OFFLINE-DRAFTS: نفس نمط AdForm.tsx's DraftValues بالضبط.
type ServiceDraftValues = Omit<ServiceListingFormValues, 'images' | 'existingImages'>;

export function ServiceListingForm({ mode, listing }: Props) {
  const { data: categories } = useServiceCategories();
  const { data: serviceTypes } = useServiceTypes();
  const searchParams = useSearchParams();
  const offlineDraftId = searchParams.get('draftId');
  // UX-FIX P3-10b: same real upload-progress pattern as AdForm — 0-100
  // while the create request's images are actually uploading, null the
  // rest of the time.
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const create = useCreateServiceListing((p) => setUploadProgress(p));
  const update = useUpdateServiceListing(listing?.id ?? '');
  // Gap #3 fix: same pattern as AdForm — addImages/removeImage drive the
  // edit-mode image changes, awaited before the field-only PATCH fires.
  const addImages = useAddServiceListingImages((p) => setUploadProgress(p));
  const removeImage = useRemoveServiceListingImage();
  const reorderImages = useReorderServiceListingImages();
  const [isSavingImages, setIsSavingImages] = useState(false);
  const isSubmittingRef = useRef(false);
  const isPending = create.isPending || update.isPending
    || addImages.isPending || removeImage.isPending || reorderImages.isPending || isSavingImages;

  // Snapshot of the listing's images as they were when the form
  // mounted, so we can diff against values.existingImages on submit —
  // same as AdForm's originalImages (FIX I-04).
  const [originalImages] = useState<string[]>(() => listing?.images ?? []);

  const [values, setValues] = useState<ServiceListingFormValues>(() => {
    if (listing) {
      return {
        serviceTypeId: listing.serviceTypeId,
        categoryId: listing.categoryId,
        title: listing.title,
        description: listing.description,
        pricingType: listing.pricingType,
        price: listing.price ?? '',
        durationEstimate: listing.durationEstimate ?? '',
        serviceLocation: listing.serviceLocation,
        attributes: listing.attributes ?? {},
        images: [],
        existingImages: listing.images,
      };
    }
    const empty = {
      serviceTypeId: '',
      categoryId: '',
      title: '',
      description: '',
      pricingType: 'NEGOTIABLE' as ServicePricingType,
      price: '',
      durationEstimate: '',
      serviceLocation: 'AT_PROVIDER' as ServiceLocationType,
      attributes: {},
      images: [] as File[],
      existingImages: [] as string[],
    };
    if (offlineDraftId) return empty;
    return {
      ...empty,
      ...(readFormDraft<ServiceDraftValues>('service:create') ?? {}),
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
        if (cancelled || !d || d.kind !== 'service') return;
        const fields = serviceFieldsFromDraftPayload(d.payload);
        setValues((prev) => ({
          ...prev,
          ...fields,
          attributes: fields.attributes ?? prev.attributes,
          pricingType: (fields.pricingType as ServicePricingType) || prev.pricingType,
          serviceLocation: (fields.serviceLocation as ServiceLocationType) || prev.serviceLocation,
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

  // PHASE-OFFLINE-DRAFTS: بوضع create فقط — نفس استثناء AdForm.tsx
  // لوضع edit (بيانات سيرفر حقيقية موجودة أصلاً، لا داعي لمسودة).
  const { clearDraft, lastSavedAt, isSaving, saveError } = useFormDraft<ServiceDraftValues>(
    'service:create',
    {
      serviceTypeId: values.serviceTypeId,
      categoryId: values.categoryId,
      title: values.title,
      description: values.description,
      pricingType: values.pricingType,
      price: values.price,
      durationEstimate: values.durationEstimate,
      serviceLocation: values.serviceLocation,
      attributes: values.attributes,
    },
    { enabled: mode === 'create' },
  );
  const { attachmentError, isSavingAttachments, savedAttachmentCount, clearAttachments, retrySaveAttachments } = useFormDraftAttachments(
    'service:create',
    values.images,
    (images) => setValues((current) => ({ ...current, images })),
    { enabled: mode === 'create' },
  );
  const combinedDraftError = saveError ?? attachmentError;
  const combinedDraftSaving = isSaving || isSavingAttachments;
  async function clearDraftAndAttachments() {
    clearDraft();
    await clearAttachments();
  }


  const selectedServiceType = serviceTypes?.find((type) => type.id === values.serviceTypeId);
  const allowedPricingTypes = selectedServiceType?.capabilities?.allowedPricingTypes?.length
    ? selectedServiceType.capabilities.allowedPricingTypes
    : (Object.keys(PRICING_LABELS) as ServicePricingType[]);
  const allowedLocations = selectedServiceType?.capabilities?.allowedLocations?.length
    ? selectedServiceType.capabilities.allowedLocations
    : (Object.keys(LOCATION_LABELS) as ServiceLocationType[]);
  const availableCategories = (categories ?? [])
    .filter((category) => category.serviceTypeId === values.serviceTypeId)
    .flatMap((category) => category.children?.length ? category.children : [category]);

  function setServiceType(id: string) {
    const nextType = serviceTypes?.find((type) => type.id === id);
    const nextPricing = nextType?.capabilities?.allowedPricingTypes?.[0] ?? 'NEGOTIABLE';
    const nextLocation = nextType?.capabilities?.allowedLocations?.[0] ?? 'AT_PROVIDER';
    setValues((current) => ({ ...current, serviceTypeId: id, categoryId: '', attributes: {}, pricingType: nextPricing, serviceLocation: nextLocation }));
    setErrors((current) => ({ ...current, serviceTypeId: undefined, categoryId: undefined, attributes: undefined }));
    setServerErrors((current) => {
      if (!current) return current;
      const next = { ...current };
      delete next.serviceTypeId;
      delete next.categoryId;
      delete next.attributes;
      return Object.keys(next).length > 0 ? next : undefined;
    });
  }

  function setAttribute(key: string, value: unknown) {
    setValues((current) => ({ ...current, attributes: { ...current.attributes, [key]: value } }));
    setErrors((current) => {
      if (!current.attributes) return current;
      const nextAttributes = { ...current.attributes };
      delete nextAttributes[key];
      return { ...current, attributes: Object.keys(nextAttributes).length ? nextAttributes : undefined };
    });
    setServerErrors((current) => {
      if (!current?.attributes) return current;
      const next = { ...current };
      delete next.attributes;
      return Object.keys(next).length > 0 ? next : undefined;
    });
  }

  function normalizeAttributes(fields: ServiceTypeField[] | undefined): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    for (const field of fields ?? []) {
      if (field.scope !== 'LISTING' || !field.isActive) continue;
      const value = values.attributes[field.key];
      if (value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0)) continue;
      result[field.key] = value;
    }
    return result;
  }

  function getDynamicFieldErrors(): Record<string, string> {
    const attributeErrors: Record<string, string> = {};
    for (const field of selectedServiceType?.fields ?? []) {
      if (field.scope !== 'LISTING' || !field.isActive || !field.required) continue;
      const value = values.attributes[field.key];
      if (value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0)) {
        attributeErrors[field.key] = `${field.labelAr} مطلوب`;
      }
    }
    return attributeErrors;
  }


  function fieldError(field: keyof Errors): string | undefined {
    return (errors[field] as string | undefined) ?? serverErrors?.[field]?.[0];
  }

  function attributeError(key: string): string | undefined {
    return errors.attributes?.[key];
  }

  function set<K extends keyof ServiceListingFormValues>(key: K, val: ServiceListingFormValues[K]) {
    setValues((v) => ({ ...v, [key]: val }));
    // Clear stale field feedback as soon as the user starts correcting it.
    setErrors((current) => ({ ...current, [key]: undefined }));
    setServerErrors((current) => {
      if (!current) return current;
      const next = { ...current };
      delete next[key];
      if (key === 'attributes') delete next.attributes;
      return Object.keys(next).length > 0 ? next : undefined;
    });
  }

  const priceRequired = values.pricingType !== 'NEGOTIABLE';

  function validate(): boolean {
    const e: Errors = {};
    const result = serviceListingComposerFieldsSchema.safeParse({
      serviceTypeId: values.serviceTypeId,
      categoryId: values.categoryId,
      title: values.title,
      description: values.description,
      pricingType: values.pricingType,
      price: values.price,
    });
    if (!result.success) {
      for (const issue of result.error.issues) {
        const field = issue.path[0];
        if (field === 'serviceTypeId' || field === 'categoryId' || field === 'title' || field === 'description' || field === 'price') {
          if (!e[field]) e[field] = issue.message;
        }
      }
    }
    const dynamicErrors = getDynamicFieldErrors();
    if (Object.keys(dynamicErrors).length > 0) e.attributes = dynamicErrors;
    // Gap #3 fix: edit mode now has a real image-replace flow, so the
    // "at least one image" rule applies to the combined staged +
    // existing set, not just create-mode's staged uploads.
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

  // UX-FIX: mirrors validate()'s required-field rules read-only
  // (category/title/description, price only when priceRequired, and
  // the combined image count now that edit mode supports add/remove
  // too — Gap #3 fix).
  const totalImageCount = mode === 'create'
    ? values.images.length
    : values.images.length + values.existingImages.length;
  const dynamicFieldsIncomplete = Object.keys(getDynamicFieldErrors()).length > 0;
  const isFormIncomplete =
    dynamicFieldsIncomplete ||
    !values.serviceTypeId ||
    !values.categoryId ||
    values.title.trim().length < 3 ||
    values.description.trim().length < 10 ||
    (priceRequired && (!values.price || parseFloat(values.price) <= 0)) ||
    totalImageCount === 0;

  // Safe back returns to the service workspace for deep links or external
  // entry points; unsaved changes still require explicit confirmation.
  const router = useRouter();
  const [showCancelConfirm, setShowCancelConfirm] = useState(false);
  const [initialValues] = useState(() => values);
  const isDirty = JSON.stringify(values) !== JSON.stringify(initialValues);
  // P2: Unsaved image attachments must also trigger the unsaved-changes
  // warning — otherwise a user who fails to persist image bytes (quota,
  // IndexedDB unavailable, files too large) can navigate away and lose
  // them silently. Text-draft errors are covered by FormDraftStatus.
  useUnsavedChangesWarning(isDirty || Boolean(attachmentError));

  function goBackSafely() {
    safeBack(router, ROUTES.myServices, signalNavigationStart);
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
    // FIX WIZARD-ENTER-BYPASS: pressing Enter in any text field
    // fires the form's submit handler regardless of which wizard
    // step is currently visible. The submit button only renders on
    // the final step, but the browser does not care. Without this
    // guard, Enter on step 1 ran validate() (passes, because the
    // required-image gate is disabled) and fired create.mutate()
    // with whatever the two unseen steps' defaults happened to be.
    // Forward to the next step instead — same action as the Next
    // button — so the wizard flow is preserved.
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
          serviceTypeId: values.serviceTypeId,
          categoryId: values.categoryId,
          title: values.title.trim(),
          description: values.description.trim(),
          pricingType: values.pricingType,
          price: priceRequired ? parseFloat(values.price) : undefined,
          durationEstimate: values.durationEstimate.trim() || undefined,
          attributes: normalizeAttributes(selectedServiceType?.fields),
          serviceLocation: values.serviceLocation,
          images: values.images,
        },
        {
          onError: (err) => {
            setServerErrors(parseApiError(err).fieldErrors);
            isSubmittingRef.current = false;
          },
          // PHASE-OFFLINE-DRAFTS: لا داعي لمسودة بعد نجاح النشر الفعلي.
          onSuccess: () => clearDraftAndAttachments(),
          // FIX SUBMIT-REF-STUCK: onError already cleared the ref,
          // but onSuccess left it true. Normally invisible — the
          // mutation's own onSuccess pushes to /my-services, which
          // unmounts the form and takes the ref with it. But if
          // that navigation itself fails (offline blip right after
          // a successful create), the user lands back on a live
          // form where every subsequent submit silently no-ops
          // because the guard at the top of handleSubmit sees a
          // stale true. Reset it in onSettled so both paths clear
          // it — the ref is for in-flight de-duplication only, not
          // for "has this form ever submitted."
          onSettled: () => {
            setUploadProgress(null);
            isSubmittingRef.current = false;
          },
        }
      );
      return;
    }

    if (!listing) return;
    isSubmittingRef.current = true;
    void submitEdit(listing);
  }

  // Gap #3 fix: mirrors AdForm's submitEdit exactly.
  async function submitEdit(currentListing: ServiceListing) {
    setIsSavingImages(true);

    // T792 — build the listing-fields payload up front so the catch
    // block below can fire update.mutate() itself if the image steps
    // fail due to a network error. Without this, an offline edit that
    // changes both text AND images lost the text edits: addImages
    // threw first, the catch block returned, update.mutate() never
    // ran, and useUpdateServiceListing's own onError — the only place
    // a draft is saved — was never invoked.
    const payload = {
      serviceTypeId: values.serviceTypeId,
      categoryId: values.categoryId,
      title: values.title.trim(),
      description: values.description.trim(),
      pricingType: values.pricingType,
      price: priceRequired ? parseFloat(values.price) : null,
      durationEstimate: values.durationEstimate.trim() || null,
      attributes: normalizeAttributes(selectedServiceType?.fields),
      serviceLocation: values.serviceLocation,
    } satisfies UpdateServiceListingPayload;

    try {
      // Shared with the other two entity forms — see lib/reconcileImages.ts
      // for the ordering rules (EPIC 1.5 add-before-remove, Gap #11 reorder).
      await reconcileImages(
        { originalImages, existingImages: values.existingImages, newFiles: values.images },
        {
          addImages: (files) => addImages.mutateAsync({ id: currentListing.id, files }),
          removeImage: (imageUrl) => removeImage.mutateAsync({ id: currentListing.id, imageUrl }),
          reorderImages: (images) => reorderImages.mutateAsync({ id: currentListing.id, images }),
          onUploadStart: () => setUploadProgress(0),
        },
      );
    } catch (err) {
      const parsed = parseApiError(err);
      // T792 — a network failure here means update.mutate will also
      // fail offline. Firing it anyway lets useUpdateServiceListing's
      // onError save the text edits as an offline draft, instead of
      // losing them because only the image step was attempted.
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
      // user must fix the offending input before the listing's own
      // fields should be saved. Previously the error was swallowed
      // with a bare `return` (FIX SUBMIT-EDIT-SILENT-FAIL added the
      // toast); now the finally block's cleanup still runs.
      // The image mutations' own onError (toastMutationError) already showed the
      // specific message — toasting again here produced a duplicate. Same as AdForm.
      setIsSavingImages(false);
      isSubmittingRef.current = false;
      setUploadProgress(null);
      return;
    }

    // Success path — image reconciliation completed without error.
    setIsSavingImages(false);
    setUploadProgress(null);
    update.mutate(payload, {
      onError: (err) => setServerErrors(parseApiError(err).fieldErrors),
    });
    isSubmittingRef.current = false;
  }


  // Multi-step wizard for create mode only (edit stays one page).
  const isWizard = mode === 'create';
  const totalSteps = 3;
  const [step, setStep] = useState(1);

  function canProceedFromStep(s: number): boolean {
    if (s === 1) {
      return (
        Boolean(values.serviceTypeId) &&
        Boolean(values.categoryId) &&
        values.title.trim().length >= 3 &&
        values.description.trim().length >= 10
      );
    }
    if (s === 2) {
      const dynamicErrors = getDynamicFieldErrors();
      if (Object.keys(dynamicErrors).length > 0) {
        setErrors((current) => ({ ...current, attributes: dynamicErrors }));
        return false;
      }
      if (priceRequired) {
        return Boolean(values.price.trim()) && Number(values.price) > 0;
      }
      return true;
    }
    return true;
  }

  function goNextStep() {
    if (!canProceedFromStep(step)) {
      if (step === 1) {
        // Also mark the fields inline so the error is announced next to them (WCAG 3.3.1).
        const e: Errors = {};
        if (!values.serviceTypeId) e.serviceTypeId = 'اختر مجال الخدمة';
        if (!values.categoryId) e.categoryId = 'اختر التخصص';
        if (values.title.trim().length < 3) e.title = 'العنوان 3 أحرف على الأقل';
        if (values.description.trim().length < 10) e.description = 'الوصف 10 أحرف على الأقل';
        setErrors((current) => ({ ...current, ...e }));
        toast.error('أكمل مجال الخدمة والتخصص والعنوان (3 أحرف على الأقل) والوصف (10 أحرف على الأقل) للمتابعة');
        focusFirstInvalid();
      } else if (step === 2) {
        const priceInvalid = priceRequired && (!values.price.trim() || Number(values.price) <= 0);
        if (priceInvalid) {
          setErrors((current) => ({ ...current, price: 'أدخل سعرًا أكبر من صفر' }));
          toast.error('أدخل سعرًا صالحًا للمتابعة');
        } else {
          toast.error('أكمل الحقول المطلوبة الخاصة بهذه الخدمة للمتابعة');
        }
        focusFirstInvalid();
      }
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
    <form onSubmit={handleSubmit} noValidate className="space-y-6">
      <FormDraftStatus savedAt={lastSavedAt} saving={combinedDraftSaving} saveError={combinedDraftError} onRetry={!saveError && attachmentError ? retrySaveAttachments : undefined} enabled={mode === 'create'} />
      {mode === 'create' && savedAttachmentCount > 0 && !attachmentError && !isSavingAttachments && <p className="text-xs text-muted-foreground" role="status">تم حفظ {savedAttachmentCount} من الصور محليًا لاستعادتها دون اتصال.</p>}
      <PublishMutationErrorNotice error={mode === 'create' ? create.error : update.error} />
      {isWizard && (
        <div className="-mx-1 space-y-3 rounded-xl border border-border bg-card/95 p-3 shadow-sm backdrop-blur supports-[backdrop-filter]:bg-card/90 sm:static sm:shadow-xs">
          <FormSteps
            steps={[
              { id: 'basics', label: 'الأساسيات', description: 'الفئة والعنوان والوصف' },
              { id: 'details', label: 'التسعير والموقع', description: 'السعر ومكان الخدمة' },
              { id: 'photos', label: 'الصور', description: 'صور الخدمة' },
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
        <h2 className="text-sm font-extrabold">معلومات الخدمة</h2>

        {/* FIX BUG-XX: same gap as ProductForm/AdForm — required Select
            hand-rolled outside FormField, error <p> missing role="alert"/
            aria-live, Select missing aria-describedby/aria-invalid.
            FormField's auto-clone (UX-FIX P2-11) wires both. */}
        <FormField label="مجال الخدمة" htmlFor="serviceTypeId" required error={fieldError('serviceTypeId')}>
          <Select value={values.serviceTypeId} onValueChange={setServiceType}>
            <SelectTrigger id="serviceTypeId" aria-invalid={errors.serviceTypeId ? true : undefined}><SelectValue placeholder="اختر مجال الخدمة" /></SelectTrigger>
            <SelectContent>
              {serviceTypes?.map((type) => (
                <SelectItem key={type.id} value={type.id}>{type.nameAr}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FormField>

        <FormField label="التخصص" htmlFor="categoryId" required error={fieldError('categoryId')}>
          <Select value={values.categoryId} onValueChange={(v) => set('categoryId', v)} disabled={!values.serviceTypeId}>
            <SelectTrigger id="categoryId" aria-invalid={errors.categoryId ? true : undefined}><SelectValue placeholder={values.serviceTypeId ? 'اختر تخصص الخدمة' : 'اختر مجال الخدمة أولاً'} /></SelectTrigger>
            <SelectContent>
              {availableCategories.map((cat) => (
                <SelectItem key={cat.id} value={cat.id}>{cat.nameAr}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FormField>

        <FormField label="عنوان الخدمة" htmlFor="title" required error={fieldError('title')}>
          <Input
            id="title"
            value={values.title}
            maxLength={200}
            onChange={(e) => set('title', e.target.value)}
            placeholder="مثال: تصليح أجهزة كهربائية منزلية"
          />
        </FormField>

        <FormField label="الوصف" htmlFor="description" required error={fieldError('description')}>
          <textarea
            id="description"
            rows={5}
            maxLength={2000}
            value={values.description}
            onChange={(e) => set('description', e.target.value)}
            placeholder="اشرح تفاصيل الخدمة التي تقدمها..."
            className="w-full resize-none rounded-md border border-input bg-background px-3 py-2 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          <p className="text-xs text-muted-foreground text-end">{values.description.length}/2000</p>
        </FormField>
      </div>

      {selectedServiceType && (
        <div className={isWizard && step !== 2 ? 'hidden' : ''}>
          <ServiceTypeFieldsForm
            fields={selectedServiceType.fields}
            values={values.attributes}
            onChange={setAttribute}
            getError={attributeError}
          />
        </div>
      )}

      <div className={`space-y-4 rounded-xl border border-border bg-card p-4 shadow-xs ${isWizard && step !== 2 ? "hidden" : ""}`}>
        <h2 className="text-sm font-extrabold">التسعير والموقع</h2>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label htmlFor="pricingType" className="text-sm font-medium">نوع التسعير</label>
            <Select
              value={values.pricingType}
              onValueChange={(v) => set('pricingType', v as ServicePricingType)}
            >
              <SelectTrigger id="pricingType"><SelectValue /></SelectTrigger>
              <SelectContent>
                {(Object.entries(PRICING_LABELS) as [ServicePricingType, string][]).filter(([value]) => allowedPricingTypes.includes(value)).map(
                  ([value, label]) => (
                    <SelectItem key={value} value={value}>{label}</SelectItem>
                  )
                )}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="serviceLocation" className="text-sm font-medium">موقع تقديم الخدمة</label>
            <Select
              value={values.serviceLocation}
              onValueChange={(v) => set('serviceLocation', v as ServiceLocationType)}
            >
              <SelectTrigger id="serviceLocation"><SelectValue /></SelectTrigger>
              <SelectContent>
                {(Object.entries(LOCATION_LABELS) as [ServiceLocationType, string][]).filter(([value]) => allowedLocations.includes(value)).map(
                  ([value, label]) => (
                    <SelectItem key={value} value={value}>{label}</SelectItem>
                  )
                )}
              </SelectContent>
            </Select>
          </div>
        </div>

        {priceRequired && (
          <FormField
            label={values.pricingType === 'FIXED' ? 'السعر (₪)' : 'يبدأ من (₪)'}
            htmlFor="price"
            required
            error={fieldError('price')}
          >
            <Input
              id="price"
              type="number"
              inputMode="decimal"
              min="0"
              step="0.01"
              value={values.price}
              onChange={(e) => set('price', e.target.value)}
              placeholder="0.00"
            />
          </FormField>
        )}

        <FormField label="المدة التقديرية (اختياري)" htmlFor="durationEstimate">
          <Input
            id="durationEstimate"
            value={values.durationEstimate}
            maxLength={100}
            onChange={(e) => set('durationEstimate', e.target.value)}
            placeholder="مثال: يوم عمل واحد، 3-5 أيام"
          />
        </FormField>
      </div>

      {/* Gap #3 fix: images are now editable after creation too, via the
          dedicated add/remove endpoints — same ImageUpload usage as AdForm. */}
      <div className={`space-y-4 rounded-xl border border-border bg-card p-4 shadow-xs ${isWizard && step !== 3 ? "hidden" : ""}`}>
        <div>
          <h2 className="text-sm font-extrabold">الصور</h2>
          <p className="mt-1 text-xs text-muted-foreground">أضف صورة واحدة على الأقل. الصورة الأولى ستكون الصورة الرئيسية للخدمة.</p>
        </div>
        {fieldError('images') && <p className="text-sm text-destructive" role="alert">{fieldError('images')}</p>}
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
              <Button type="submit" className="min-w-[8rem] font-semibold" disabled={isFormIncomplete} loading={isPending} loadingText="جارٍ الحفظ…">
                {mode === 'create' ? 'نشر الخدمة' : 'حفظ التعديلات'}
              </Button>
            )}
          </div>
        </div>
      </div>
    </form>
  );

  // FIX DESKTOP-WIDTH-02: see AdForm's matching comment — no longer
  // create-mode only, same reasoning applies here.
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
        // SW-SVCFORM-HISTORY-GUARD-01: explicit discard also drops the
        // autosaved draft so it does not resurrect on the next visit.
        if (mode === 'create') clearDraftAndAttachments();
        goBackSafely();
      }}
    />
  );

  return (
    <>
      <CreateFormLayout form={formElement} preview={<ServiceListingFormPreview values={values} />} />
      {cancelDialog}
    </>
  );
}
