/**
 * Card design tokens — shared visual language for Ad / Product / Service / Store cards.
 *
 * UX-IMPROVEMENT Phase 0 (2026-11-21):
 * - Stronger, more consistent hover/press/active feedback
 * - Clearer "price unset" treatment
 * - Slightly larger hit area for heart button
 * - Unified shadow tokens that work in both light and dark
 */
export const CARD_SHELL =
  'h-full w-full min-w-0 overflow-hidden rounded-2xl border border-border bg-card shadow-[0_1px_3px_hsl(var(--shadow-color)/0.06)] transition-[transform,box-shadow,border-color] duration-normal ease-standard';
export const CARD_BODY_DEFAULT = 'flex flex-1 flex-col gap-1.5 p-2 sm:gap-2 sm:p-3.5';
export const CARD_BODY_COMPACT = 'flex min-w-0 flex-1 flex-col gap-1.5 p-2 sm:gap-2 sm:p-3';
export const CARD_IMAGE_43 = 'relative aspect-[4/3] overflow-hidden bg-muted';
export const CARD_IMAGE_SHADE = 'pointer-events-none absolute inset-0 bg-gradient-to-t from-black/20 via-transparent to-black/[0.03]';
export const CARD_META_ITEM = 'inline-flex min-w-0 items-center gap-1.5 rounded-full bg-muted/65 px-2 py-1';
export const CARD_PRICE_ROW = 'flex min-h-6 flex-wrap items-center gap-1 sm:min-h-7 sm:gap-1.5';

export const CARD_IMAGE_LIST = 'relative aspect-auto h-28 w-28 shrink-0 overflow-hidden bg-muted sm:h-36 sm:w-44';

export function freshnessClass(now: number | null, createdAt: string): string {
  if (now === null) return 'text-muted-foreground';
  const ageHours = (now - new Date(createdAt).getTime()) / 3_600_000;
  return Number.isFinite(ageHours) && ageHours < 24 ? 'text-success' : 'text-muted-foreground';
}

export const TIME_PLACEHOLDER = '\u00A0';
/** Larger hit area for better touch targets on mobile (was -inset-1.5). */
export const HIT_AREA = "after:absolute after:-inset-2 after:content-['']";

/** Facebook-Marketplace style: at most ONE status pill on the image. */
export const CARD_MAX_BADGES = 1;
/** Stronger press feedback — more noticeable on touch devices. */
export const CARD_PRESS = 'active:scale-[0.98] active:brightness-[0.98] motion-reduce:active:scale-100 motion-reduce:active:brightness-100';
/** Unified hover: lift + warmer border + clearer shadow. Works with shadow-card-hover utility. */
export const CARD_HOVER =
  'hover:-translate-y-0.5 hover:border-primary/35 hover:shadow-[0_8px_20px_-4px_hsl(var(--shadow-color)/0.12),0_2px_6px_-2px_hsl(var(--shadow-color)/0.06)] motion-reduce:hover:translate-y-0';
export const CARD_FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2';
export const CARD_IMAGE_HOVER = 'transition-transform duration-normal ease-standard group-hover/card:scale-[1.03] motion-reduce:group-hover/card:scale-100';
/** Consistent favorite position across content cards. */
export const CARD_HEART_POSITION = 'absolute end-2 top-2 z-20';
/** Plain text fallback (kept for compatibility). Prefer CARD_PRICE_UNSET_CLASS for new code. */
export const CARD_PRICE_UNSET = 'السعر غير معلن';


export const CARD_HEART_BUTTON_BASE =
  'flex items-center justify-center rounded-full backdrop-blur transition-transform duration-fast ease-standard active:scale-90 disabled:opacity-60 motion-reduce:active:scale-100';
export const CARD_HEART_BUTTON_BG = 'bg-background/95 shadow-card';
export const CARD_HEART_ICON_FILLED = 'fill-rating text-rating';
export const CARD_HEART_ICON_OUTLINE = 'text-foreground/80';


/** Semantic primitives shared by every marketplace content-card family. */
export const CARD_TITLE = 'line-clamp-2 min-w-0 text-sm font-bold leading-5 text-foreground sm:leading-6';
/** Grid titles reserve two lines so price/metadata rows align across mixed card content. */
export const CARD_TITLE_GRID = `${CARD_TITLE} min-h-10 sm:min-h-12`;
/**
 * Flat "marketplace" grid card (Facebook-Marketplace style): square image,
 * no border / shadow / inner padding, three text lines (price, title, meta).
 * Used by MarketCard (ads, products, services) and its skeletons.
 */
