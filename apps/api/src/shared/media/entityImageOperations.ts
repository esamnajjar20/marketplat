import { uploadImageBatch } from './uploadImageBatch';
import type { UploadResult } from '../../config/cloudinary';
import {
  extractCloudinaryPublicId,
  cleanupUploadedImages,
  deleteCloudinaryAsset,
} from './cloudinaryHelpers';
import { NotFoundError } from '../errors/NotFoundError';
import { ForbiddenError } from '../errors/ForbiddenError';
import { BadRequestError } from '../errors/BadRequestError';
import { ErrorCode } from '../errors/errorCodes';
import { logger } from '../observability/logger';
import { prisma } from '../../config/prisma';
import type { Prisma } from '@prisma/client';
import { consumeDirectImageUploadIntents, type DirectImagePurpose } from './directImageUpload';

/**
 * products.service.ts and service-listings.service.ts each
 * hand-rolled their own addImages/removeImage — ownership check, 10-image
 * cap, lock-guarded re-check, bounded uploads, cleanup-on-failure,
 * "can't remove the last image" guard — with the code close to
 * byte-for-byte identical between the two modules (see the original
 * report's finding). ads.service.ts has the same shape but also carries
 * ads-specific concerns (role-based ownership instead of a single owner
 * id, cache-version bumping) that don't map cleanly onto this shared
 * helper, so it's deliberately left out of this extraction rather than
 * forced to fit.
 *
 * This factory takes the handful of things that actually differ between
 * products and service-listings — the repository, the entity-specific
 * Redis lock, the Cloudinary upload folder, and the not-found/ownership
 * error codes/messages — and returns the two operations built from one
 * shared implementation. Behavior is unchanged from the original two
 * copies; this is a pure refactor.
 */

/** Minimal shape both ProductsRepository and ServiceListingsRepository satisfy. */
interface ImageOwningEntity {
  id: string;
  status: string;
  images: string[];
}

interface ImageOwningRepository<TEntity extends ImageOwningEntity> {
  findById: (id: string) => Promise<TEntity | null>;
  addImages: (
    id: string,
    newImages: string[],
    maxImages?: number,
    tx?: Prisma.TransactionClient
  ) => Promise<TEntity>;
  removeImage: (id: string, imageUrl: string) => Promise<TEntity>;
  reorderImages: (id: string, orderedImages: string[]) => Promise<TEntity>;
}

interface EntityImageOperationsConfig<TEntity extends ImageOwningEntity> {
  repository: ImageOwningRepository<TEntity>;
  /** Redis lock scoped to this entity type, e.g. withProductImagesLock. */
  withLock: <T>(entityId: string, fn: () => Promise<T>) => Promise<T>;
  /** Cloudinary upload folder, e.g. 'products' / 'service-listings'. */
  uploadFolder: string;
  maxImages: number;
  /** Human-readable noun for error messages, e.g. 'product' / 'service listing'. */
  entityLabel: string;
  notFoundCode: string;
  notOwnedCode: string;
}

export interface EntityImageOperations<TEntity extends ImageOwningEntity> {
  addImages: (
    entityId: string,
    ownerCheck: (entity: TEntity) => boolean,
    files: Express.Multer.File[],
    directUploads?: UploadResult[],
    directImagePublicIds?: string[],
    intentOwnerId?: string,
    intentPurpose?: DirectImagePurpose
  ) => Promise<TEntity>;
  removeImage: (
    entityId: string,
    ownerCheck: (entity: TEntity) => boolean,
    imageUrl: string
  ) => Promise<TEntity>;
  /**
   * Gap #11: reorders an entity's images in place. `orderedImages` must
   * be a permutation of the entity's current `images` — same URLs, new
   * order — otherwise this throws BadRequestError(IMAGES_MISMATCH)
   * rather than silently accepting a partial/foreign list (which would
   * effectively let a "reorder" call delete or inject images).
   */
  reorderImages: (
    entityId: string,
    ownerCheck: (entity: TEntity) => boolean,
    orderedImages: string[]
  ) => Promise<TEntity>;
}

