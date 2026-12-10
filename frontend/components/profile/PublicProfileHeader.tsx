import IntentPrefetchLink from '@/components/navigation/IntentPrefetchLink';
import { SafeImage } from '@/components/shared/ui/SafeImage';
import { MapPin, Star, ChevronLeft, BadgeCheck } from 'lucide-react';
import { getAvatarUrl } from '@/lib/cloudinary';
import { ROUTES } from '@/lib/constants';
import { ReportUserButtonGate } from '@/components/profile/ReportUserButtonGate';
import { BlockUserButtonGate } from '@/components/profile/BlockUserButtonGate';
import { ProfileBadges } from '@/components/profile/ProfileBadges';
import {
  PublicProfileAvatar,
  PublicProfileFollowAction,
  PublicProfileHeaderTopActions,
  PublicProfileMessageActions,
} from '@/components/profile/PublicProfileInteractive';
import type { PublicUser } from '@/types/user.types';
import {
  ENTITY_SHELL,
  ENTITY_BAND,
  ENTITY_GRID,
  ENTITY_IDENTITY,
  ENTITY_SIDE,
  ENTITY_STATS,
  ENTITY_STAT_TILE,
  ENTITY_STAT_VALUE,
  ENTITY_STAT_LABEL,
  ENTITY_ACTIONS_PRIMARY,
  ENTITY_ACTIONS_SECONDARY,
} from '@/components/shared/entity-page/entityPageTokens';

interface Props { user: PublicUser; }

/**
 * REDESIGN v2 — matches the approved "الملف الشخصي" mockup 1:1 on mobile:
 * soft band with back/share circles, gradient-ringed 92px avatar, name,
 * verified + member-since tags (plus the existing role badges), rating,
 * city, bio, 3-tile stats card (followers/following tiles link to their
 * lists), [follow | message] row, and a "متجره" row card. Desktop (lg+)
 * splits into identity (start) and stats/actions (end). Behavior and data
 * are unchanged (stories, presence, follow, block, report, edit).
 */
export function PublicProfileHeader({ user }: Props) {
  const seller = user.sellerProfile;
  const store = seller?.storeDetails ?? null;
  const rating = seller ? parseFloat(seller.averageRating) : 0;
  const memberYear = new Date(user.createdAt).getFullYear();

  const stats = [
    { value: user._count.ads, label: 'إعلان', href: null as string | null },
    { value: user.followStats.followers, label: 'متابع', href: `/profile/${user.id}/followers` },
    { value: user.followStats.following, label: 'أتابعهم', href: `/profile/${user.id}/following` },
  ];
  const tileCls = ENTITY_STAT_TILE;

  return (
    <div className="mx-auto w-full max-w-6xl">
      <section className={ENTITY_SHELL}>
        {/* الشريط العلوي */}
        <div aria-hidden="true" className={ENTITY_BAND} />
        <PublicProfileHeaderTopActions user={user} />

        <div className="relative z-10 pb-6 pt-[72px] lg:pb-8">
          <div className={`${ENTITY_GRID} px-4 lg:px-8`}>
            {/* الهوية */}
            <div className={ENTITY_IDENTITY}>
              <PublicProfileAvatar user={user} />

              <h1 className="mt-2.5 max-w-full break-words text-[23px] font-extrabold leading-snug text-foreground" dir="auto">{user.name}</h1>

              <div className="mt-2 flex flex-wrap items-center justify-center gap-2 lg:justify-start">
                {seller?.verified && (
                  <span className="inline-flex h-[26px] items-center gap-1 rounded-full bg-primary-soft px-2.5 text-xs font-bold text-primary-strong">
                    <BadgeCheck className="h-3.5 w-3.5" aria-hidden /> بائع موثّق
                  </span>
                )}
                <span className="inline-flex h-[26px] items-center rounded-full bg-surface-2 px-2.5 text-xs font-bold text-foreground/80">عضو منذ {memberYear}</span>
              </div>

              <ProfileBadges sellerProfile={seller} className="mt-2 lg:justify-start" />

              {seller && seller.totalRatings > 0 && (
                <span className="mt-2.5 inline-flex items-center gap-1 text-sm font-bold text-foreground">
                  <Star className="h-[15px] w-[15px] fill-rating text-rating" />
                  {rating.toFixed(1)}
                  <span className="font-normal text-muted-foreground">({seller.totalRatings} تقييم)</span>
                </span>
              )}

              {user.city && (
                <span className="mt-1.5 inline-flex items-center gap-1.5 text-sm-tight text-muted-foreground">
                  <MapPin className="h-4 w-4" aria-hidden />{user.city}
                </span>
              )}

              {user.bio && (
                <p className="mx-2 mt-2.5 w-full max-w-sm whitespace-pre-line break-words text-sm leading-relaxed text-muted-foreground lg:mx-0" dir="auto">{user.bio}</p>
              )}
            </div>

            {/* الإحصائيات والأزرار */}
            <div className={ENTITY_SIDE}>
              <div className={`${ENTITY_STATS} mt-4 lg:mt-0`}>
                {stats.map((t) => {
                  const inner = (
                    <>
                      <span className={ENTITY_STAT_VALUE}>{t.value}</span>
                      <span className={ENTITY_STAT_LABEL}>{t.label}</span>
                    </>
                  );
                  return t.href ? (
                    <IntentPrefetchLink key={t.label} href={t.href} className={`${tileCls} transition hover:bg-primary-soft`} prefetch={false}>{inner}</IntentPrefetchLink>
                  ) : (
                    <div key={t.label} className={tileCls}>{inner}</div>
                  );
                })}
              </div>

              <div className={ENTITY_ACTIONS_PRIMARY}>
                <PublicProfileFollowAction user={user} />
                <PublicProfileMessageActions user={user} />
              </div>

              {store && (
                <IntentPrefetchLink
                  href={ROUTES.storeDetail(store.id)}
                  className="mt-4 flex items-center gap-3 rounded-shell border border-border bg-card p-3 text-start shadow-sm transition hover:border-primary/30" prefetch={false}
                >
                  <span className="relative h-[52px] w-[52px] shrink-0 overflow-hidden rounded-card bg-primary-soft">
                    <SafeImage variant="avatar" src={getAvatarUrl(store.logoUrl ?? '', 96)} alt={store.name} fill className="object-cover" sizes="52px" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-xs font-bold text-primary">متجره</span>
                    <span className="block truncate text-card-title font-extrabold text-foreground">{store.name}</span>
                    <span className="block text-xs text-muted-foreground">{store._count.products} منتج · {store._count.followers} متابع</span>
                  </span>
                  <ChevronLeft className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
                </IntentPrefetchLink>
              )}

              <div className={`${ENTITY_ACTIONS_SECONDARY} justify-center border-0 pt-1 lg:justify-start`}>
                <BlockUserButtonGate targetUserId={user.id} targetUserName={user.name} />
                <ReportUserButtonGate targetUserId={user.id} />
              </div>
            </div>
          </div>

        </div>
      </section>
    </div>
  );
}
