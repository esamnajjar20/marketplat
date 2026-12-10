import { type TextStyle, type StyleProp } from 'react-native';
import { useAppTheme } from '@/theme/ThemeProvider';
import { Ionicons } from '@expo/vector-icons';

/**
 * مجموعة رموز نصية موحّدة للتطبيق (بدون تبعية مكتبة أيقونات).
 * استخدمها بدل إدخال أحرف عشوائية في الشاشات.
 */
export const glyphs = {
  home: '⌂',
  search: '⌕',
  add: '+',
  messages: '▤',
  account: '♙',
  back: '›',
  forward: '‹',
  chevronDown: '▾',
  chevronUp: '▴',
  close: '×',
  favorite: '♡',
  favoriteActive: '♥',
  share: '↗',
  store: '▣',
  service: '✦',
  product: '◇',
  notification: '◔',
  user: '♙',
  following: '↗',
  tag: '⌑',
  megaphone: '◁',
  chart: '▥',
  package: '□',
  clipboard: '▤',
  calendar: '▦',
  shield: '◇',
  wallet: '▣',
  check: '✓',
  checkDouble: '✓✓',
  warning: '!',
  menu: '☰',
  more: '⋯',
  settings: '⚙',
  help: '؟',
  refresh: '↻',
  privacy: '◈',
  info: 'ⓘ',
  image: '▧',
  audio: '♫',
  microphone: '♩',
  file: '▤',
  play: '▶',
  pause: 'Ⅱ',
  pin: '⌖',
  eye: '◉',
  star: '☆',
  ads: '▣',
  orders: '▤',
  logout: '↪',
  login: '→',
  call: '☎',
  whatsapp: '✆',
  time: '◔',
  trash: '⌫',
} as const;

export type GlyphName = keyof typeof glyphs;

const ionNames: Record<GlyphName, keyof typeof Ionicons.glyphMap> = {
  home: 'home-outline',
  search: 'search',
  add: 'add',
  messages: 'chatbubble-ellipses-outline',
  account: 'person-outline',
  back: 'chevron-forward',
  forward: 'chevron-back',
  chevronDown: 'chevron-down',
  chevronUp: 'chevron-up',
  close: 'close',
  favorite: 'heart-outline',
  favoriteActive: 'heart',
  share: 'share-social-outline',
  store: 'storefront-outline',
  service: 'construct-outline',
  product: 'cube-outline',
  notification: 'notifications-outline',
  user: 'person-outline',
  following: 'person-add-outline',
  tag: 'pricetag-outline',
  megaphone: 'megaphone-outline',
  chart: 'bar-chart-outline',
  package: 'cube-outline',
  clipboard: 'clipboard-outline',
  calendar: 'calendar-outline',
  shield: 'shield-checkmark-outline',
  wallet: 'wallet-outline',
  check: 'checkmark',
  checkDouble: 'checkmark-done',
  warning: 'warning-outline',
  menu: 'menu',
  more: 'ellipsis-horizontal',
  settings: 'options-outline',
  help: 'help-circle-outline',
  refresh: 'refresh',
  privacy: 'lock-closed-outline',
  info: 'information-circle-outline',
  image: 'image-outline',
  audio: 'musical-notes-outline',
  microphone: 'mic-outline',
  file: 'document-outline',
  play: 'play',
  pause: 'pause',
  pin: 'location-outline',
  eye: 'eye-outline',
  star: 'flame-outline',
  ads: 'albums-outline',
  orders: 'receipt-outline',
  logout: 'log-out-outline',
  login: 'log-in-outline',
  call: 'call-outline',
  whatsapp: 'logo-whatsapp',
  time: 'time-outline',
  trash: 'trash-outline',
};

export function AppIcon({
  name,
  size = 20,
  color: colorOverride,
  style,
}: {
  name: GlyphName;
  size?: number;
  color?: string;
  style?: StyleProp<TextStyle>;
}) {
  const { colors } = useAppTheme();
  const color = colorOverride ?? colors.ink;
  return <Ionicons name={ionNames[name]} size={size} color={color} style={style} />;
}
