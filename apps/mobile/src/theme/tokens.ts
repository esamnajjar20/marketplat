/**
 * MarketPlat Design Tokens — UI/UX Refresh 2026-11
 * مصدر واحد للألوان، المسافات، الزوايا، الخطوط، والظلال.
 * لا تستخدم قيم hex أو أحجام خطوط مباشرة في الشاشات — مرّ من هنا.
 * الخطوط: Native يستخدم خط النظام لتجنّب تضمين ملفات خطوط إضافية؛ انظر DESIGN-SYSTEM-AR.md.
 *
 * تحسين شامل:
 * - لوحة ألوان أدق مع تباين أفضل وعمق بصري
 * - مقياس تايبو أوضح وهدوء أوزان الخط
 * - مسافات أكثر تنفسًا
 * - ظلال ناعمة متعددة المستويات
 * - أحجام تفاعلية موحّدة (touch targets)
 */

export const colors = {
  // نص — هوية سوق غزة الدافئة
  ink: '#0F172A',
  inkSecondary: '#334155',
  muted: '#5A6A80',
  mutedSoft: '#94A3B8',

  // علامة تجارية: زيتوني غني
  brand: '#07784F',
  brandDark: '#06603F',
  brandLight: '#34B27F',
  // نص عالي التباين على brandSoft (WCAG AA)
  brandOnSoft: '#06603F',
  brandSoft: '#E3F6EE',
  brandSoftActive: '#C4EBD9',
  brandMuted: '#5E9C73',

  // خلفيات: كريمي دافئ نظيف
  canvas: '#F4F6F8',
  canvasElevated: '#EEF1F5',
  surface: '#FFFFFF',
  surfaceSecondary: '#EEF1F5',

  // حدود
  border: '#E3E7ED',
  borderStrong: '#CBD2DC',
  borderSubtle: '#EDF0F4',
  // حدود أوضح لعناصر التحكم
  // 3:1 contrast against white/canvas surfaces for non-text controls.
  controlBorder: '#7E8C82',
  focus: '#07784F',
  focusRing: 'rgba(47, 107, 74, 0.28)',

  // Overlays للمحتوى فوق الوسائط
  mediaControlOverlay: 'rgba(255, 255, 255, 0.92)',
  mediaCounterOverlay: 'rgba(0, 0, 0, 0.58)',
  mediaCloseOverlay: 'rgba(0, 0, 0, 0.55)',
  fullscreenBackdrop: 'rgba(0, 0, 0, 0.96)',
  // نص خطأ فوق الخلفية الداكنة الثابتة (عارض القصص) — مقروء في كلا المظهرين.
  fullscreenDangerText: '#FFC0C0',
  modalBackdrop: 'rgba(28, 25, 23, 0.48)',
  storyProgressTrack: 'rgba(255, 255, 255, 0.32)',
  storyNavigationOverlay: 'rgba(0, 0, 0, 0.28)',

  // تمييز: تيراكوتا دافئة
  accent: '#C2410C',
  accentSoft: '#FFF1E6',
  accentBorder: '#FFD8B8',

  // حالات دلالية
  danger: '#C1443A',
  dangerSoft: '#FBEAE9',
  dangerBorder: '#FECACA',
  dangerText: '#9B2C2C',

  success: '#3D7A54',
  successSoft: '#E8F1EC',
  successBorder: '#B8D9C4',
  successText: '#1F4D33',

  info: '#4F46E5',
  infoSoft: '#EEF0FF',
  infoBorder: '#BFD4ED',
  infoText: '#1A3A5C',

  warning: '#D19A3D',
  warningText: '#9C4221',
  warningSoft: '#FAF0E1',
  warningBorder: '#FBD38D',

  onBrand: '#FFFFFF',
  onDanger: '#FDFBF7',

  // ثابت
  white: '#FFFFFF',
  black: '#000000',
  transparent: 'transparent',
} as const;