export function createEntityImageOperations<TEntity extends ImageOwningEntity>(
  config: EntityImageOperationsConfig<TEntity>
): EntityImageOperations<TEntity> {
  const { repository, withLock, uploadFolder, maxImages, entityLabel, notFoundCode, notOwnedCode } =
    config;

  const findActiveOrThrow = async (entityId: string): Promise<TEntity> => {
    const entity = await repository.findById(entityId);
    if (!entity || entity.status === 'DELETED') {
      throw new NotFoundError(`${entityLabel} not found`, notFoundCode);
    }
    return entity;
  };

  return {
    addImages: async (
      entityId,
      ownerCheck,
      files,
      directUploads,
      directImagePublicIds,
      intentOwnerId,
      intentPurpose
    ) => {
      if (directUploads && files.length)
        throw new BadRequestError(
          'Use one image upload mode at a time.',
          'MIXED_IMAGE_UPLOAD_MODES'
        );
      const incomingImageCount = directUploads?.length ?? files.length;
      if (incomingImageCount < 1)
        throw new BadRequestError('At least one image is required.', 'IMAGE_REQUIRED');
      const entity = await findActiveOrThrow(entityId);
      if (!ownerCheck(entity)) {
        throw new ForbiddenError(`You do not own this ${entityLabel}.`, notOwnedCode);
      }
      if (entity.images.length + incomingImageCount > maxImages) {
        throw new BadRequestError(`A ${entityLabel} can have at most ${maxImages} images`);
      }

      return withLock(entityId, async () => {
        // Re-check with a fresh read now that we hold the lock — the
        // pre-lock check above is just a fast-fail for the common case;
        // this is the authoritative check (same D-10 race this guards
        // against in ads.service.ts).
        const fresh = await findActiveOrThrow(entityId);
        // Ownership may have changed while this request waited for the lock.
        // Re-authorize against the same fresh row used for the mutation; the
        // pre-lock check alone is not sufficient for tenant isolation.
        if (!ownerCheck(fresh)) {
          throw new ForbiddenError(`You do not own this ${entityLabel}.`, notOwnedCode);
        }
        if (fresh.images.length + incomingImageCount > maxImages) {
          throw new BadRequestError(`A ${entityLabel} can have at most ${maxImages} images`);
        }

        // The shared helper bounds simultaneous Cloudinary streams and waits
        // for all attempts before cleaning successful siblings on failure.
        const uploads = directUploads ?? (await uploadImageBatch(files, uploadFolder));

        try {
          const imageUrls = uploads.map(upload => upload.url);
          if (directImagePublicIds?.length) {
            if (
              !intentOwnerId ||
              !intentPurpose ||
              directImagePublicIds.length !== uploads.length
            ) {
              throw new BadRequestError(
                'Direct image intent metadata is incomplete.',
                'DIRECT_UPLOAD_INVALID'
              );
            }
            return await prisma.$transaction(async tx => {
              await consumeDirectImageUploadIntents(
                tx,
                intentOwnerId,
                intentPurpose,
                directImagePublicIds
              );
              return repository.addImages(entityId, imageUrls, maxImages, tx);
            });
          }
          return await repository.addImages(entityId, imageUrls);
        } catch (error) {
          // Direct assets may be re-used by a later request from the same owner.
          // Avoid deleting an asset that might already be referenced elsewhere.
          if (!directUploads) await cleanupUploadedImages(uploads.map(upload => upload.publicId));
          throw error;
        }
      });
    },

    removeImage: async (entityId, ownerCheck, imageUrl) => {
      const entity = await findActiveOrThrow(entityId);
      if (!ownerCheck(entity)) {
        throw new ForbiddenError(`You do not own this ${entityLabel}.`, notOwnedCode);
      }
      if (!entity.images.includes(imageUrl)) {
        throw new BadRequestError(`Image not found in this ${entityLabel}`);
      }
      // EPIC 1.5's rationale applies identically here — a listing must
      // always keep at least one image.
      if (entity.images.length <= 1) {
        throw new BadRequestError(
          `Cannot remove the last image — a ${entityLabel} must have at least one image. Add a replacement image first.`,
          ErrorCode.MIN_IMAGES_REQUIRED
        );
      }

      return withLock(entityId, async () => {
        // re-read the entity inside the lock
        // and re-apply the "must keep at least one image" guard, plus
        // the "image present" check. Without this, the pre-lock guard
        // above is a TOCTOU: two concurrent removeImage calls on the
        // same two-image entity — each on a different image — both
        // read length=2 at pre-check time, both pass the guard, then
        // serialize through the lock and remove both images, leaving a
        // live entity with zero photos and breaking the
        // MIN_IMAGES_REQUIRED rule addImages/updateProduct/reorderImages
        // all separately enforce. Same class of bug already on
        // the ads path (see ads.service.ts's removeImage); the shared
        // factory carried a copy of the pre-, so both
        // consumers (products and service-listings) were affected.
        const fresh = await findActiveOrThrow(entityId);
        if (!ownerCheck(fresh)) {
          throw new ForbiddenError(`You do not own this ${entityLabel}.`, notOwnedCode);
        }
        if (!fresh.images.includes(imageUrl)) {
          throw new BadRequestError(`Image not found in this ${entityLabel}`);
        }
        if (fresh.images.length <= 1) {
          throw new BadRequestError(
            `Cannot remove the last image — a ${entityLabel} must have at least one image. Add a replacement image first.`,
            ErrorCode.MIN_IMAGES_REQUIRED
          );
        }

        try {
          const publicId = extractCloudinaryPublicId(imageUrl);
          if (publicId) await deleteCloudinaryAsset(publicId, 'image');
        } catch (err) {
          // continuing on a failed Cloudinary delete is
          // the right call (removing the image from the entity record
          // must not fail just because storage cleanup failed), but this
          // used to log nothing — a failed delete here means an orphaned
          // Cloudinary asset with no trace anywhere to find it later.
          // Logged at warn (not error): expected to happen occasionally
          // (transient Cloudinary errors), doesn't block the user-facing
          // action, but should be visible/searchable for periodic manual
          // or scripted cleanup. once here for ads/products/
          // service-listings alike, since all three now go through this
          // shared factory (products/service-listings directly; ads.service.ts
          // has its own separate removeImage — see this file's own doc
          // comment on why ads was left out of the addImages/removeImage
          // extraction — but got the same logging there).
          logger.warn(`Failed to delete ${entityLabel} image from Cloudinary — orphaned asset`, {
            entityId,
            imageUrl,
            err,
          });
        }
        return repository.removeImage(entityId, imageUrl);
      });
    },

    reorderImages: async (entityId, ownerCheck, orderedImages) => {
      const entity = await findActiveOrThrow(entityId);
      if (!ownerCheck(entity)) {
        throw new ForbiddenError(`You do not own this ${entityLabel}.`, notOwnedCode);
      }

      // Permutation check: same multiset of URLs, just reordered. Sorting
      // both and comparing is enough here — length mismatch alone would
      // already fail this, so there's no need for a separate length check.
      const currentSorted = [...entity.images].sort();
      const proposedSorted = [...orderedImages].sort();
      const isSamePermutation =
        currentSorted.length === proposedSorted.length &&
        currentSorted.every((url, i) => url === proposedSorted[i]);
      if (!isSamePermutation) {
        throw new BadRequestError(
          `The submitted image list must contain exactly the ${entityLabel}'s current images, reordered.`,
          ErrorCode.IMAGES_MISMATCH
        );
      }

      // No-op guard: skip the write (and the lock/round-trip it costs)
      // if the order didn't actually change.
      if (entity.images.every((url, i) => url === orderedImages[i])) {
        return entity;
      }

      return withLock(entityId, async () => {
        // Re-check ownership/permutation against a fresh read, same
        // reasoning as addImages/removeImage above — the entity could
        // have gained/lost an image between the check above and
        // acquiring the lock.
        const fresh = await findActiveOrThrow(entityId);
        if (!ownerCheck(fresh)) {
          throw new ForbiddenError(`You do not own this ${entityLabel}.`, notOwnedCode);
        }
        const freshSorted = [...fresh.images].sort();
        const stillSamePermutation =
          freshSorted.length === proposedSorted.length &&
          freshSorted.every((url, i) => url === proposedSorted[i]);
        if (!stillSamePermutation) {
          throw new BadRequestError(
            `The submitted image list must contain exactly the ${entityLabel}'s current images, reordered.`,
            ErrorCode.IMAGES_MISMATCH
          );
        }
        return repository.reorderImages(entityId, orderedImages);
      });
    },
  };
}
