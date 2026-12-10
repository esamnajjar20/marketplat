import { normalizeNumericInput } from '@/lib/normalize-numeric-input';
import { getMobileImagePickerQuality } from '@/lib/connectivity-state';
import { secureRandomToken } from '@/lib/operation-id';
import type { ColorPalette } from '@/theme/tokens';
import { useAppTheme } from '@/theme/ThemeProvider';
import { AppImage } from '@/components/AppImage';
import { AppIcon } from '@/components/Icons';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import React, { useEffect, useRef, useState, useMemo } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Switch, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import NetInfo from '@react-native-community/netinfo';
import { router, useLocalSearchParams } from 'expo-router';
import { goBack } from '@/lib/navigation';
import { useUnsavedChangesGuard } from '@/hooks/useUnsavedChangesGuard';
import { ScreenFrame } from '@/components/ui/ScreenFrame';
import { ApiError } from '@/api/client';
import { fetchAdDetail } from '@/features/ads/ads.api';
import { fetchMyStore } from '@/features/commerce/commerce.api';
import { fetchMyActiveStoreMemberships } from '@/features/commerce/store-management.api';
import { createAd, updateAd, removeAdImage, reorderAdImages, PartialAdUpdateError, type AdDraft, type SelectedAdImage } from '@/features/ads/manage-ads.api';
import { MAX_AD_IMAGES, adImageTotalCap, remainingAdImageSlots } from '@/features/ads/ad-image-slots';
import { useAdEditorCategories } from '@/features/ads/useAdEditorCategories';
import { useAuthSession, useAuthUser } from '@/features/auth/AuthContext';
import { cleanupStaleUnreferencedAdImages, persistSelectedAdImage, removePersistedAdImageIfUnused } from '@/storage/persist-ad-image';
import { clearAdDraft, loadAdDraft, saveAdDraft, clearAdEditDraft, loadAdEditDraft, saveAdEditDraft } from '@/storage/ad-draft-store';
import { enqueueMutation } from '@/storage/outbox-manager';
import { fontSizes, radius, spacing, fontWeights, insets, sizes } from '@/theme/tokens';
import { adEditorSchema, validate } from '@/lib/validation';
import { createMobileOperationId } from '@/lib/operation-id';
import { AppHeader, Chip, Notice, PrimaryButton, LoadingState } from '@/components/ui';
import { Field } from '@/components/ui/Field';
import { showToast } from '@/lib/toast';
const emptyDraft: AdDraft = {
    title: '', description: '', price: '', city: '', categoryId: '', isNegotiable: false, images: [], condition: '', storeId: null
};
export default function AdEditorScreen() {
    const { colors } = useAppTheme();
    const styles = useMemo(() => createThemeStyles(colors), [colors]);
    const params = useLocalSearchParams<{
        id?: string | string[];
    }>();
    const id = Array.isArray(params.id) ? params.id[0] : params.id;
    const { user } = useAuthUser();
    const { accessToken, csrfToken } = useAuthSession();
    const [draft, setDraft] = useState<AdDraft>(emptyDraft);
    const [originalImages, setOriginalImages] = useState<string[]>([]);
    const [existingImages, setExistingImages] = useState<string[]>([]);
    const [loading, setLoading] = useState(Boolean(id));
    const [saving, setSaving] = useState(false);
    const createOperationIdRef = useRef(createMobileOperationId('ad-create'));
    const [error, setError] = useState<string | null>(null);
    const { categories, categoriesError } = useAdEditorCategories();
    const [pickingImages, setPickingImages] = useState(false);
    const [publisherStores, setPublisherStores] = useState<Array<{ id: string; name: string }>>([]);
    const [publisherStoresError, setPublisherStoresError] = useState<string | null>(null);
    const [draftCompleted, setDraftCompleted] = useState(false);
    const [draftOwnerReady, setDraftOwnerReady] = useState<string | null>(null);
    const [draftSaveStatus, setDraftSaveStatus] = useState<'idle' | 'pending' | 'saving' | 'saved' | 'error'>('idle');
    useUnsavedChangesGuard({ value: [draft, existingImages], ready: id ? !loading : draftOwnerReady !== null, disabled: saving || draftCompleted });
    useEffect(() => {
        let active = true;
        if (id || !accessToken) { setPublisherStores([]); return () => { active = false; }; }
        void Promise.all([fetchMyStore(accessToken).catch(() => null), fetchMyActiveStoreMemberships(accessToken).catch(() => [])]).then(([ownedStore, memberships]) => {
            if (!active) return;
            const candidates = [
                ...(ownedStore?.id && ownedStore.status === 'ACTIVE' ? [{ id: ownedStore.id, name: ownedStore.name }] : []),
                ...memberships.filter((item) => item.store.status === 'ACTIVE' && (item.role === 'MANAGER' || item.role === 'EDITOR')).map((item) => ({ id: item.store.id, name: item.store.name })),
            ];
            const unique = Array.from(new Map(candidates.map((item) => [item.id, item])).values());
            setPublisherStores(unique);
            setPublisherStoresError(null);
        }).catch(() => { if (active) setPublisherStoresError('تعذر تحميل المتاجر المتاحة للنشر؛ يمكنك النشر باسم حسابك.'); });
        return () => { active = false; };
    }, [id, accessToken]);
    // Reclaim only old, unreferenced files; this never blocks editing or network work.
    useEffect(() => {
        void cleanupStaleUnreferencedAdImages().catch(() => undefined);
    }, []);
    // New-ad drafts are scoped by account and restored from SQLite after app restart.
    useEffect(() => {
        let active = true;
        if (id || !user?.id) {
            setDraftOwnerReady(null);
            return () => {
                active = false;
            };
        }
        const ownerId = String(user.id);
        setDraftOwnerReady(null);
        setDraft(emptyDraft);
        void loadAdDraft(ownerId).then((saved) => {
            if (!active)
                return;
            setDraft(saved?.draft ?? emptyDraft);
            setDraftOwnerReady(ownerId);
        }).catch(() => {
            if (!active)
                return;
            setError('تعذر استعادة المسودة المحفوظة. يمكنك متابعة الكتابة وحفظها مجددًا.');
            setDraftOwnerReady(ownerId);
        });
        return () => {
            active = false;
        };
    }, [id, user?.id]);
    useEffect(() => {
        const ownerId = user?.id ? String(user.id) : null;
        if (id || !ownerId || draftOwnerReady !== ownerId || draftCompleted)
            return;
        let active = true;
        setDraftSaveStatus('pending');
        const handle = setTimeout(() => {
            setDraftSaveStatus('saving');
            void saveAdDraft(ownerId, draft).then(async (removedUris) => {
                // The new draft is committed before cleanup checks all draft/outbox references.
                for (const uri of removedUris) {
                    await removePersistedAdImageIfUnused(uri).catch(() => undefined);
                }
                if (active)
                    setDraftSaveStatus('saved');
            }).catch(() => {
                if (active) {
                    setDraftSaveStatus('error');
                    setError('تعذر حفظ المسودة محليًا؛ تحقق من مساحة التخزين ثم حاول مرة أخرى.');
                }
            });
        }, 450);
        return () => {
            active = false;
            clearTimeout(handle);
        };
    }, [
        id, user?.id, draft, draftCompleted, draftOwnerReady
    ]);
    useEffect(() => {
        let active = true;
        if (!id)
            return () => {
                active = false;
            };
        if (!accessToken) {
            setError('انتهت جلسة الدخول؛ سجّل الدخول مجددًا.');
            setLoading(false);
            return () => {
                active = false;
            };
        }
        fetchAdDetail(id).then(async (ad) => {
            if (!active)
                return;
            const baseDraft: AdDraft = {
                title: ad.title, description: ad.description || '', price: ad.price == null ? '' : String(ad.price), city: ad.city || '', categoryId: ad.category?.id || '', isNegotiable: Boolean(ad.isNegotiable), images: [], condition: (ad.condition as AdDraft['condition']) || '', storeId: null
            };
            setOriginalImages(Array.isArray(ad.images) ? ad.images.filter((url) => typeof url === 'string' && /^https?:\/\//i.test(url)) : []);
            setExistingImages(Array.isArray(ad.images) ? ad.images.filter((url) => typeof url === 'string' && /^https?:\/\//i.test(url)) : []);
            const savedEdit = user?.id ? await loadAdEditDraft(String(user.id), String(id)).catch(() => null) : null;
            if (active)
                setDraft(savedEdit?.draft ?? baseDraft);
            if (active && savedEdit)
                setError('استُعيدت مسودة تعديل محفوظة على الجهاز. لم تُرسل إلى الخادم بعد.');
        }).catch((e) => {
            if (active)
                setError(e instanceof Error ? e.message : 'تعذر تحميل الإعلان للتعديل.');
        })
            .finally(() => {
            if (active)
                setLoading(false);
        });
        return () => {
            active = false;
        };
    }, [id, accessToken, user?.id]);
    useEffect(() => {
        const ownerId = user?.id ? String(user.id) : null;
        if (!id || !ownerId || loading || draftCompleted)
            return;
        const handle = setTimeout(() => {
            void saveAdEditDraft(ownerId, String(id), draft).catch(() => setError('تعذر حفظ مسودة التعديل محليًا؛ انسخ التغييرات المهمة قبل إغلاق الشاشة.'));
        }, 450);
        return () => clearTimeout(handle);
    }, [
        id, user?.id, draft, loading, draftCompleted
    ]);
    const set = (key: keyof AdDraft, value: string | boolean) => setDraft((current) => ({
        ...current, [key]: value
    }));
    const queueNewAd = async (operationId: string) => {
        if (!user?.id)
            throw new Error('يلزم تسجيل الدخول لحفظ إعلان للمزامنة لاحقًا.');
        await enqueueMutation({
            ownerId: String(user.id),
            id: operationId,
            operation: 'create-ad',
            resourceId: null,
            idempotencyKey: operationId,
            payload: {
                title: draft.title.trim(),
                description: draft.description.trim(),
                city: draft.city.trim(),
                ...(draft.price.trim() ? { price: normalizeNumericInput(draft.price) } : {}),
                ...(draft.categoryId.trim() ? { categoryId: draft.categoryId.trim() } : {}),
                isNegotiable: draft.isNegotiable,
                ...(draft.condition ? { condition: draft.condition } : {}),
                ...(draft.storeId ? { storeId: draft.storeId } : {}),
                images: draft.images.map((image) => ({
                    uri: image.uri,
                    name: image.fileName,
                    type: image.mimeType,
                    ...(typeof (image as SelectedAdImage & {
                        sizeBytes?: number;
                    }).sizeBytes === 'number'
                        ? { sizeBytes: (image as SelectedAdImage & {
                                sizeBytes?: number;
                            }).sizeBytes }
                        : {}),
                })),
            },
        });
    };
    const savingRef = useRef(false);
    const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
    // The error Notice sits just above the save button at the bottom of a long form: bring it into view.
    useEffect(() => {
        if (error)
            scrollRef.current?.scrollToEnd({ animated: true });
    }, [error]);
    const submit = async () => {
        // Guard against repeated presses while a save is in flight (state updates lag behind rapid taps).
        if (savingRef.current || saving)
            return;
        if (!accessToken) {
            showToast('يلزم تسجيل الدخول', 'سجّل الدخول ثم حاول مرة أخرى.', 'info');
            return;
        }
        if (!id && draft.images.length === 0) {
            setError('أضف صورة واحدة على الأقل للإعلان.');
            return;
        }
        const checked = validate(adEditorSchema, {
            title: draft.title,
            description: draft.description,
            city: draft.city,
            price: draft.price,
            categoryId: draft.categoryId,
        });
        if (!checked.ok) {
            setError(checked.message);
            return;
        }
        savingRef.current = true;
        setSaving(true);
        setError(null);
        try {
            if (id) {
                const network = await NetInfo.fetch();
                if (network.isConnected !== true || network.isInternetReachable === false) {
                    const imagesChanged = existingImages.length !== originalImages.length || existingImages.some((url, index) => originalImages[index] !== url);
                    if (imagesChanged)
                        throw new Error('إدارة الصور الحالية تتطلب اتصالًا بالإنترنت. لم تُحفظ تغييرات الصور؛ أعد الاتصال ثم حاول.');
                    if (!user?.id)
                        throw new Error('يلزم تسجيل الدخول لحفظ تعديل محلي مرتبط بحسابك.');
                    // Persisted image URIs are included in the same durable outbox payload.
                    // The worker replays field updates first, then appends images with the same
                    // operation ID; the API's image-operation ledger makes that append replay-safe.
                    const operationId = `offline-update:${Date.now()}:${secureRandomToken(8)}`;
                    await saveAdEditDraft(String(user.id), String(id), draft);
                    await enqueueMutation({
                        ownerId: String(user.id),
                        id: operationId,
                        operation: 'update-ad',
                        resourceId: String(id),
                        idempotencyKey: operationId,
                        payload: {
                            title: draft.title.trim(), description: draft.description.trim(), city: draft.city.trim(),
                            price: draft.price.trim() ? Number(normalizeNumericInput(draft.price)) : null,
                            categoryId: draft.categoryId.trim() || null,
                            isNegotiable: draft.isNegotiable,
                            ...(draft.condition ? { condition: draft.condition } : {}),
                            ...(draft.images.length > 0 ? { images: draft.images.map((image) => ({
                                    uri: image.uri, name: image.fileName, type: image.mimeType,
                                    ...(typeof (image as SelectedAdImage & {
                                        sizeBytes?: number;
                                    }).sizeBytes === 'number'
                                        ? { sizeBytes: (image as SelectedAdImage & {
                                                sizeBytes?: number;
                                            }).sizeBytes } : {}),
                                })) } : {}),
                        },
                    });
                    setDraftCompleted(true);
                    await clearAdEditDraft(String(user.id), String(id)).catch(() => false);
                    showToast('حُفظ التعديل للمزامنة', 'لم يُحدّث الإعلان على الخادم بعد. سيُرسل تعديل الحقول ثم يرفع الصور المحفوظة عند عودة الإنترنت وتوفر جلسة دخول صالحة.', 'warning', {
                        label: 'عرض العمليات', onPress: () => router.replace('/offline-queue'),
                    });
                    return;
                }
                const imagesChanged = existingImages.length !== originalImages.length || existingImages.some((url, index) => originalImages[index] !== url);
                let updated = await updateAd(id, draft, accessToken, csrfToken);
                if (imagesChanged) {
                    // Fields PATCH already succeeded. Image operations can fail independently.
                    // Wrap each failure in PartialAdUpdateError so the catch block syncs local state
                    // to server truth (prevents repeat-removal retries on already-removed images).
                    const fieldsUpdated = updated;
                    let lastServerState = fieldsUpdated;
                    const removed = originalImages.filter((url) => !existingImages.includes(url));
                    for (const imageUrl of removed) {
                        try {
                            updated = await removeAdImage(id, imageUrl, accessToken, csrfToken);
                            lastServerState = updated;
                        }
                        catch (err) {
                            throw new PartialAdUpdateError(err instanceof Error ? err.message : 'تعذر حذف الصورة.', lastServerState, 'delete');
                        }
                    }
                    const currentUrls = Array.isArray(updated.images) ? updated.images.filter((url) => typeof url === 'string') : [];
                    const newlyAdded = currentUrls.filter((url) => !originalImages.includes(url));
                    const ordered = [...existingImages.filter((url) => currentUrls.includes(url)), ...newlyAdded];
                    if (ordered.length > 0 && ordered.length === currentUrls.length && ordered.some((url, index) => currentUrls[index] !== url)) {
                        try {
                            updated = await reorderAdImages(id, ordered, accessToken, csrfToken);
                            lastServerState = updated;
                        }
                        catch (err) {
                            throw new PartialAdUpdateError(err instanceof Error ? err.message : 'تعذر ترتيب الصور.', lastServerState, 'reorder');
                        }
                    }
                    setOriginalImages(updated.images ?? ordered);
                    setExistingImages(updated.images ?? ordered);
                }
                else if (draft.images.length > 0) {
                    // Only new images were added: sync the server list so tiles match the saved ad.
                    setOriginalImages(updated.images ?? originalImages);
                    setExistingImages(updated.images ?? existingImages);
                }
                if (draft.images.length > 0) {
                    // Uploaded images are now part of the ad; clear them so a second save cannot upload them again.
                    setDraft((current) => ({
                        ...current, images: []
                    }));
                }
                if (user?.id)
                    await clearAdEditDraft(String(user.id), String(id)).catch(() => false);
            }
            else {
                const network = await NetInfo.fetch();
                const online = network.isConnected === true && network.isInternetReachable !== false;
                if (!online) {
                    if (!user?.id)
                        throw new Error('يلزم تسجيل الدخول لحفظ إعلان للمزامنة لاحقًا.');
                    if (draft.images.length === 0)
                        throw new Error('لا يمكن حفظ إعلان للمزامنة دون صورة واحدة على الأقل.');
                    await queueNewAd(createOperationIdRef.current);
                    createOperationIdRef.current = createMobileOperationId('ad-create');
                    setDraftCompleted(true);
                    if (user?.id != null) {
                        try {
                            await clearAdDraft(String(user.id));
                        }
                        catch { /* queued payload is now the durable source of truth */ }
                    }
                    showToast('حُفظ الإعلان على الجهاز', 'لم يُنشر بعد. سيحاول التطبيق إرساله عند عودة الإنترنت. يمكنك متابعة حالته من «العمليات دون اتصال».', 'info', {
                        label: 'عرض العمليات', onPress: () => router.replace('/offline-queue'),
                    });
                    return;
                }
                await createAd(draft, accessToken, csrfToken, createOperationIdRef.current);
                createOperationIdRef.current = createMobileOperationId('ad-create');
                setDraftCompleted(true);
                if (user?.id != null) {
                    try {
                        await clearAdDraft(String(user.id));
                    }
                    catch {
                        setError('تم إرسال الإعلان، لكن تعذر حذف نسخة المسودة المحلية. يمكنك حذفها لاحقًا من التطبيق.');
                    }
                }
            }
            showToast('تم الحفظ', id ? 'تم تحديث الإعلان.' : 'تم إرسال الإعلان إلى الخادم.', 'success', {
                label: 'عرض إعلاناتي', onPress: () => router.replace('/my-ads')
            });
        }
        catch (e) {
            if (!id && e instanceof ApiError && e.status === undefined && user?.id && draft.images.length > 0) {
                try {
                    // The server may have committed before the response was lost. Reuse
                    // the same operation ID in the durable queue so its ledger deduplicates.
                    await queueNewAd(createOperationIdRef.current);
                    createOperationIdRef.current = createMobileOperationId('ad-create');
                    setDraftCompleted(true);
                    await clearAdDraft(String(user.id)).catch(() => undefined);
                    showToast('حُفظ الإعلان للمزامنة', 'انقطع الاتصال قبل تأكيد النتيجة. احتفظ التطبيق بالمفتاح نفسه لمنع تكرار الإعلان وسيحاول التحقق من العملية عند عودة الاتصال.', 'warning', {
                        label: 'عرض العمليات', onPress: () => router.replace('/offline-queue'),
                    });
                    return;
                }
                catch (queueError) {
                    setError(queueError instanceof Error ? `تعذر تأكيد النشر أو حفظه للمزامنة: ${queueError.message}` : 'تعذر تأكيد النشر أو حفظه للمزامنة. لا تعِد إنشاء الإعلان بمعرّف جديد قبل التحقق من قائمة إعلاناتك.');
                    return;
                }
            }
            if (!id && e instanceof ApiError && e.status !== undefined && e.status >= 400 && e.status < 500) {
                createOperationIdRef.current = createMobileOperationId('ad-create');
            }
            if (e instanceof PartialAdUpdateError) {
                // Fields were saved on the server, but image upload failed.
                // Sync local state so re-saving does not duplicate existing images.
                setOriginalImages(e.updated.images ?? []);
                setExistingImages(e.updated.images ?? []);
                setDraft((current) => ({
                    ...current, images: []
                }));
                setError(e.stage === 'delete'
                    ? 'تم حفظ بيانات الإعلان، لكن تعذر حذف الصورة. عادت الصورة إلى القائمة؛ احذفها مرة أخرى ثم احفظ.'
                    : e.stage === 'reorder'
                        ? 'تم حفظ بيانات الإعلان، لكن تعذر حفظ ترتيب الصور. رجع الترتيب السابق؛ أعد ترتيبها ثم احفظ.'
                        : 'تم حفظ بيانات الإعلان، لكن رفع الصور الجديدة فشل. لن تُكرَّر الصور عند إعادة المحاولة؛ اخترها وأعد الحفظ.');
            }
            else {
                setError(e instanceof ApiError || e instanceof Error ? e.message : 'تعذر حفظ الإعلان.');
            }
        }
        finally {
            savingRef.current = false;
            setSaving(false);
        }
    };
    if (!user)
        return <ScreenFrame><AppHeader title="محرر الإعلان"/><View style={styles.center}><Text style={styles.title}>سجّل الدخول لإدارة إعلاناتك</Text><PrimaryButton label="تسجيل الدخول" onPress={() => router.push('/login')}/></View></ScreenFrame>;
    if (loading)
        return <ScreenFrame><AppHeader title="محرر الإعلان"/><LoadingState message="جاري تحميل الإعلان…"/></ScreenFrame>;
    return <ScreenFrame><AppHeader title={id ? 'تعديل الإعلان' : 'إضافة إعلان'} onBack={() => goBack()}/>
    <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}><ScrollView ref={scrollRef} contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
      {!id && draftOwnerReady === String(user.id) && draftSaveStatus !== 'idle' ? (<Text accessibilityRole="text" accessibilityLiveRegion="polite" style={[styles.note, draftSaveStatus === 'error' && styles.error]}>
          {draftSaveStatus === 'saved'
                ? 'تم حفظ المسودة على الجهاز'
                : draftSaveStatus === 'error'
                    ? 'تعذّر حفظ المسودة على الجهاز'
                    : draftSaveStatus === 'saving'
                        ? 'جارٍ حفظ المسودة محليًا…'
                        : 'سيتم حفظ المسودة محليًا…'}
        </Text>) : null}
      <Text style={styles.sectionLabel}>1) البيانات الأساسية</Text><Text style={styles.sectionHint}>العنوان والسعر والموقع كما سيظهر للمشترين</Text><Field label="عنوان الإعلان *" value={draft.title} onChangeText={(v) => set('title', v)} maxLength={200} placeholder="مثال: هاتف بحالة ممتازة" labelStyle={styles.label} inputStyle={styles.input} />
      <Field label="الوصف *" value={draft.description} onChangeText={(v) => set('description', v)} maxLength={5000} multiline placeholder="اكتب تفاصيل الإعلان بوضوح…" labelStyle={styles.label} inputStyle={[styles.input, styles.multiline]} />
      <Field label="السعر (شيكل)" value={draft.price} onChangeText={(v) => set('price', v)} keyboardType="decimal-pad" placeholder="اتركه فارغًا إذا لم تحدد السعر" labelStyle={styles.label} inputStyle={styles.input} />
      <Field label="المدينة *" value={draft.city} onChangeText={(v) => set('city', v)} maxLength={100} placeholder="المدينة" labelStyle={styles.label} inputStyle={styles.input} />
      <Text style={styles.label}>التصنيف</Text>
      {categoriesError ? <Text style={styles.error}>{categoriesError}</Text> : null}
      <View style={styles.categoryWrap}>{categories.map((category) => <Chip key={category.id} label={category.nameAr || category.name} selected={draft.categoryId === category.id} onPress={() => set('categoryId', category.id)} />)}</View>
      <Text style={styles.label}>حالة المنتج</Text><View style={styles.categoryWrap}>{([{ value: '', label: 'غير محدد' }, { value: 'NEW', label: 'جديد' }, { value: 'USED', label: 'مستعمل' }, { value: 'REFURBISHED', label: 'مجدّد' }] as const).map((option) => <Chip key={option.value || 'unspecified'} label={option.label} selected={(draft.condition || '') === option.value} onPress={() => set('condition', option.value)} />)}</View>
      {!id ? <><Text style={styles.label}>النشر باسم</Text><View style={styles.categoryWrap}><Chip label="حسابي الشخصي" selected={!draft.storeId} onPress={() => setDraft((current) => ({ ...current, storeId: null }))} />{publisherStores.map((store) => <Chip key={store.id} label={store.name} selected={draft.storeId === store.id} onPress={() => setDraft((current) => ({ ...current, storeId: store.id }))} />)}</View>{publisherStoresError ? <Text style={styles.note}>{publisherStoresError}</Text> : null}</> : null}
      <Text style={styles.sectionLabel}>2) الصور</Text><Text style={styles.sectionHint}>صورة واحدة على الأقل عند النشر الجديد · حتى {MAX_AD_IMAGES} صور بحجم 5MB لكل صورة</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="اختيار صور للإعلان" disabled={pickingImages || remainingAdImageSlots(existingImages.length, draft.images.length) === 0} style={[styles.secondary, (pickingImages || remainingAdImageSlots(existingImages.length, draft.images.length) === 0) && styles.disabled]} onPress={() => void (async () => {
        setPickingImages(true);
        setError(null);
        try {
            const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
            if (!permission.granted) {
                setError('اسمح للتطبيق بالوصول إلى الصور لاختيار صور الإعلان.');
                return;
            }
            const result = await ImagePicker.launchImageLibraryAsync({
                mediaTypes: ['images'], allowsMultipleSelection: true, selectionLimit: Math.max(1, remainingAdImageSlots(existingImages.length, draft.images.length)), quality: getMobileImagePickerQuality(), exif: false
            });
            if (!result.canceled) {
                const picked: SelectedAdImage[] = result.assets.map((asset, index) => ({
                    uri: asset.uri, fileName: asset.fileName || `marketplat-${Date.now()}-${index}.jpg`, mimeType: asset.mimeType || 'image/jpeg'
                })).filter((image) => /^image\/(jpeg|jpg|png|webp)$/.test(image.mimeType));
                const persisted = await Promise.all(picked.map(async (image) => {
                    try {
                        return await persistSelectedAdImage(image);
                    }
                    catch (e) {
                        setError(e instanceof Error ? e.message : 'تعذر حفظ إحدى الصور محليًا.');
                        return null;
                    }
                }));
                const ready = persisted.filter((image): image is NonNullable<typeof image> => image !== null);
                setDraft((current) => ({
                    ...current, images: [...current.images, ...ready].slice(0, adImageTotalCap(existingImages.length))
                }));
                if (picked.length !== result.assets.length)
                    setError('تم تجاهل بعض الملفات؛ الخادم يقبل JPEG وPNG وWebP فقط.');
            }
        }
        catch {
            setError('تعذر فتح معرض الصور. حاول مرة أخرى.');
        }
        finally {
            setPickingImages(false);
        }
    })()}><Text style={styles.secondaryText}>{pickingImages ? 'جاري فتح الصور…' : 'اختيار صور من الهاتف'}</Text></Pressable>
      {id && existingImages.length ? <><Text style={styles.note}>الصور المنشورة حاليًا — يمكنك حذف صورة أو تحريكها لتغيير ترتيب العرض.</Text><View style={styles.imageGrid}>{existingImages.map((uri, index) => <View key={`${uri}-${index}`} style={styles.imageTile}><AppImage uri={uri} style={styles.previewImage}/><View style={styles.imageControls}><Pressable accessibilityRole="button" accessibilityLabel="تحريك الصورة للأمام" disabled={index === 0} onPress={() => setExistingImages((current) => {
        const next = [...current];
        [next[index - 1], next[index]] = [next[index], next[index - 1]];
        return next;
    })} style={[styles.imageControl, index === 0 && styles.disabled]}><AppIcon name="forward" size={18} color={colors.brand}/></Pressable><Pressable accessibilityRole="button" accessibilityLabel="تحريك الصورة للخلف" disabled={index === existingImages.length - 1} onPress={() => setExistingImages((current) => {
        const next = [...current];
        [next[index], next[index + 1]] = [next[index + 1], next[index]];
        return next;
    })} style={[styles.imageControl, index === existingImages.length - 1 && styles.disabled]}><AppIcon name="back" size={18} color={colors.brand}/></Pressable></View><Pressable accessibilityRole="button" accessibilityLabel="حذف الصورة" disabled={existingImages.length <= 1 && draft.images.length === 0} onPress={() => setExistingImages((current) => current.filter((_, imageIndex) => imageIndex !== index))} style={[styles.removeImage, existingImages.length <= 1 && draft.images.length === 0 && styles.disabled]}><Text style={styles.removeImageText}>×</Text></Pressable></View>)}</View></> : null}
      {draft.images.length ? <><Text style={styles.note}>صور جديدة ستُضاف عند الحفظ</Text><View style={styles.imageGrid}>{draft.images.map((image, index) => <View key={`${image.uri}-${index}`} style={styles.imageTile}><AppImage uri={image.uri} style={styles.previewImage}/><Pressable accessibilityRole="button" accessibilityLabel="إزالة الصورة الجديدة" onPress={() => {
        setDraft((current) => ({
            ...current, images: current.images.filter((_, imageIndex) => imageIndex !== index)
        }));
    }} style={styles.removeImage}><Text style={styles.removeImageText}>×</Text></Pressable></View>)}</View></> : !existingImages.length ? <Text style={styles.note}>لم تختر صورًا بعد.</Text> : null}
      <Text style={styles.sectionLabel}>3) خيارات النشر</Text>
      <View style={styles.switchRow}><Text style={styles.switchLabel}>السعر قابل للتفاوض</Text><Switch accessibilityLabel="السعر قابل للتفاوض" value={draft.isNegotiable} onValueChange={(v) => set('isNegotiable', v)} trackColor={{ true: colors.brand }}/></View>
      {error ? <Notice>{error}</Notice> : null}
      <Text style={styles.note}>عند حفظ إعلان جديد، يجب رفع صورة واحدة على الأقل. عند تعديل إعلان، تُضاف الصور الجديدة وتُحفظ تغييرات حذف/ترتيب الصور الحالية عند الاتصال بالإنترنت.</Text>
      <PrimaryButton label={saving ? 'جاري الحفظ…' : id ? 'حفظ التعديلات' : 'نشر الإعلان'} busy={saving} onPress={() => {
        void submit();
    }}/>
    </ScrollView></KeyboardAvoidingView>
  </ScreenFrame>;
}
const createThemeStyles = (colors: ColorPalette) => StyleSheet.create({
    sectionLabel: {
        fontSize: fontSizes[16], fontWeight: fontWeights.bold, color: colors.ink, textAlign: 'right', marginTop: spacing.sm
    },
    sectionHint: {
        fontSize: fontSizes[12], color: colors.muted, textAlign: 'right', marginBottom: spacing.xs, lineHeight: 18
    }, flex: { flex: 1 }, form: {
        padding: spacing.lg, gap: spacing.md, paddingBottom: insets.formBottom
    }, label: {
        fontSize: fontSizes[14], fontWeight: fontWeights.bold, color: colors.ink, textAlign: 'right', marginTop: spacing.sm
    }, input: {
        backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.controlBorder, borderRadius: radius.md, paddingHorizontal: spacing.md, paddingVertical: spacing.md, color: colors.ink, fontSize: fontSizes[15], minHeight: 54
    }, multiline: { minHeight: 130 }, switchRow: {
        flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: spacing.sm
    }, switchLabel: {
        fontSize: fontSizes[14], fontWeight: fontWeights.bold, color: colors.ink, textAlign: 'right'
    }, error: {
        color: colors.danger, backgroundColor: colors.dangerSoft, padding: spacing.md, borderRadius: radius.sm, textAlign: 'right', lineHeight: 21
    }, note: {
        color: colors.muted, fontSize: fontSizes[12], lineHeight: 19, textAlign: 'right'
    }, imageControls: {
        position: 'absolute', bottom: 3, left: 3, right: 3, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center'
    }, imageControl: {
        width: sizes.touchTarget, height: sizes.touchTarget, borderRadius: radius.pill, backgroundColor: colors.mediaControlOverlay, alignItems: 'center', justifyContent: 'center'
    }, disabled: { opacity: .6 }, center: {
        flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xl, gap: spacing.md
    }, categoryWrap: {
        flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm
    }, secondary: {
        alignItems: 'center', borderWidth: 1, borderColor: colors.brand, borderRadius: radius.md, padding: spacing.md, marginTop: spacing.sm
    }, secondaryText: {
        color: colors.brand, fontWeight: fontWeights.bold
    }, imageGrid: {
        flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md, marginTop: spacing.sm
    }, imageTile: {
        width: 148, height: 148, position: 'relative'
    }, previewImage: {
        width: 148, height: 148, borderRadius: radius.md, backgroundColor: colors.border
    }, removeImage: {
        position: 'absolute', top: 3, start: 3, width: sizes.touchTarget, height: sizes.touchTarget, borderRadius: radius.pill, backgroundColor: colors.danger, alignItems: 'center', justifyContent: 'center'
    }, removeImageText: {
        color: colors.onDanger, fontSize: fontSizes[22], fontWeight: fontWeights.bold, lineHeight: 25
    }, title: {
        color: colors.ink, fontWeight: fontWeights.bold, fontSize: fontSizes[17]
    }, muted: {
        color: colors.muted, fontSize: fontSizes[13], textAlign: 'center'
    }
});