/** لوحة ألوان داكنة متوافقة مع مفاتيح الألوان الفاتحة. */
export const darkColors: ColorPalette = {
  ink: '#F5F3EF',
  inkSecondary: '#E4DED4',
  muted: '#BDB5A8',
  mutedSoft: '#91897F',
  brand: '#67C18C',
  brandDark: '#B2DFC0',
  brandLight: '#91CFA6',
  brandOnSoft: '#C6E9D2',
  brandSoft: '#1D3428',
  brandSoftActive: '#2B4B37',
  brandMuted: '#78B78E',
  canvas: '#141A17',
  canvasElevated: '#1D2520',
  surface: '#191F1C',
  surfaceSecondary: '#222D26',
  border: '#323E38',
  borderStrong: '#536257',
  borderSubtle: '#2B372F',
  controlBorder: '#829B89',
  focus: '#67C18C',
  focusRing: 'rgba(138, 202, 160, 0.30)',
  mediaControlOverlay: 'rgba(25, 31, 27, 0.94)',
  mediaCounterOverlay: 'rgba(0, 0, 0, 0.68)',
  mediaCloseOverlay: 'rgba(0, 0, 0, 0.62)',
  fullscreenBackdrop: 'rgba(0, 0, 0, 0.98)',
  fullscreenDangerText: '#FFC0C0',
  modalBackdrop: 'rgba(0, 0, 0, 0.68)',
  storyProgressTrack: 'rgba(255, 255, 255, 0.32)',
  storyNavigationOverlay: 'rgba(0, 0, 0, 0.36)',
  accent: '#DA8E62',
  accentSoft: '#3E291E',
  accentBorder: '#714B35',
  danger: '#BE4037',
  dangerSoft: '#3E201D',
  dangerBorder: '#744143',
  dangerText: '#FFC0C0',
  success: '#50A570',
  successSoft: '#1D3426',
  successBorder: '#426B4F',
  successText: '#C1E8CC',
  info: '#678FE4',
  infoSoft: '#1C2740',
  infoBorder: '#3B5C7A',
  infoText: '#C0DDF8',
  warning: '#DAA64E',
  warningText: '#FFD19A',
  warningSoft: '#40331C',
  warningBorder: '#76572E',
  onBrand: '#101814',
  onDanger: '#FBFAF8',
  white: '#FFFFFF',
  black: '#000000',
  transparent: 'transparent',
};

export type ColorPalette = { readonly [K in keyof typeof colors]: string };

/** Translucent chat-bubble overlays shared by both themes (same values as before centralization). */
export const messageOverlays = {
  quoteTintDark: 'rgba(0,0,0,0.08)',
  onBrandFaint: 'rgba(255,255,255,0.08)',
  onBrandSoft: 'rgba(255,255,255,0.10)',
  onBrandMedium: 'rgba(255,255,255,0.18)',
  onBrandStrong: 'rgba(255,255,255,0.35)',
} as const;

export const spacing = {
  xxs: 2,
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
  xxxl: 40,
  x4l: 48,
  x5l: 64,
  x6l: 80,
} as const;

export const radius = {
  xs: 6,
  sm: 12,
  md: 18,
  lg: 22,
  xl: 28,
  xxl: 32,
  pill: 999,
  control: 14,
  card: 20,
  modal: 16,
  shell: 20,
  hero: 24,
  button: 14,
  input: 14,
  chip: 999,
} as const;

/** أوزان الخط الموحّدة — لا تكتب '600'/'700' حرفيًا في الشاشات. */
// Native uses the Android/iOS system font intentionally; Web uses Cairo for its web-specific brand rendering.
export const fontWeights = {
  regular: '400',
  medium: '500',
  semibold: '600',
  bold: '700',
} as const;

/** أحجام الخط الموحدة */
export const fontSizes = {
  10: 10,
  11: 11,
  12: 12,
  13: 13,
  14: 14,
  15: 15,
  16: 16,
  17: 17,
  18: 18,
  20: 20,
  22: 22,
  24: 24,
  26: 26,
  28: 28,
  30: 30,
  32: 32,
  34: 34,
  40: 40,
} as const;

/**
 * مقياس تايبوغرافي احترافي وهادئ.
 * أوزان مخفّفة لتجنب الإحساس «الصاخب» على الموبايل.
 */
export const typography = {
  display: {
    fontSize: 30,
    fontWeight: '800' as const,
    lineHeight: 38,
    letterSpacing: -0.3,
  },
  title: {
    fontSize: 20,
    fontWeight: '700' as const,
    lineHeight: 28,
    letterSpacing: -0.2,
  },
  subtitle: {
    fontSize: 17,
    fontWeight: '600' as const,
    lineHeight: 24,
  },
  body: {
    fontSize: 15,
    fontWeight: '400' as const,
    lineHeight: 23,
  },
  bodyStrong: {
    fontSize: 15,
    fontWeight: '600' as const,
    lineHeight: 23,
  },
  caption: {
    fontSize: 13,
    fontWeight: '400' as const,
    lineHeight: 18,
  },
  captionStrong: {
    fontSize: 13,
    fontWeight: '600' as const,
    lineHeight: 18,
  },
  button: {
    fontSize: 16,
    fontWeight: '600' as const,
    lineHeight: 22,
  },
  label: {
    fontSize: 13,
    fontWeight: '600' as const,
    lineHeight: 18,
  },
  overline: {
    fontSize: 11,
    fontWeight: '600' as const,
    lineHeight: 16,
    letterSpacing: 0.3,
  },
  price: {
    fontSize: 18,
    fontWeight: '800' as const,
    lineHeight: 24,
  },
  // Product language aliases for screens that want explicit hierarchy names.
  screenTitle: {
    fontSize: 20,
    fontWeight: '700' as const,
    lineHeight: 28,
    letterSpacing: -0.2,
  },
  sectionTitle: {
    fontSize: 17,
    fontWeight: '600' as const,
    lineHeight: 24,
  },
  cardTitle: {
    fontSize: 15,
    fontWeight: '600' as const,
    lineHeight: 23,
  },
  supporting: {
    fontSize: 13,
    fontWeight: '400' as const,
    lineHeight: 18,
  },
  buttonLabel: {
    fontSize: 16,
    fontWeight: '600' as const,
    lineHeight: 22,
  },
} as const;

