import type { ColorPalette } from '@/theme/tokens';
import { useAppTheme } from '@/theme/ThemeProvider';
import { formatDate as formatSharedDate } from '@/lib/formatters';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { useCallback, useRef, useState , useMemo} from 'react';
import { StyleSheet, View } from 'react-native';
import { PageShell, Notice, PrimaryButton, SectionCard, SkeletonList } from '@/components/ui';
import { confirmAlert } from '@/lib/confirm';
import { useFocusEffect } from 'expo-router';
import { pushOnce } from '@/lib/navigation';
import { useAuthUser } from '@/features/auth/AuthContext';
import { clearPublicCache, getPublicCacheStats, type PublicCacheStats } from '@/storage/public-cache';
import { hasMissingEncryptedDatabaseKey, resetEncryptedDatabaseAfterMissingKey } from '@/storage/encrypted-database';
import { clearPrivateCleanupFlag } from '@/features/auth/private-data-cleanup';
import { getAdDraftStorageSummary, type AdDraftStorageSummary } from '@/storage/ad-draft-store';
import { countUnownedOutboxMutations, listAllOutboxMutations, listPendingMarketplaceRequests, listPendingMarketplaceOrders, listPendingRequestOffers, listOfflineCreates, listChatMessagesForOwner, listChatMediaOutbox } from '@/storage/outbox-manager';
import { listPendingFavoriteStates } from '@/features/ads/favorites.store';
import { fontSizes, fontWeights, radius, spacing } from '@/theme/tokens';

