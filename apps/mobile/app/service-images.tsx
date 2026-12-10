import { getMobileImagePickerQuality } from '@/lib/connectivity-state';
import { AppImage } from '@/components/AppImage';
import { AppText as Text } from '@/components/ui/AppText';
import { useState } from 'react';
import { View } from 'react-native';
import { confirmAlert } from '@/lib/confirm';
import { router, useLocalSearchParams } from 'expo-router';
import { pushOnce } from '@/lib/navigation';
import * as ImagePicker from 'expo-image-picker';
import { useAuthSession, useAuthUser } from '@/features/auth/AuthContext';
import { fetchServiceListing, type ServiceListing } from '@/features/services/services.api';
import { removeServiceImage, reorderServiceImages, uploadServiceImages } from '@/features/services/service-management.api';
import { Badge, EmptyState, Notice, PageShell, PrimaryButton, SectionCard } from '@/components/ui';
import { normalizePickedImage } from '@/lib/normalize-image-asset';
import { spacing, radius } from '@/theme/tokens';
import { useAsyncResource } from '@/hooks/useAsyncResource';
export default function ServiceImagesScreen() {
    const p = useLocalSearchParams<{
        id: string | string[];
    }>();
    const id = Array.isArray(p.id) ? p.id[0] : p.id;
    const { user } = useAuthUser();
    const { accessToken, csrfToken } = useAuthSession();
    const [busy, setBusy] = useState(false);
    const [actionError, setActionError] = useState('');
    const resource = useAsyncResource<ServiceListing>(
        () => fetchServiceListing(id as string),
        {
            key: id ?? '',
            manual: !id,
            tag: 'service-images',
            mapError: (e) => (e instanceof Error && e.message ? e.message : 'تعذر تحميل صور الخدمة.'),
        },
    );
    const { data: item, loading, setData: setItem } = resource;
    const error = actionError || (!id ? 'معرّف الخدمة غير صالح.' : resource.error ?? '');
    const pick = async () => {
        if (!accessToken)
            return pushOnce('/login');
        if (!user?.emailVerified) {
            setActionError('أكد بريدك الإلكتروني قبل رفع صور الخدمة.');
            return;
        }
        const remaining = 10 - (item?.images?.length || 0);
        if (remaining <= 0) {
            setActionError('وصلت إلى الحد الأقصى وهو 10 صور.');
            return;
        }
        setBusy(true);
        setActionError('');
        try {
            const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
            if (!permission.granted)
                throw new Error('اسمح للتطبيق بالوصول إلى الصور.');
            const result = await ImagePicker.launchImageLibraryAsync({
                mediaTypes: ['images'], allowsMultipleSelection: true, selectionLimit: remaining, quality: getMobileImagePickerQuality()
            });
            if (result.canceled || !result.assets.length)
                return;
            const oversized = result.assets.find(a => a.fileSize && a.fileSize > 5 * 1024 * 1024);
            if (oversized)
                throw new Error('يجب ألا يتجاوز حجم كل صورة 5 ميغابايت.');
            setItem(await uploadServiceImages(id, result.assets.map(a => normalizePickedImage(a, 'service-image')), accessToken, csrfToken));
        }
        catch (e) {
            setActionError(e instanceof Error ? e.message : 'تعذر رفع الصور.');
        }
        finally {
            setBusy(false);
        }
    };
    const remove = async (url: string) => {
        if (!accessToken)
            return;
        setBusy(true);
        setActionError('');
        try {
            setItem(await removeServiceImage(id, url, accessToken, csrfToken));
        }
        catch (e) {
            setActionError(e instanceof Error ? e.message : 'تعذر حذف الصورة.');
        }
        finally {
            setBusy(false);
        }
    };
    const move = async (index: number, delta: -1 | 1) => {
        if (!accessToken || !item?.images)
            return;
        const next = [...item.images];
        const target = index + delta;
        if (target < 0 || target >= next.length)
            return;
        [next[index], next[target]] = [next[target], next[index]];
        setBusy(true);
        setActionError('');
        try {
            setItem(await reorderServiceImages(id, next, accessToken, csrfToken));
        }
        catch (e) {
            setActionError(e instanceof Error ? e.message : 'تعذر ترتيب الصور.');
        }
        finally {
            setBusy(false);
        }
    };
    return <PageShell title="صور الخدمة">{!accessToken ? <><Notice>سجّل الدخول لإدارة صور الخدمة.</Notice><PrimaryButton label="تسجيل الدخول" onPress={() => pushOnce('/login')}/></> : loading ? <Notice tone="muted">جارٍ تحميل الخدمة…</Notice> : error && !item ? <Notice>{error}</Notice> : item ? <><Text tone="ink" strong size={18}>{item.title}</Text><Notice tone="muted">يمكنك إضافة حتى 10 صور. استخدم الأسهم لتغيير ترتيب العرض؛ الصورة الأولى هي الغلاف.</Notice>{item.images?.length ? item.images.map((url, index) => <SectionCard key={`${url}-${index}`}><AppImage uri={url} style={{
        width: '100%', aspectRatio: 1.8, borderRadius: radius.control
    }} accessibilityLabel={index === 0 ? 'صورة الغلاف' : `صورة الخدمة ${index + 1}`}/><View style={{ alignItems: 'flex-start' }}><Badge label={index === 0 ? 'صورة الغلاف' : `الصورة ${index + 1}`} tone={index === 0 ? 'brand' : 'muted'} /></View><View style={{
        flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm
    }}><PrimaryButton label="↑ للأعلى" variant="secondary" disabled={index === 0 || busy} onPress={() => void move(index, -1)}/><PrimaryButton label="↓ للأسفل" variant="secondary" disabled={index === item.images!.length - 1 || busy} onPress={() => void move(index, 1)}/><PrimaryButton label="حذف" variant="danger" disabled={busy} onPress={() => confirmAlert('حذف الصورة', 'هل تريد حذف هذه الصورة؟', [{
            text: 'إلغاء', style: 'cancel'
        }, {
            text: 'حذف', style: 'destructive', onPress: () => void remove(url)
        }])}/></View></SectionCard>) : <EmptyState title="لا توجد صور للخدمة بعد" description="أضف صورة واضحة لتظهر كغلاف للخدمة." />}<PrimaryButton label="إضافة صور" onPress={() => void pick()} busy={busy} disabled={(item.images?.length || 0) >= 10}/><PrimaryButton label="العودة إلى تعديل الخدمة" variant="secondary" onPress={() => router.replace({
        pathname: '/service-editor', params: { id }
    })}/></> : null}{error && item ? <Notice>{error}</Notice> : null}</PageShell>;
}
