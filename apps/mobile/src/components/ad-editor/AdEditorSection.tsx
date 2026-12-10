import type { ComponentProps, ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { AppIcon } from '@/components/Icons';
import { CategoryIcon, categoryTone } from '@/components/CategoryIcon';
import { AppText, SectionCard, SectionHeader } from '@/components/ui';
import { formatNumber } from '@/lib/formatters';
import { radius, spacing } from '@/theme/tokens';

export function AdEditorSection({ step, title, subtitle, slug, icon, children }: {
  step: 1 | 2 | 3 | 4;
  title: string;
  subtitle: string;
  slug: string;
  icon?: ComponentProps<typeof AppIcon>['name'];
  children: ReactNode;
}) {
  const tone = categoryTone(slug);
  return (
    <SectionCard>
      <View style={styles.heading}>
        {icon ? (
          <View style={[styles.tile, { backgroundColor: tone.bg }]}>
            <AppIcon name={icon} size={20} color={tone.fg} />
          </View>
        ) : <CategoryIcon slug={slug} size={44} />}
        <View style={styles.headingText}>
          <AppText tone="brand" strong size={12}>الخطوة {formatNumber(step, 0)} من {formatNumber(4, 0)}</AppText>
          <SectionHeader title={title} subtitle={subtitle} />
        </View>
      </View>
      {children}
    </SectionCard>
  );
}

const styles = StyleSheet.create({
  heading: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  tile: { width: 44, height: 44, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
  headingText: { flex: 1, minWidth: 0, gap: spacing.xxs },
});
