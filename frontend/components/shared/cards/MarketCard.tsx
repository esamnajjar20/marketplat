import { Fragment } from 'react';
import type { ComponentType, ReactNode } from 'react';
import { BadgeCheck, Star } from 'lucide-react';
import IntentPrefetchLink from '@/components/navigation/IntentPrefetchLink';
import { SafeImage } from '@/components/shared/ui/SafeImage';
import { CardOfflineBadge } from './CardOfflineBadge';
import { CardRelativeTime } from './CardRelativeTime';
import {
  CARD_FLAT_BADGES,
  CARD_FLAT_BODY,
  CARD_FLAT_CITY,
  CARD_FLAT_LINK,
  CARD_FLAT_META,
  CARD_FLAT_PRICE,
  CARD_FLAT_PRICE_MUTED,
  CARD_FLAT_SEP,
  CARD_FLAT_TITLE,
  CARD_FOCUS,
  CARD_IMAGE_HOVER,
  CARD_IMAGE_SQUARE,
  CARD_PRESS,
  cardPlaceholderToneForId,
} from './cardTokens';
import {
  getListThumbnailUrl,
  getPlaceholderUrl,
  isCloudinaryUrl,
  PLACEHOLDER_SVG,
} from '@/lib/cloudinary';
import { cn } from '@/lib/utils';

export interface MarketCardProps {
  id: string;
  href: string;
  title: string;
  /** Raw (un-resized) first image URL; falsy → tinted placeholder with an icon. */
  imageSrc?: string | null;
  placeholderIcon: ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;
  priority?: boolean;

  /** Status pill on the image (top start corner). Already capped by the caller. */
  badges?: ReactNode[];
  /** Dim the image + show a centered overlay label (sold / out of stock). */
  dimmed?: boolean;
  overlayLabel?: string;
  /** Soft accent ring around the image (e.g. featured ad). */
  accent?: boolean;

  /** Price row. */
  price: string;
  /** True when no price was given: renders muted/small instead of a real price. */
  priceUnset?: boolean;
  /** Struck-through original price (discounts). */
  originalPrice?: string;
  /** Small note beside the price (e.g. قابل للتفاوض). Not shown by default callers. */
  priceNote?: string;
  /** Small line under the price (e.g. wholesale hint). */
  priceSub?: string;
  /** `ltr` for numeric prices, `auto` when the label itself is Arabic text. */
  priceDir?: 'ltr' | 'auto';

  /** Seller / store / provider. Only rendered as its own line when `showOwner` is set. */
  ownerName?: string;
  /** Renders a small verified check icon next to the title. */
  ownerVerified?: boolean;
  rating?: number | null;
  /** Facebook-style cards leave the seller to the detail page; opt in per context. */
  showOwner?: boolean;

  /** Meta line: city · extra · relative time. */
  city?: string | null;
  createdAt?: string | null;
  extraMeta?: ReactNode;

  /** Favorite button (absolutely positioned by the caller). */
  heart?: ReactNode;
  className?: string;
}

/**
 * One flat, Facebook-Marketplace-style card for ads, products and services.
 *
 * Every content type renders the same slots in the same order:
 *   square image (+badge, +overlay, +heart) → price → title (+verified check) → meta line
 * with the seller line as an opt-in extra (`showOwner`). Each caller only maps
 * its own data onto these slots, so a slot can never be "forgotten" for one type.
 *
 * Server-safe: the only client behaviour lives in the small CardOfflineBadge /
 * CardRelativeTime islands.
 */