/** ظلال متدرجة ناعمة — بطاقات sm، عناصر مرتفعة md، نوافذ lg */
export const elevation = {
  none: {
    shadowColor: 'transparent',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0,
    shadowRadius: 0,
    elevation: 0,
  },
  xs: {
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 2,
    elevation: 1,
  },
  sm: {
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.07,
    shadowRadius: 14,
    elevation: 2,
  },
  md: {
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.10,
    shadowRadius: 24,
    elevation: 4,
  },
  lg: {
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.12,
    shadowRadius: 20,
    elevation: 8,
  },
  xl: {
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.15,
    shadowRadius: 28,
    elevation: 12,
  },
} as const;

/** ارتفاعات تفاعلية موحّدة */
export const sizes = {
  touchTarget: 44,
  touchTargetLg: 48,
  inputHeight: 52,
  textareaMinHeight: 128,
  buttonHeight: 52,
  buttonHeightSm: 40,
  headerHeight: 56,
  bottomNavHeight: 72,
  iconButton: 44,
  iconButtonSm: 36,
  avatarXs: 28,
  avatarSm: 36,
  avatarMd: 48,
  avatarLg: 64,
  avatarXl: 88,
  avatarHero: 104,
  // Interactive chips must meet the same 44dp minimum as other controls.
  chipHeight: 44,
  chipHeightLg: 48,
  cardImageRow: 100,
  cardImageGrid: 148,
  adImageWidth: 120,
  tabBarIcon: 24,
} as const;

/** مسافات سفلية موحّدة لمحتوى القوائم والنماذج (فوق شريط التنقل/لوحة الإجراءات). */
export const insets = {
  /** قوائم عادية تحت شريط التنقل السفلي. */
  listBottom: 96,
  /** نماذج ومحررات طويلة. */
  formBottom: 56,
  /** صفحات ملخّصة قصيرة. */
  pageBottom: 52,
} as const;

/** أدوار تخطيط الشاشة المشتركة؛ تُستخدم في PageShell وAppHeader وDetailScaffold. */
export const layout = {
  pageHorizontal: spacing.lg,
  pageVertical: spacing.lg,
  pageSectionGap: spacing.xl,
  pageHeaderMinHeight: sizes.headerHeight,
  pageHeaderHorizontal: spacing.lg,
  pageHeaderVertical: spacing.sm,
  pageHeaderActionGap: spacing.sm,
  detailSectionGap: spacing.lg,
} as const;

/** ثوابت تجربة المستخدم */
export const ux = {
  minTouch: 44,
  pressedOpacity: 0.72,
  disabledOpacity: 0.42,
  durationFast: 100,
  durationNormal: 200,
  durationSlow: 300,
  durationSpring: 400,
} as const;

/** ألوان بلاطات الأقسام (خلفية/أيقونة) */
export const categoryTones: Record<string, { bg: string; fg: string }> = {
  'books-education': { bg: '#EAF1FF', fg: '#2F5FD0' },
  'electronics': { bg: '#EEF0FF', fg: '#4F46E5' },
  'fashion': { bg: '#FFEAF2', fg: '#D6336C' },
  'furniture': { bg: '#FFF3E0', fg: '#C46A00' },
  'kids-toys': { bg: '#FFF8DB', fg: '#B58900' },
  'other': { bg: '#EEF1F5', fg: '#475569' },
  'phones': { bg: '#E4F7F1', fg: '#0A7F57' },
  'real-estate': { bg: '#FDEBEA', fg: '#C1443A' },
  'sports-hobbies': { bg: '#E6F6EF', fg: '#0A7F57' },
  'vehicles': { bg: '#E8F4FD', fg: '#0B7BB5' },
  fallback: { bg: '#EEF1F5', fg: '#475569' },
};
