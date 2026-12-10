import { useLocalSearchParams } from 'expo-router';
import { StyleSheet, View } from 'react-native';
import { pushOnce } from '@/lib/navigation';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  PageShell,
  PrimaryButton,
  SectionCard,
  SectionHeader,
} from '@/components/ui';
import { CategoryIcon } from '@/components/CategoryIcon';
import { CategoryGrid } from '@/components/categories/CategoryDirectoryUI';
import { categoryName, findAdCategory } from '@/components/categories/category-directory';
import { spacing } from '@/theme/tokens';
import { fetchPublicCategories } from '@/features/categories/categories.api';
import { useAsyncResource } from '@/hooks/useAsyncResource';

function openCategory(id: string) {
  pushOnce({ pathname: '/categories/[id]', params: { id } });
}

export default function CategoryDetailScreen() {
  const params = useLocalSearchParams<{ id?: string | string[] }>();
  const id = Array.isArray(params.id) ? params.id[0] : params.id;
  const {
    data: result,
    error,
    reload,
  } = useAsyncResource(
    async () => ({ detail: findAdCategory(await fetchPublicCategories(), id ?? '') }),
    { key: id ?? '', manual: !id, tag: 'category-detail' },
  );
  const detail = result?.detail;
  const parent = detail?.parent;
  const name = detail ? categoryName(detail.category) : 'التصنيف';
  const slug = detail?.parent?.slug ?? detail?.category.slug;

  return (
    <PageShell title={name}>
      {id && !result && !error ? (
        <LoadingState message="جارٍ تحميل التصنيف…" />
      ) : error ? (
        <ErrorState title="تعذر تحميل التصنيف" description={error} onAction={() => void reload()} />
      ) : !detail ? (
        <EmptyState
          icon="tag"
          title="التصنيف غير متاح"
          description="ربما تغيّر التصنيف أو لم يعد متاحًا في السوق."
          actionLabel="كل التصنيفات"
          onAction={() => pushOnce('/categories')}
        />
      ) : (
        <>
          <SectionCard style={styles.hero}>
            <View style={styles.heroHeading} accessible={false}>
              <View accessible={false} importantForAccessibility="no-hide-descendants">
                <CategoryIcon slug={slug} size={64} />
              </View>
              <View style={styles.heroCopy}>
                <SectionHeader
                  title={name}
                  subtitle={parent ? `ضمن ${categoryName(parent)}` : 'إعلانات السوق حسب التصنيف'}
                />
              </View>
            </View>
            <PrimaryButton
              label="عرض إعلانات التصنيف"
              onPress={() =>
                pushOnce({
                  pathname: '/search',
                  params: { categoryId: detail.category.id, type: 'ads' },
                })
              }
            />
          </SectionCard>
          {detail.children.length ? (
            <View style={styles.subcategories}>
              <SectionHeader title="التصنيفات الفرعية" subtitle="اختر قسمًا للوصول إلى إعلاناته." />
              <CategoryGrid
                items={detail.children.map((child) => ({ ...child, slug }))}
                onOpen={openCategory}
              />
            </View>
          ) : null}
          {parent ? (
            <PrimaryButton
              label={`الانتقال إلى ${categoryName(parent)}`}
              variant="secondary"
              onPress={() => openCategory(parent.id)}
            />
          ) : null}
          <PrimaryButton
            variant="ghost"
            label="البحث عن محتوى مشابه"
            onPress={() => pushOnce({ pathname: '/search', params: { q: name } })}
          />
        </>
      )}
    </PageShell>
  );
}

const styles = StyleSheet.create({
  hero: { gap: spacing.lg },
  heroHeading: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  heroCopy: { flex: 1, minWidth: 0 },
  subcategories: { gap: spacing.md },
});
