import { reportBackgroundFailure } from '../../../shared/jobs/backgroundTask';
import { usersRepository, SafeUser, PublicUser } from './users.repository';
import { hashPassword, comparePassword } from '../../../shared/auth/hash';
import { UpdateProfileInput, UpdateNotificationPreferencesInput } from './users.validation';
import { NotFoundError } from '../../../shared/errors/NotFoundError';
import { ForbiddenError } from '../../../shared/errors/ForbiddenError';
import { BadRequestError } from '../../../shared/errors/BadRequestError';
import { userCache } from '../../../shared/cache/userCache';
import { bootstrapCache } from '../../../shared/cache/bootstrapCache';
import {
  getCachedUserProfile,
  getCachedUserProfileWithStatus,
} from '../../../shared/cache/userProfileCache';
import { tokenStore } from '../../../shared/auth/tokenStore';
import { getTokenRemainingTTL } from '../../../shared/auth/jwt';
import { auditLog, AuditEvent } from '../../../shared/audit/auditLog';
import { activityService, activityTemplates } from '../../engagement/activity';
import { adsService } from '../../classifieds/ads/ads.service'; // A-01: use service facade, not repository
import { buildPaginationMeta } from '../../../shared/http/pagination';
import { prisma } from '../../../config/prisma';
import { AdStatus, FollowTargetType } from '@prisma/client';
import { uploadAvatar } from '../../../config/cloudinary';
import {
  extractCloudinaryPublicId,
  cleanupUploadedImages,
  deleteCloudinaryAsset,
  queueCloudinaryAssetCleanupBatch,
} from '../../../shared/media/cloudinaryHelpers';
import { presence } from '../../../shared/realtime/presence';
import { followsService } from '../../engagement/follows/follows.service';
import { blockedUsersService } from '../../trust/blocked-users';
import { notificationsService } from '../../engagement/notifications/notifications.service';
import { conversationsService } from '../../engagement/conversations/conversations.service';
import { sellersService } from '../sellers/sellers.service';
import { storesService } from '../../commerce/stores/stores.service';
import { serviceProvidersService } from '../../services/service-providers/service-providers.service';
import { favoritesService } from '../../engagement/favorites/favorites.service';
import { ALL_PUBLIC_LIST_NAMESPACES } from '../../../shared/cache/publicListCache';
import { invalidateCache } from '../../../shared/cache/serverCacheInvalidation';

