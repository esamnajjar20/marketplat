import { Ionicons } from '@expo/vector-icons';
import { View } from 'react-native';
import { categoryTones } from '@/theme/tokens';

type Tone = { icon: keyof typeof Ionicons.glyphMap; bg: string; fg: string };

const ICONS: Record<string, keyof typeof Ionicons.glyphMap> = {
  'books-education': 'book-outline',
  'electronics': 'laptop-outline',
  'fashion': 'shirt-outline',
  'furniture': 'bed-outline',
  'kids-toys': 'game-controller-outline',
  'other': 'apps-outline',
  'phones': 'phone-portrait-outline',
  'real-estate': 'business-outline',
  'sports-hobbies': 'football-outline',
  'vehicles': 'car-sport-outline',
};

export function categoryTone(slug?: string | null): Tone {
  const key = slug && ICONS[slug] ? slug : 'fallback';
  return { icon: ICONS[key] ?? 'pricetag-outline', ...categoryTones[key] };
}

export function CategoryIcon({ slug, size = 56 }: { slug?: string | null; size?: number }) {
  const tone = categoryTone(slug);
  return (
    <View style={{ width: size, height: size, borderRadius: size * 0.32, backgroundColor: tone.bg, alignItems: 'center', justifyContent: 'center' }}>
      <Ionicons name={tone.icon} size={Math.round(size * 0.46)} color={tone.fg} />
    </View>
  );
}