export function MarketCard({
  id,
  href,
  title,
  imageSrc,
  placeholderIcon: PlaceholderIcon,
  priority = false,
  badges = [],
  dimmed = false,
  overlayLabel,
  accent = false,
  price,
  priceUnset = false,
  originalPrice,
  priceNote,
  priceSub,
  priceDir = 'ltr',
  ownerName,
  ownerVerified = false,
  rating,
  showOwner = false,
  city,
  createdAt,
  extraMeta,
  heart,
  className,
}: MarketCardProps) {
  // Square crop (Cloudinary c_fill + g_auto) so faces/products stay centred.
  const thumb = imageSrc ? getListThumbnailUrl(imageSrc, 400, 400) : PLACEHOLDER_SVG;
  const blurDataURL = imageSrc && isCloudinaryUrl(imageSrc) ? getPlaceholderUrl(imageSrc) : undefined;
  // The overlay already says "sold / unavailable": never repeat it as a pill.
  const showBadges = badges.length > 0 && !(dimmed && overlayLabel);

  const metaParts: ReactNode[] = [];
  if (city) {
    metaParts.push(
      <span key="city" className={CARD_FLAT_CITY}>
        {city}
      </span>,
    );
  }
  if (extraMeta) {
    metaParts.push(
      <span key="extra" className="min-w-0 truncate">
        {extraMeta}
      </span>,
    );
  }
  if (createdAt) metaParts.push(<CardRelativeTime key="time" date={createdAt} plain />);

  return (
    <article
      className={cn(
        'group relative h-full min-w-0 [content-visibility:auto] [contain-intrinsic-size:auto_240px]',
        className,
      )}
    >
      <IntentPrefetchLink
        href={href}
        prefetch={false}
        className={cn(CARD_FLAT_LINK, CARD_FOCUS, CARD_PRESS)}
      >
        <div
          className={cn(
            CARD_IMAGE_SQUARE,
            'flex items-center justify-center',
            !imageSrc && cardPlaceholderToneForId(id),
            accent && 'ring-2 ring-inset ring-accent/50',
          )}
        >
          {imageSrc ? (
            <SafeImage
              src={thumb}
              alt={title}
              fill
              className={cn('object-cover', CARD_IMAGE_HOVER, dimmed && 'opacity-60')}
              sizes="(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 25vw"
              priority={priority}
              loading={priority ? undefined : 'lazy'}
              {...(blurDataURL && { placeholder: 'blur' as const, blurDataURL })}
            />
          ) : (
            <PlaceholderIcon className="h-12 w-12 text-primary/50" aria-hidden={true} />
          )}
          <CardOfflineBadge />
          {dimmed && overlayLabel && (
            <div
              role="img"
              className="absolute inset-0 z-[1] flex items-center justify-center bg-foreground/35"
              aria-label={overlayLabel}
            >
              <span className="rounded-full bg-background/95 px-3 py-1 text-sm font-bold text-foreground">
                {overlayLabel}
              </span>
            </div>
          )}
          {showBadges && <div className={CARD_FLAT_BADGES}>{badges}</div>}
        </div>

        <div className={CARD_FLAT_BODY}>
          <div className="flex flex-wrap items-baseline gap-x-1.5">
            <span
              dir={priceDir}
              className={cn(
                priceUnset ? CARD_FLAT_PRICE_MUTED : CARD_FLAT_PRICE,
                dimmed && 'text-muted-foreground line-through',
              )}
            >
              {price}
            </span>
            {originalPrice && (
              <span dir="ltr" className="text-xs tabular-nums text-muted-foreground line-through">
                {originalPrice}
              </span>
            )}
            {priceNote && <span className="text-xs text-muted-foreground">{priceNote}</span>}
          </div>
          {priceSub && (
            <p dir="auto" className="text-xs leading-4 text-muted-foreground">
              {priceSub}
            </p>
          )}

          <div className="flex min-w-0 items-center gap-1">
            <h3 title={title} className={CARD_FLAT_TITLE}>
              {title}
            </h3>
            {ownerVerified && (
              <BadgeCheck className="h-3.5 w-3.5 shrink-0 text-primary" role="img" aria-label="موثّق" />
            )}
          </div>

          {showOwner && ownerName && (
            <p className="flex min-w-0 items-center gap-1 text-xs leading-5 text-muted-foreground">
              <span className="min-w-0 truncate" title={ownerName}>
                {ownerName}
              </span>
              {rating != null && (
                <span className="inline-flex shrink-0 items-center gap-0.5 font-medium text-foreground">
                  <Star className="h-3 w-3 fill-rating text-rating" aria-hidden />
                  {Number(rating).toFixed(1)}
                </span>
              )}
            </p>
          )}

          {metaParts.length > 0 && (
            <div className={CARD_FLAT_META}>
              {metaParts.map((part, i) => (
                <Fragment key={i}>
                  {i > 0 && (
                    <span aria-hidden className={CARD_FLAT_SEP}>
                      ·
                    </span>
                  )}
                  {part}
                </Fragment>
              ))}
            </div>
          )}
        </div>
      </IntentPrefetchLink>
      {heart}
    </article>
  );
}