export const usersService = {
  /** PATCH /users/me/presence — heartbeat. No DB write, no response
   * body beyond the envelope; see presence.touch's own doc comment for
   * why this is fire-and-forget from the caller's point of view. */
  touchPresence: async (userId: string): Promise<void> => {
    await presence.touch(userId);
  },

  /** GET /users/presence?ids=... — bulk online lookup for however many
   * user IDs the caller's current view needs a dot for. Only the caller
   * themself and users they share a conversation with are returned; any other
   * id is omitted so the endpoint cannot be used to probe arbitrary users. */
  getPresence: async (
    viewerId: string,
    userIds: string[]
  ): Promise<Record<string, { online: boolean; lastSeenAt: string | null }>> => {
    const others = userIds.filter(id => id !== viewerId);
    const peerIds = await usersRepository.findConversationPeerIds(viewerId, others);
    const allowed = userIds.filter(id => id === viewerId || peerIds.includes(id));
    return presence.getPresence(allowed);
  },

  /**
   * Viewer-specific state used together by the public-profile header. This
   * intentionally combines only the two lightweight lookups that render in
   * the same header; stories and profile content remain independently lazy.
   */
  getProfileInteractionState: async (viewerId: string, profileUserId: string) => {
    const target = await usersRepository.findPublicById(profileUserId);
    if (!target || !target.isActive || target.sellerProfile?.suspended) {
      throw new ForbiddenError('This account is blocked or unavailable.', 'PUBLIC_ACCOUNT_BLOCKED');
    }
    if (viewerId === profileUserId) {
      return {
        following: false,
        online: false,
        lastSeenAt: null as string | null,
        isBlockedByMe: false,
        interactionRestricted: false,
      };
    }
    const [following, presenceById, isBlockedByMe, interactionRestricted] = await Promise.all([
      followsService.status(viewerId, FollowTargetType.USER, profileUserId),
      presence.getPresence([profileUserId]),
      blockedUsersService.isBlockedBy(viewerId, profileUserId),
      blockedUsersService.isBlockedEitherDirection(viewerId, profileUserId),
    ]);
    const profilePresence = presenceById[profileUserId];
    return {
      following,
      online: profilePresence?.online ?? false,
      lastSeenAt: profilePresence?.lastSeenAt ?? null,
      isBlockedByMe,
      // Deliberately direction-neutral: never disclose which party created
      // the block, only that social interaction is unavailable.
      interactionRestricted,
    };
  },

  getMeWithCacheStatus: async (userId: string) =>
    getCachedUserProfileWithStatus(userId, async () => {
      const user = await usersRepository.findById(userId);
      if (!user) throw new NotFoundError('User not found', 'USER_NOT_FOUND');
      return user;
    }),

  getMe: async (userId: string): Promise<SafeUser> =>
    getCachedUserProfile(userId, async () => {
      const user = await usersRepository.findById(userId);
      if (!user) throw new NotFoundError('User not found', 'USER_NOT_FOUND');
      return user;
    }),

  /**
   * GET /users/me/bootstrap — one round-trip for post-login shell data
   * that used to fire as separate /me, unread-count×2, notifications,
   * seller profile/attention, ad stats, and favorites page-1 requests.
   * Each field is independently best-effort (null on soft failure) so a
   * single downstream outage cannot blank the whole shell.
   */
  getBootstrap: async (userId: string) => {
    // BOOTSTRAP-CACHE-01: serve the assembled payload from the short
    // Redis cache when present (see bootstrapCache.ts for the TTL +
    // invalidation model). The fan-out below costs ~15-20 uncached
    // Prisma queries and runs on every page load.
    const cached = await bootstrapCache.get<Awaited<ReturnType<typeof compute>>>(userId);
    if (cached) return cached;

    return computeAndCache();

    async function computeAndCache() {
      const payload = await compute();
      // Fire-and-forget: a cache write failure must never delay or fail
      // the response (bootstrapCache.set already logs + swallows).
      void bootstrapCache.set(userId, payload);
      return payload;
    }

    async function compute() {
    const me = await usersService.getMe(userId);

    const soft = async <T>(fn: () => Promise<T>): Promise<T | null> => {
      try {
        return await fn();
      } catch {
        return null;
      }
    };

    const [
      notificationsUnread,
      conversationsUnread,
      notifications,
      sellerProfile,
      sellerAttention,
      adStats,
      favorites,
      store,
      serviceProvider,
    ] = await Promise.all([
      soft(() => notificationsService.getUnreadCount(userId)),
      soft(async () => (await conversationsService.getUnreadCount(userId)).count),
      soft(() => notificationsService.getMyNotifications(userId, { page: 1, limit: 10 })),
      soft(() => sellersService.getMySellerProfile(userId)),
      soft(() => sellersService.getMyAttention(userId)),
      soft(() => adsService.getMyStats(userId)),
      soft(() => favoritesService.getMyFavorites(userId, { page: 1, limit: 20 })),
      soft(() => storesService.getMyStore(userId)),
      soft(() => serviceProvidersService.getMyServiceProvider(userId)),
    ]);

    return {
      me,
      notificationsUnread: notificationsUnread ?? 0,
      conversationsUnread: conversationsUnread ?? 0,
      notifications,
      sellerProfile,
      sellerAttention,
      adStats,
      favorites,
      store,
      serviceProvider,
    };
    }
  },

  // UNIFIED-PROFILE: a suspended seller's ratings/verification history
  // stays visible elsewhere in the admin/own-profile views (see
  // schema.prisma's comment on SellerProfile.suspended), but this is the
  // public /profile/:id — same reasoning as sellersService never exposing
  // a suspended seller's storefront to new business. Hide sellerProfile
  // entirely rather than partially, so the frontend never has to special-case
  // a "suspended seller" tab state it has no design for.
  getUserById: async (requestedId: string): Promise<PublicUser> => {
    let user = await usersRepository.findPublicById(requestedId);
    if (!user) {
      // FIX PROFILE-ID-RESOLVE-01: accept a ServiceProviderDetails.id / SellerProfile.id
      // and resolve it to the owning user (see repository method for the why).
      const ownerId = await usersRepository.resolveUserIdByProfileId(requestedId);
      if (ownerId && ownerId !== requestedId) {
        user = await usersRepository.findPublicById(ownerId);
      }
    }
    if (!user) throw new NotFoundError('User not found', 'USER_NOT_FOUND');
    if (!user.isActive || user.sellerProfile?.suspended) {
      throw new ForbiddenError('This account is blocked or unavailable.', 'PUBLIC_ACCOUNT_BLOCKED');
    }
    const id = user.id; // always the real User.id from here on
    const [followersCount, followingCount] = await Promise.all([
      prisma.follow.count({ where: { targetType: 'USER', targetId: id } }),
      prisma.follow.count({ where: { followerId: id, targetType: 'USER' } }),
    ]);
    // SEC-LEAK-01: strip PII fields from the public profile projection.
    //   sellerProfile.paymentMethods → bank/jawwal/palpay account numbers
    //     ("بنك فلسطين 0598398815") — must never be exposed to anonymous
    //     visitors or other users. Owners still receive them from
    //     GET /users/me via SafeUser (a separate, authenticated path).
    //   serviceProviderDetails.contactPhone → the service provider's direct
    //     phone — the intended contact channel is in-app messaging, not a
    //     public phone number; the same rationale that already hides it on
    //     /service-providers (service-providers.service.ts).
    // If a future feature needs to expose payment methods to a specific
    // viewer, gate it on a real authorization check (owner/blocked/etc)
    // rather than undoing this strip.
    const sellerProfile =
      user.sellerProfile && !user.sellerProfile.suspended
        ? {
            ...user.sellerProfile,
            paymentMethods: [] as typeof user.sellerProfile.paymentMethods,
            serviceProviderDetails: user.sellerProfile.serviceProviderDetails
              ? {
                  ...user.sellerProfile.serviceProviderDetails,
                  contactPhone: '',
                }
              : null,
          }
        : null;
    return {
      id: user.id,
      name: user.name,
      city: user.city,
      bio: user.bio,
      avatarUrl: user.avatarUrl,
      createdAt: user.createdAt,
      _count: user._count,
      followStats: { followers: followersCount, following: followingCount },
      sellerProfile,
    };
  },

  getUserAds: async (userId: string, query: { page?: number; limit?: number }) => {
    const user = await usersRepository.findPublicById(userId);
    if (!user) throw new NotFoundError('User not found', 'USER_NOT_FOUND');
    if (!user.isActive || user.sellerProfile?.suspended) {
      throw new ForbiddenError('This account is blocked or unavailable.', 'PUBLIC_ACCOUNT_BLOCKED');
    }
    const page = query.page || 1;
    const limit = query.limit || 20;
    // S-05: statusFilter pushed to DB — total now only counts ACTIVE ads
    // Previously filtering in app layer caused total to include SOLD ads (info leak)
    const { ads, total } = await adsService.getUserAdsForProfile(userId, { page, limit });
    return { items: ads, meta: buildPaginationMeta(total, page, limit) };
  },

  updateMe: async (userId: string, input: UpdateProfileInput): Promise<SafeUser> => {
    const user = await usersRepository.findById(userId);
    if (!user) throw new NotFoundError('User not found', 'USER_NOT_FOUND');
    if (input.phone && input.phone !== user.phone) {
      const existing = await usersRepository.findByPhone(input.phone);
      if (existing) throw new BadRequestError('Phone number already in use');
    }
    // FEAT-GOOGLE-COMPLETE-PROFILE: this is the same PATCH /users/me
    // the /complete-profile page submits to, so a non-empty name being
    // provided here IS the completion signal (city is optional) — clear
    // the flag in the same write rather than adding a dedicated endpoint.
    // Never re-sets it true; only ever moves false->false or true->false.
    const updateData = input.name ? { ...input, needsProfileCompletion: false } : input;
    const updated = await usersRepository.update(userId, updateData);
    await userCache.invalidate(userId);

    // Gap #10: fire-and-forget, see activityService.record()'s own doc
    // comment.
    activityService.record({ userId, ...activityTemplates.profileUpdated() });

    return updated;
  },

  /**
   * previously NotificationSettingsForm.tsx's save button
   * had nothing to call — this is the first time these preferences are
   * actually persisted anywhere.
   */
  updateNotificationPreferences: async (
    userId: string,
    input: UpdateNotificationPreferencesInput
  ): Promise<SafeUser> => {
    const user = await usersRepository.findById(userId);
    if (!user) throw new NotFoundError('User not found', 'USER_NOT_FOUND');
    const updated = await usersRepository.updateNotificationPreferences(userId, input);
    await userCache.invalidate(userId);
    return updated;
  },

  /**
   * Password-based step-up authentication for account deletion. OAuth-only
   * users use the dedicated Google callback flow in auth.controller.ts,
   * which validates the linked Google subject and the live refresh session.
   */
  deleteMeWithReauth: async (userId: string, currentPassword: string): Promise<void> => {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, passwordHash: true, isActive: true },
    });
    if (!user || !user.isActive) throw new NotFoundError('User not found', 'USER_NOT_FOUND');
    if (!user.passwordHash) {
      throw new BadRequestError(
        'This account has no local password. Re-authentication with the linked identity provider is required.',
        'OAUTH_REAUTH_REQUIRED'
      );
    }
    const valid = await comparePassword(currentPassword, user.passwordHash);
    if (!valid) {
      throw new BadRequestError('Current password is incorrect', 'CURRENT_PASSWORD_INVALID');
    }
    await usersService.deleteMe(userId);
  },

  // D-01: cascade ACTIVE ads to DELETED + S-04: revoke all tokens.
  // This is an internal operation; HTTP controllers must complete a
  // password or linked-provider re-authentication step before calling it.
  deleteMe: async (userId: string): Promise<void> => {
    const user = await usersRepository.findById(userId);
    if (!user) throw new NotFoundError('User not found', 'USER_NOT_FOUND');

    // Collect Cloudinary public IDs owned by this account: avatar, ads,
    // store products, provider listings, store branding and attached request
    // images. Before this, account deletion only flipped isActive=false
    // and DELETED their ACTIVE ads; the underlying images kept living
    // on Cloudinary indefinitely, at the operator's cost and in
    // violation of the deletion promise the user just made. Same
    // best-effort treatment as uploadAvatar's own cleanup: a Cloudinary
    // failure must never block the deletion itself (the DB state is
    // the source of truth, the images are recoverable from the audit
    // trail if a cleanup is ever needed later).
    const [adImages, products, serviceListings, serviceRequests, requests, stores, collections, stories, offlineImageOperations, directUploadIntents, sellerProfile, serviceProvider] = await Promise.all([
      prisma.ad.findMany({ where: { userId }, select: { images: true } }),
      prisma.product.findMany({
        where: { store: { sellerProfile: { userId } } },
        select: { images: true },
      }),
      prisma.serviceListing.findMany({
        where: { provider: { sellerProfile: { userId } } },
        select: { images: true },
      }),
      prisma.serviceRequest.findMany({ where: { customerId: userId }, select: { attachedImages: true } }),
      prisma.request.findMany({ where: { customerId: userId }, select: { attachedImages: true } }),
      prisma.storeDetails.findMany({
        where: { sellerProfile: { userId } },
        select: { logoUrl: true, coverImageUrl: true },
      }),
      prisma.storeCollection.findMany({ where: { store: { sellerProfile: { userId } } }, select: { imageUrl: true } }),
      prisma.story.findMany({ where: { userId }, select: { mediaUrl: true, mediaPublicId: true } }),
      prisma.adImageOfflineOperation.findMany({ where: { userId }, select: { imageUrls: true } }),
      prisma.directUploadIntent.findMany({ where: { userId }, select: { publicId: true } }),
      prisma.sellerProfile.findUnique({ where: { userId }, select: { avatarUrl: true } }),
      prisma.serviceProviderDetails.findFirst({
        where: { sellerProfile: { userId } },
        select: { logoUrl: true },
      }),
    ]);
    const mediaPublicIds = new Set<string>();
    const addMediaUrl = (url: string | null | undefined): void => {
      if (!url) return;
      const publicId = extractCloudinaryPublicId(url);
      if (publicId) mediaPublicIds.add(publicId);
    };
    addMediaUrl(user.avatarUrl);
    addMediaUrl(sellerProfile?.avatarUrl);
    addMediaUrl(serviceProvider?.logoUrl);
    for (const ad of adImages) for (const url of ad.images ?? []) addMediaUrl(url);
    for (const product of products) for (const url of product.images ?? []) addMediaUrl(url);
    for (const listing of serviceListings) for (const url of listing.images ?? []) addMediaUrl(url);
    for (const request of serviceRequests) for (const url of request.attachedImages ?? []) addMediaUrl(url);
    for (const request of requests) for (const url of request.attachedImages ?? []) addMediaUrl(url);
    for (const collection of collections) addMediaUrl(collection.imageUrl);
    for (const story of stories) {
      addMediaUrl(story.mediaUrl);
      if (story.mediaPublicId) mediaPublicIds.add(story.mediaPublicId);
    }
    for (const operation of offlineImageOperations) for (const url of operation.imageUrls ?? []) addMediaUrl(url);
    for (const intent of directUploadIntents) {
      if (intent.publicId) mediaPublicIds.add(intent.publicId);
    }
    for (const store of stores) {
      addMediaUrl(store.logoUrl);
      addMediaUrl(store.coverImageUrl);
    }

    // anonymize the account so the email/phone/name
    // are gone from the database (kept: id, role, isActive, timestamps
    // — the row stays for foreign-key integrity and aggregate counts,
    // but nothing identifying survives). email and phone are the two
    // natural keys this app uses for login and uniqueness checks, so
    // the anonymized values must remain unique per deleted user —
    // `deleted-<userId>@deleted.invalid` and `deleted-<userId>` do
    // that without any collision risk, and `.invalid` is the IETF-
    // reserved TLD for exactly this purpose (RFC 2606). Name is set to
    // a generic Arabic placeholder so any historical audit row or
    // admin list still reads as a user, not as a corrupted record.
    // Revoke the Redis session ledger before committing the irreversible DB
    // change. Access tokens are valid only while their session metadata exists;
    // if Redis is unavailable we fail before anonymizing/deactivating the user.
    await tokenStore.deleteAllRefreshTokens(userId);

    // Deactivate + anonymize + hide ads all in one transaction so
    // there is no window where the account is "still half-alive".
    const anonEmail = `deleted-${userId}@deleted.invalid`;
    const anonPhone = `deleted-${userId}`;
    const toDelete = [...mediaPublicIds];
    await prisma.$transaction(async tx => {
      await tx.user.update({
        where: { id: userId },
        data: {
          isActive: false,
          email: anonEmail,
          phone: anonPhone,
          name: 'مستخدم محذوف',
          // Release linked identities and remove credential material so a
          // deleted Google account can be registered again without retaining
          // a reusable provider subject or password verifier.
          googleId: null,
          provider: 'local',
          passwordHash: null,
          bio: null,
          avatarUrl: null,
        },
      });
      await tx.ad.updateMany({
        where: { userId, status: AdStatus.ACTIVE },
        data: { status: AdStatus.DELETED },
      });
      await tx.passwordResetToken.deleteMany({ where: { userId } });
      await tx.emailVerificationToken.deleteMany({ where: { userId } });
      await tx.pushSubscription.deleteMany({ where: { userId } });
      await tx.fcmDeviceToken.deleteMany({ where: { userId } });

      // Cloudinary deletion is committed with anonymization. Go's bounded
      // media-cleanup worker performs the network I/O and owns retries; the
      // API request never fans out provider calls after commit. This includes
      // all user-owned listing/store images and customer request attachments.
      await queueCloudinaryAssetCleanupBatch(toDelete, 'image', tx);
    });

    // Redis sessions were revoked before the database transaction. Now
    // invalidate the cached account projection and every public projection
    // owned by this account (stores/products/services/providers as well as ads).
    await Promise.all([
      userCache.invalidate(userId),
      invalidateCache(['ads', ...ALL_PUBLIC_LIST_NAMESPACES]),
    ]);

    // Media cleanup is now durably enqueued in the same transaction as
    // anonymization. The Go worker performs deletion with bounded concurrency,
    // retries and dead-letter handling, so an API restart cannot lose the work.
  },

  /**
   * Password changes revoke every session, including the current Access Token.
   * The caller must clear local auth state and require a fresh login; the API
   * intentionally does not keep one device authenticated after credential
   * rotation because a compromised session may be the one changing the password.
   */
  changePassword: async (
    userId: string,
    currentPassword: string,
    newPassword: string,
    currentAccessToken?: string
  ): Promise<void> => {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, passwordHash: true },
    });
    if (!user) throw new NotFoundError('User not found', 'USER_NOT_FOUND');

    // passwordHash is null for OAuth-only accounts (no
    // local password was ever set), so there's nothing for
    // currentPassword to be compared against.
    if (!user.passwordHash) {
      throw new BadRequestError(
        'This account has no password set (signed up via Google) — password change is not available',
        'NO_PASSWORD_SET'
      );
    }

    const valid = await comparePassword(currentPassword, user.passwordHash);
    if (!valid)
      throw new BadRequestError('Current password is incorrect', 'CURRENT_PASSWORD_INVALID');

    const passwordHash = await hashPassword(newPassword);
    // Revoke every session before the password write. If Redis cannot confirm
    // revocation, do not commit the new credential while old Access Tokens may
    // still be accepted. The user may need to sign in again if the DB write then
    // fails, which is safer than leaving a stale session alive.
    await tokenStore.deleteAllRefreshTokens(userId);
    const ttl = currentAccessToken ? getTokenRemainingTTL(currentAccessToken) : 0;
    if (ttl > 0 && currentAccessToken) {
      await tokenStore.blacklistAccessToken(currentAccessToken, ttl);
    }
    await prisma.user.update({ where: { id: userId }, data: { passwordHash } });

    // Invalidate the cached account projection after the credential update.
    // The session ledger was already removed above, so every old Access Token
    // is rejected even if cache invalidation is delayed.
    // The current Access Token was also blacklisted above; every other
    // previously issued Access Token fails the live-session check.
    await userCache.invalidate(userId);

    auditLog({ event: AuditEvent.PASSWORD_CHANGED, userId }).catch(error =>
      reportBackgroundFailure('apps/api/src/modules/identity/users/users.service.ts', error)
    );

    // Gap #10: fire-and-forget, see activityService.record()'s own doc
    // comment — same call site as the auditLog() line directly above,
    // since both are "record that this happened" side effects of the
    // exact same successful password change.
    activityService.record({ userId, ...activityTemplates.passwordChanged() });
  },

  /**
   * Closes report item #8: previously there was no server-side avatar
   * upload endpoint, so the only option was an unsigned client-side upload
   * directly to Cloudinary (exposing the upload preset to the browser).
   * This follows the same pattern as ads.service.ts's addImages — upload
   * first, then persist the URL, with cleanup if either step fails.
   */
  uploadAvatar: async (userId: string, file: Express.Multer.File): Promise<SafeUser> => {
    const user = await usersRepository.findById(userId);
    if (!user) throw new NotFoundError('User not found', 'USER_NOT_FOUND');

    const { url, publicId } = await uploadAvatar(file.buffer);

    try {
      const updated = await usersRepository.update(userId, { avatarUrl: url });
      await userCache.invalidate(userId);

      // Best-effort: delete the previous avatar now that the new one is saved.
      if (user.avatarUrl) {
        const oldPublicId = extractCloudinaryPublicId(user.avatarUrl);
        if (oldPublicId) await deleteCloudinaryAsset(oldPublicId, 'image');
      }

      return updated;
    } catch (error) {
      // DB update failed — clean up the just-uploaded image so it doesn't orphan.
      await cleanupUploadedImages([publicId]);
      throw error;
    }
  },
};