export const CARD_IMAGE_SQUARE = 'relative aspect-square w-full overflow-hidden rounded-xl bg-muted';
export const CARD_FLAT_BODY = 'flex min-w-0 flex-col gap-0.5 pt-2';
/* Colors (AA on the page background, light mode): price primary 4.7:1, title foreground 16:1,
   city accent-muted 5.8:1, time muted-foreground 5.8:1 (success 6:1 when posted < 24h). */
export const CARD_FLAT_PRICE = 'text-base font-extrabold leading-6 tracking-tight tabular-nums text-primary';
export const CARD_FLAT_PRICE_MUTED = 'text-sm font-medium leading-6 text-muted-foreground';
export const CARD_FLAT_TITLE = 'line-clamp-1 min-w-0 break-words text-sm font-normal leading-5 text-foreground';
export const CARD_FLAT_CITY = 'min-w-0 truncate font-medium text-accent-muted';
export const CARD_FLAT_SEP = 'text-muted-foreground/50';
export const CARD_FLAT_META = 'flex min-w-0 flex-wrap items-center gap-x-1 text-xs leading-5 text-muted-foreground';
/** Top-start, clear of the 44px heart at top-end; the offline pill keeps bottom-start. */
export const CARD_FLAT_BADGES = 'absolute start-2 top-2 z-10 flex max-w-[calc(100%-3.75rem)] flex-col items-start gap-1';
/** Focus ring + press feedback for the flat card (no shell to carry them). */
export const CARD_FLAT_LINK = 'group/card flex h-full w-full min-w-0 flex-col rounded-xl';

export const CARD_SELLER_INITIAL = 'flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-primary-soft text-3xs font-extrabold text-primary';



export const CARD_MUTED_FOOTER = 'mt-auto flex min-h-5 min-w-0 flex-wrap items-center gap-1 border-t border-border/50 pt-1.5 text-2xs-tight text-muted-foreground sm:min-h-6 sm:gap-1.5 sm:pt-2 sm:text-xs';

/** Shared profile/service card primitives. Keep layout-specific geometry in each component. */
export const CARD_SHELL_SOFT = 'h-full min-w-0 overflow-hidden rounded-2xl border border-border bg-card shadow-[0_1px_3px_hsl(var(--shadow-color)/0.06)] transition-[box-shadow,border-color] duration-normal ease-standard';
export const CARD_AVATAR_FALLBACK = 'bg-primary/10 text-primary ring-1 ring-border/70';
export const CARD_BADGE_SUCCESS = 'inline-flex h-5 items-center gap-0.5 rounded-full bg-success/10 px-1.5 text-[10px] font-bold text-success';
export const CARD_BADGE_MUTED = 'inline-flex h-5 items-center rounded-full bg-muted px-2 text-[10px] font-bold text-muted-foreground';
export const CARD_COMPACT_ACTIONS = 'min-h-9 rounded-lg px-2.5 text-xs sm:min-h-10 sm:rounded-xl sm:px-3 sm:text-sm';


/** Shared geometry for loading placeholders so skeletons match real cards. */
export const CARD_SKELETON_SHELL = 'flex h-full min-w-0 flex-col';
export const CARD_SKELETON_MEDIA = 'relative aspect-square w-full overflow-hidden rounded-xl';
export const CARD_SKELETON_BODY = 'flex flex-1 flex-col gap-1.5 pt-2';
export const CARD_SKELETON_BODY_COMPACT = 'flex min-w-0 flex-1 flex-col gap-1.5 pt-2';



/** Warning-toned badge (e.g. "expiring soon") — strong text on soft/tint for AA. */
export const CARD_BADGE_WARNING = 'inline-flex h-5 items-center gap-0.5 rounded-full bg-warning-soft px-1.5 text-2xs font-bold text-warning-strong';


/** Shared, theme-aware placeholder surfaces for ad, product and service cards. */
export const CARD_PLACEHOLDER_SURFACES = [
  'bg-primary-soft',
  'bg-accent-soft',
  'bg-muted',
  'bg-info-soft',
  'bg-warning-soft',
  'bg-surface-2',
] as const;

/** Keep missing-image colors stable across every card type. */
export function cardPlaceholderToneForId(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) {
    hash = (hash + id.charCodeAt(i) * (i + 1)) % CARD_PLACEHOLDER_SURFACES.length;
  }
  return CARD_PLACEHOLDER_SURFACES[hash] ?? CARD_PLACEHOLDER_SURFACES[0];
}