type QueueStats = { pending: number; blockedLegacy: number; pendingFavorites: number };
function formatBytes(bytesValue: number): string {
  const bytes = Number.isFinite(bytesValue) ? Math.max(0, bytesValue) : 0; // UTF-8 serialized payload size; excludes SQLite/filesystem overhead.
  if (bytes < 1024) return `${bytes} بايت تقريبًا`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} كيلوبايت تقريبًا`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} ميغابايت تقريبًا`;
}
function formatDate(value: number | null): string {
  if (!value) return 'لا توجد بيانات';
  try { return formatSharedDate(value); }
  catch { return 'غير متاح'; }
}
function StatRow({ label, value, detail }: { label: string; value: string; detail?: string }) {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createThemeStyles(colors), [colors]);

  return <View style={styles.statRow}><View style={styles.statCopy}><Text style={styles.statLabel}>{label}</Text>{detail ? <Text style={styles.detail}>{detail}</Text> : null}</View><Text style={styles.statValue}>{value}</Text></View>;
}
export default function StorageScreen() {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createThemeStyles(colors), [colors]);

  const { user } = useAuthUser();
  const [cache, setCache] = useState<PublicCacheStats>({ entries: 0, sizeBytes: 0, newestSavedAt: null });
  const [drafts, setDrafts] = useState<AdDraftStorageSummary>({ drafts: 0, editDrafts: 0, sizeBytes: 0, newestUpdatedAt: null });
  const [queue, setQueue] = useState<QueueStats>({ pending: 0, blockedLegacy: 0, pendingFavorites: 0 });
  const [loading, setLoading] = useState(true);
  const [clearing, setClearing] = useState(false);
  const [resetting, setResetting] = useState(false);
  const resettingRef = useRef(false);
  const [resetAvailable, setResetAvailable] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const refresh = useCallback(async () => {
    setLoading(true); setError(''); setMessage('');
    try {
      const [cacheStats, draftStats, outbox, legacy, favoriteOps, others] = await Promise.all([
        getPublicCacheStats(),
        user?.id ? getAdDraftStorageSummary(user.id) : Promise.resolve({ drafts: 0, editDrafts: 0, sizeBytes: 0, newestUpdatedAt: null }),
        user?.id ? listAllOutboxMutations(user.id) : Promise.resolve([]),
        countUnownedOutboxMutations(),
        user?.id ? listPendingFavoriteStates(user.id) : Promise.resolve([]),
        // نفس مصادر شاشة «العمليات دون اتصال» كي لا يختلف العدد بين الشاشتين.
        user?.id
          ? Promise.all([
              listPendingMarketplaceRequests(user.id),
              listPendingMarketplaceOrders(user.id),
              listPendingRequestOffers(user.id),
              listOfflineCreates(user.id),
              listChatMessagesForOwner(user.id),
              listChatMediaOutbox(user.id),
            ]).then((lists) => lists.reduce((sum, list) => sum + list.length, 0))
          : Promise.resolve(0),
      ]);
      setCache(cacheStats); setDrafts(draftStats);
      setQueue({ pending: outbox.length + others, blockedLegacy: legacy, pendingFavorites: favoriteOps.length });
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر قراءة بيانات التخزين المحلي.');
      setResetAvailable(await hasMissingEncryptedDatabaseKey());
      return false;
    }
    finally { setLoading(false); }
  }, [user?.id]);
  useFocusEffect(useCallback(() => { void refresh(); }, [refresh]));
  const confirmResetLocalStorage = () => confirmAlert(
    'إعادة ضبط التخزين المحلي المشفر؟',
    'مفتاح تشفير قاعدة البيانات مفقود أو غير صالح. لا يمكن قراءة البيانات الموجودة فيها أو استعادتها دون المفتاح الصحيح. المتابعة ستحذف قاعدة البيانات المشفرة الحالية نهائيًا، بما فيها الطوابير والمسودات والمحتوى المحفوظ محليًا. لن نحذف أي نسخة ترحيل قديمة منفصلة إن وجدت.',
    [
      { text: 'إلغاء', style: 'cancel' },
      {
        text: 'حذف قاعدة البيانات وإنشاء مفتاح جديد',
        style: 'destructive',
        onPress: () => {
          if (resettingRef.current) return;
          resettingRef.current = true;
          setResetting(true);
          void resetEncryptedDatabaseAfterMissingKey()
            .then(async () => {
              await clearPrivateCleanupFlag();
              setResetAvailable(false);
              const refreshed = await refresh();
              if (!refreshed) throw new Error('أُعيد إنشاء قاعدة البيانات، لكن تعذرت قراءة التخزين بعدها. حاول مرة أخرى.');
              setMessage('تمت إعادة إنشاء التخزين المحلي المشفر. قد تستعيد عملية التهيئة بيانات من نسخة ترحيل قديمة إن كانت موجودة.');
            })
            .catch((e) => setError(e instanceof Error ? e.message : 'تعذرت إعادة ضبط التخزين المحلي.'))
            .finally(() => { resettingRef.current = false; setResetting(false); });
        },
      },
    ],
  );
  const clearCache = () => confirmAlert('مسح ذاكرة التخزين المؤقت', 'سيتم حذف البيانات العامة المؤقتة فقط. لن تُحذف المسودات أو العمليات غير المتصلة أو بيانات تسجيل الدخول.', [
    { text: 'إلغاء', style: 'cancel' },
    { text: 'مسح الذاكرة المؤقتة', style: 'destructive', onPress: () => {
      setClearing(true);
      void clearPublicCache().then(async () => {
        const refreshed = await refresh();
        if (!refreshed) throw new Error('تم تنفيذ طلب المسح لكن تعذر التحقق من النتيجة. أعد تحديث معلومات التخزين.');
        const verifiedStats = await getPublicCacheStats();
        setCache(verifiedStats);
        if (verifiedStats.entries !== 0) throw new Error('لم تصبح الذاكرة المؤقتة فارغة بعد المسح. حاول مرة أخرى.');
        setMessage('تم مسح الذاكرة المؤقتة بنجاح.');
      }).catch((e) => setError(e instanceof Error ? e.message : 'تعذر مسح الذاكرة المؤقتة.')).finally(() => setClearing(false));
    } },
  ]);
  return <PageShell title="التخزين والبيانات">
    <Text style={styles.intro}>إدارة البيانات المحلية في هذا الجهاز. الحجم هو عدد بايتات UTF-8 لنصوص JSON المخزنة، ويستثني فهارس SQLite ومساحة قاعدة البيانات الإضافية؛ لذلك هو تقدير لحجم المحتوى لا لحجم الملفات على القرص.</Text>
    <Notice tone="muted">قاعدة البيانات المحلية مشفرة باستخدام SQLCipher. أما الصور والوسائط المحفوظة كملفات داخل مساحة التطبيق الخاصة فلا تُشفّر بواسطة SQLCipher نفسه.</Notice>
    {error ? <Notice>{error}</Notice> : null}{message ? <Notice tone="success">{message}</Notice> : null}
    {loading ? <SectionCard><SkeletonList message="جارٍ قراءة التخزين…" count={2}/></SectionCard> : error ? <SectionCard><Text style={styles.loading}>تعذر قراءة الإحصاءات؛ لم نعرض أرقامًا افتراضية حتى لا تبدو كأن التخزين فارغ.</Text><PrimaryButton label="إعادة المحاولة" variant="secondary" onPress={() => void refresh()} />{resetAvailable ? <><Notice tone="warning">تأكدنا من وجود قاعدة مشفرة دون مفتاحها. لا تستخدم إعادة الضبط إلا بعد فهم أن البيانات المشفرة الحالية لن تكون قابلة للاسترجاع.</Notice><PrimaryButton label="إعادة ضبط التخزين المحلي المشفر" variant="danger" busy={resetting} onPress={confirmResetLocalStorage} /></> : null}</SectionCard> : <>
      <SectionCard>
        <Text style={styles.sectionTitle}>الذاكرة المؤقتة العامة</Text>
        <StatRow label="عناصر مخزنة" value={String(cache.entries)} />
        <StatRow label="الحجم التقديري" value={formatBytes(cache.sizeBytes)} />
        <StatRow label="آخر تحديث" value={formatDate(cache.newestSavedAt)} />
        <PrimaryButton label="مسح الذاكرة المؤقتة" variant="secondary" busy={clearing} onPress={clearCache} />
      </SectionCard>
      <SectionCard>
        <Text style={styles.sectionTitle}>مسودات الإعلانات</Text>
        <StatRow label="مسودات إنشاء" value={String(drafts.drafts)} />
        <StatRow label="مسودات تعديل" value={String(drafts.editDrafts)} />
        <StatRow label="الحجم التقديري" value={formatBytes(drafts.sizeBytes)} />
        <StatRow label="آخر حفظ" value={formatDate(drafts.newestUpdatedAt)} />
        <Notice tone="muted">تُحسب هنا مسودات الإعلانات فقط. مسودات النماذج الأخرى (مثل الخدمات) تُحفظ محليًا أيضًا ولا تظهر في هذه الأرقام. لا تُحذف أي مسودات عند مسح الذاكرة المؤقتة.</Notice>
      </SectionCard>
      <SectionCard>
        <Text style={styles.sectionTitle}>عمليات تنتظر المزامنة</Text>
        <StatRow label="عمليات الحساب الحالي" value={String(queue.pending)} detail="تشمل الإعلانات والطلبات والعروض والرسائل والمرفقات المنتظرة، وهي نفس العمليات في شاشة إدارة العمليات." />
        <StatRow label="تغييرات المفضلة المعلقة" value={String(queue.pendingFavorites)} />
        <StatRow label="عمليات قديمة بلا حساب معروف" value={String(queue.blockedLegacy)} detail="لا تُرسل تلقائيًا لحماية بيانات الحسابات." />
        <PrimaryButton label="إدارة العمليات دون اتصال" onPress={() => pushOnce('/offline-queue')} />
      </SectionCard>
      <SectionCard>
        <Text style={styles.sectionTitle}>إدارة البيانات</Text>
        <PrimaryButton label="المحتوى المحفوظ دون اتصال" variant="secondary" onPress={() => pushOnce('/saved-offline')} />
        <PrimaryButton label="عمليات البحث المحفوظة" variant="secondary" onPress={() => pushOnce('/saved-searches')} />
        <PrimaryButton label="الإعدادات" variant="secondary" onPress={() => pushOnce('/settings')} />
      </SectionCard>
    </>}
    <Pressable accessibilityRole="button" onPress={() => void refresh()} style={styles.refresh}><Text style={styles.refreshText}>تحديث معلومات التخزين</Text></Pressable>
  </PageShell>;
}
const createThemeStyles = (colors: ColorPalette) => StyleSheet.create({ intro: { textAlign: 'right', color: colors.muted, fontSize: fontSizes[14], lineHeight: 23 }, sectionTitle: { color: colors.ink, textAlign: 'right', fontWeight: fontWeights.bold, fontSize: fontSizes[16] }, statRow: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: spacing.md, paddingVertical: spacing.md, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border }, statCopy: { flex: 1, minWidth: 0, gap: spacing.xs }, statLabel: { textAlign: 'right', color: colors.ink, fontSize: fontSizes[14], fontWeight: fontWeights.bold }, statValue: { fontSize: fontSizes[13], fontWeight: fontWeights.bold, flexShrink: 1, maxWidth: '48%', textAlign: 'left', color: colors.brandOnSoft, backgroundColor: colors.brandSoft, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs, borderRadius: radius.sm }, detail: { textAlign: 'right', color: colors.muted, fontSize: fontSizes[12], lineHeight: 19 }, loading: { textAlign: 'center', color: colors.muted }, refresh: { minHeight: 44, justifyContent: 'center', padding: spacing.md, alignItems: 'center' }, refreshText: { color: colors.brand, fontWeight: fontWeights.bold } });
