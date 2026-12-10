import { useAppTheme } from '@/theme/ThemeProvider';
import { formatMoney } from '@/lib/formatters';
import { showToast } from '@/lib/toast';
import { AppIcon } from '@/components/Icons';
import { AppImage } from '@/components/AppImage';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { memo, useCallback, useRef } from 'react';
import { View } from 'react-native';

import { pushOnce } from '@/lib/navigation';
import { useAsyncResource } from '@/hooks/useAsyncResource';
import { listSavedOfflineResources, removeSavedOfflineResource, savedOfflineOwner, type SavedOfflineItem } from '@/storage/saved-offline';
import { useAuthUser } from '@/features/auth/AuthContext';
import { EmptyState, Notice, PrimaryButton, SectionCard } from '@/components/ui';
import { PageList } from '@/components/ui/PageList';
import { pickRemoteImageUri } from '@/lib/list-image';
import { fontSizes, radius, spacing, typography } from '@/theme/tokens';
import { formatSafeDate } from '@/lib/date-format';
import { BrandRefreshControl } from '@/components/ui/BrandRefreshControl';

const kindName = (kind: SavedOfflineItem['kind']) => kind === 'ad' ? 'إعلان' : kind === 'product' ? 'منتج' : 'متجر';
const savedGlyph = { ad: 'tag', product: 'product', store: 'store' } as const;
const dateLabel = (value: number) => formatSafeDate(value, 'dateTime');
const savedKey = (item: SavedOfflineItem) => `${item.kind}:${item.id}`;

const SavedRow = memo(function SavedRow({ item, onOpen, onRemove }: { item: SavedOfflineItem; onOpen: (item: SavedOfflineItem) => void; onRemove: (item: SavedOfflineItem) => void }) {
  const { colors } = useAppTheme();
  const __rawImages = Array.isArray(item.payload.images) ? item.payload.images : undefined;
  const firstImage = pickRemoteImageUri(__rawImages) ?? __rawImages?.find((value): value is string => typeof value === 'string');
  const description = typeof item.payload.description === 'string' ? item.payload.description : '';
  const rawPrice = item.payload.price;
  const priceNumber = typeof rawPrice === 'number' ? rawPrice : typeof rawPrice === 'string' && rawPrice.trim() !== '' ? Number(rawPrice) : NaN;
  const price = Number.isFinite(priceNumber) ? String(priceNumber) : '';
  const placeholder = <View style={{ width: 72, height: 72, borderRadius: radius.md, backgroundColor: colors.brandSoft, alignItems: 'center', justifyContent: 'center' }}><AppIcon name={savedGlyph[item.kind]} size={22} color={colors.brandOnSoft} /></View>;
  return (
    <SectionCard>
      <View style={{ flexDirection: 'row', gap: spacing.md, alignItems: 'flex-start' }}>
        {firstImage ? <AppImage uri={firstImage} variant="list" style={{ width: 72, height: 72, borderRadius: radius.md, backgroundColor: colors.border }} fallback={placeholder} /> : placeholder}
        <View style={{ flex: 1, minWidth: 0, gap: spacing.xs }}><Text tone="ink" strong size={15}>{item.title}</Text><Text tone="brand" strong size={12}>{kindName(item.kind)}{price ? ` · ${formatMoney(price)}` : ''}</Text>{description ? <Text numberOfLines={3} style={{ textAlign: 'right', color: colors.muted, fontSize: fontSizes[12], lineHeight: 18 }}>{description}</Text> : null}<Text tone="muted" size={11}>تاريخ الحفظ: {dateLabel(item.savedAt)}</Text></View>
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
        <PrimaryButton label="فتح التفاصيل" variant="secondary" onPress={() => onOpen(item)} />
        <PrimaryButton label="إزالة الحفظ" variant="danger" onPress={() => onRemove(item)} />
      </View>
    </SectionCard>
  );
});

export default function SavedOfflineScreen() {
  const { colors } = useAppTheme();
  const { user } = useAuthUser();
  const owner = savedOfflineOwner(user?.id);

  const resource = useAsyncResource<SavedOfflineItem[]>(() => listSavedOfflineResources(owner), {
    key: owner,
    tag: 'saved-offline',
    initialData: [],
    mapError: (e) => (e instanceof Error ? e.message : 'تعذر قراءة المحتوى المحفوظ.'),
  });
  const { setData: setItems, reload } = resource;
  const items = resource.data ?? [];
  const loading = resource.loading;
  const error = resource.error ?? '';
  const load = useCallback(() => reload(), [reload]);
  const removing = useRef(new Set<string>());
  const remove = useCallback((item: SavedOfflineItem) => { const key = savedKey(item); if (removing.current.has(key)) return; removing.current.add(key); void removeSavedOfflineResource(owner, item.kind, item.id).then(() => { setItems((current) => (current ?? []).filter((row) => row.id !== item.id || row.kind !== item.kind)); void reload({ soft: true }); showToast('تمت إزالة النسخة المحفوظة', 'يمكنك حفظ المحتوى دون اتصال مرة أخرى من صفحة التفاصيل.', 'success'); }).catch((e) => showToast('تعذر الإزالة', e instanceof Error ? e.message : 'حاول مرة أخرى.', 'error')).finally(() => { removing.current.delete(key); }); }, [setItems, reload, owner]);
  const open = useCallback((item: SavedOfflineItem) => pushOnce(item.kind === 'ad' ? { pathname: '/ads/[id]', params: { id: item.id } } : item.kind === 'product' ? { pathname: '/products/[id]', params: { id: item.id } } : { pathname: '/stores/[id]', params: { id: item.id } }), []);
  const renderItem = useCallback(({ item }: { item: SavedOfflineItem }) => <SavedRow item={item} onOpen={open} onRemove={remove} />, [open, remove]);
  return <PageList
    refreshControl={<BrandRefreshControl refreshing={resource.refreshing} onRefresh={() => void resource.reload({ soft: true })} />}
    title="المحتوى المحفوظ دون اتصال"
    right={<Pressable accessibilityRole="button" onPress={() => void load()} style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}><Text style={{ color: colors.brand, ...typography.captionStrong }}>تحديث</Text></Pressable>}
    data={items}
    keyExtractor={savedKey}
    renderItem={renderItem}
    header={<>
      <Notice tone="muted">هذه القائمة منفصلة عن الكاش التلقائي، وتحتفظ بنسخة تفاصيل ومراجع الصور التي تم تنزيلها بنجاح. تبقى صلاحية البيانات النصية مرتبطة بوقت الحفظ.</Notice>
      {loading ? <SectionCard><Text style={{ textAlign: 'center', color: colors.muted }}>جارٍ قراءة المحتوى المحفوظ…</Text></SectionCard> : null}
      {error ? <SectionCard><Notice>{error}</Notice><PrimaryButton label="إعادة المحاولة" onPress={() => void load()} /></SectionCard> : null}
      {!loading && !error && items.length === 0 ? <EmptyState title="لا يوجد محتوى محفوظ" description="افتح تفاصيل إعلان أو منتج واضغط «حفظ دون اتصال» لإضافة نسخة مستقلة هنا." /> : null}
    </>}
  />;
}
