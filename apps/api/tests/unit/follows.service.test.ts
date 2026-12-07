/**
 * follows.service unit coverage (coverage batch 3).
 */
import { followsService } from '../../src/modules/engagement/follows/follows.service';
import { followsRepository } from '../../src/modules/engagement/follows/follows.repository';
import { notificationEvents } from '../../src/modules/engagement/notifications';
import { prisma } from '../../src/config/prisma';
import { FollowTargetType, Prisma } from '@prisma/client';

const prismaErr = (code: string) =>
  new Prisma.PrismaClientKnownRequestError(code, { code, clientVersion: 'test' });

jest.mock('../../src/config/prisma', () => ({
  prisma: {
    user: { findUnique: jest.fn(), findMany: jest.fn() },
    userBlock: { findFirst: jest.fn() },
    storeDetails: { findUnique: jest.fn(), findMany: jest.fn() },
    serviceProviderDetails: { findMany: jest.fn() },
    category: { findUnique: jest.fn(), findMany: jest.fn() },
    productCategory: { findUnique: jest.fn(), findMany: jest.fn() },
    serviceCategory: { findUnique: jest.fn(), findMany: jest.fn() },
    follow: { findMany: jest.fn() },
    ad: { findMany: jest.fn(), count: jest.fn() },
    product: { findMany: jest.fn(), count: jest.fn() },
    serviceListing: { findMany: jest.fn(), count: jest.fn() },
    $transaction: jest.fn(),
  },
}));
jest.mock('../../src/modules/engagement/follows/follows.repository', () => ({
  followsRepository: {
    find: jest.fn(),
    create: jest.fn(),
    delete: jest.fn(),
    listFollowing: jest.fn(),
    listFollowers: jest.fn(),
    findFollowerIds: jest.fn(),
  },
}));
jest.mock('../../src/modules/engagement/notifications', () => ({
  notificationEvents: {
    onNewFollower: jest.fn().mockResolvedValue({ count: 1 }),
    onFollowedActivity: jest.fn().mockResolvedValue({ count: 2 }),
  },
}));
jest.mock('../../src/shared/jobs/backgroundTask', () => ({ reportBackgroundFailure: jest.fn() }));
jest.mock('../../src/shared/observability/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}));

const repo = followsRepository as unknown as {
  find: jest.Mock;
  create: jest.Mock;
  delete: jest.Mock;
  listFollowing: jest.Mock;
  listFollowers: jest.Mock;
  findFollowerIds: jest.Mock;
};
const events = notificationEvents as unknown as {
  onNewFollower: jest.Mock;
  onFollowedActivity: jest.Mock;
};
const user = prisma.user as unknown as { findUnique: jest.Mock; findMany: jest.Mock };
const userBlock = prisma.userBlock as unknown as { findFirst: jest.Mock };
const storeDetails = prisma.storeDetails as unknown as { findUnique: jest.Mock; findMany: jest.Mock };
const category = prisma.category as unknown as { findUnique: jest.Mock; findMany: jest.Mock };
const productCategory = prisma.productCategory as unknown as {
  findUnique: jest.Mock;
  findMany: jest.Mock;
};
const serviceCategory = prisma.serviceCategory as unknown as {
  findUnique: jest.Mock;
  findMany: jest.Mock;
};
const follow = prisma.follow as unknown as { findMany: jest.Mock };
const ad = prisma.ad as unknown as { findMany: jest.Mock; count: jest.Mock };
const product = prisma.product as unknown as { findMany: jest.Mock; count: jest.Mock };
const serviceListing = prisma.serviceListing as unknown as { findMany: jest.Mock; count: jest.Mock };
const providerDetails = prisma.serviceProviderDetails as unknown as { findMany: jest.Mock };
const $transaction = prisma.$transaction as jest.Mock;

const activeUser = (over: Record<string, unknown> = {}) => ({
  id: 'u2',
  name: 'سامي',
  isActive: true,
  sellerProfile: null,
  ...over,
});
const activeStore = (over: Record<string, unknown> = {}) => ({
  id: 'st1',
  name: 'متجر',
  status: 'ACTIVE',
  sellerProfile: { userId: 'owner1', suspended: false, user: { isActive: true } },
  ...over,
});

describe('followsService.toggle — USER targets', () => {
  beforeEach(() => jest.clearAllMocks());

  it('follows an active user and fires the follower notification', async () => {
    user.findUnique.mockResolvedValue(activeUser());
    userBlock.findFirst.mockResolvedValue(null);
    repo.find.mockResolvedValue(null);
    repo.create.mockResolvedValue({});
    const result = await followsService.toggle('u1', {
      targetType: FollowTargetType.USER,
      targetId: 'u2',
    });
    expect(result.action).toBe('followed');
    expect(repo.create).toHaveBeenCalledWith('u1', FollowTargetType.USER, 'u2');
    expect(events.onNewFollower).toHaveBeenCalledWith('u2', 'u1');
  });

  it('unfollows when a follow row already exists', async () => {
    user.findUnique.mockResolvedValue(activeUser());
    userBlock.findFirst.mockResolvedValue(null);
    repo.find.mockResolvedValue({ id: 'f1' });
    repo.delete.mockResolvedValue({});
    const result = await followsService.toggle('u1', {
      targetType: FollowTargetType.USER,
      targetId: 'u2',
    });
    expect(result.action).toBe('unfollowed');
    expect(events.onNewFollower).not.toHaveBeenCalled();
  });

  it('rejects missing/inactive users, suspended sellers, self-follows and blocks', async () => {
    user.findUnique.mockResolvedValue(null);
    await expect(
      followsService.toggle('u1', { targetType: FollowTargetType.USER, targetId: 'u9' })
    ).rejects.toMatchObject({ code: 'USER_NOT_FOUND' });

    user.findUnique.mockResolvedValue(activeUser({ isActive: false }));
    await expect(
      followsService.toggle('u1', { targetType: FollowTargetType.USER, targetId: 'u9' })
    ).rejects.toMatchObject({ code: 'USER_NOT_FOUND' });

    user.findUnique.mockResolvedValue(activeUser({ sellerProfile: { suspended: true } }));
    await expect(
      followsService.toggle('u1', { targetType: FollowTargetType.USER, targetId: 'u2' })
    ).rejects.toMatchObject({ code: 'PUBLIC_ACCOUNT_BLOCKED' });

    user.findUnique.mockResolvedValue(activeUser({ id: 'u1' }));
    await expect(
      followsService.toggle('u1', { targetType: FollowTargetType.USER, targetId: 'u1' })
    ).rejects.toMatchObject({ code: 'CANNOT_FOLLOW_SELF' });

    user.findUnique.mockResolvedValue(activeUser());
    userBlock.findFirst.mockResolvedValue({ id: 'b1' });
    await expect(
      followsService.toggle('u1', { targetType: FollowTargetType.USER, targetId: 'u2' })
    ).rejects.toMatchObject({ code: 'FOLLOW_BLOCKED' });
  });

  it('treats a P2002 on create as an idempotent follow and swallows P2025 on delete', async () => {
    user.findUnique.mockResolvedValue(activeUser());
    userBlock.findFirst.mockResolvedValue(null);
    repo.find.mockResolvedValue(null);
    repo.create.mockRejectedValue(prismaErr('P2002'));
    const result = await followsService.toggle('u1', {
      targetType: FollowTargetType.USER,
      targetId: 'u2',
    });
    expect(result.action).toBe('followed');

    repo.find.mockResolvedValue({ id: 'f1' });
    repo.delete.mockRejectedValue(prismaErr('P2025'));
    const second = await followsService.toggle('u1', {
      targetType: FollowTargetType.USER,
      targetId: 'u2',
    });
    expect(second.action).toBe('unfollowed');
  });
});

describe('followsService.toggle — STORE targets', () => {
  beforeEach(() => jest.clearAllMocks());

  it('writes follow + storeFollower in one transaction when following', async () => {
    storeDetails.findUnique.mockResolvedValue(activeStore());
    $transaction.mockImplementation(async (cb: (tx: unknown) => unknown) => {
      const tx = {
        follow: { findUnique: jest.fn().mockResolvedValue(null), create: jest.fn(), delete: jest.fn() },
        storeFollower: { upsert: jest.fn(), deleteMany: jest.fn() },
      };
      return cb(tx);
    });
    const result = await followsService.toggle('u1', {
      targetType: FollowTargetType.STORE,
      targetId: 'st1',
    });
    expect(result).toEqual({ action: 'followed', targetType: FollowTargetType.STORE, targetId: 'st1' });
  });

  it('unfollows by deleting both read models', async () => {
    storeDetails.findUnique.mockResolvedValue(activeStore());
    let deleted = false;
    let deletedFollowers = false;
    $transaction.mockImplementation(async (cb: (tx: unknown) => unknown) => {
      const tx = {
        follow: {
          findUnique: jest.fn().mockResolvedValue({ id: 'f1' }),
          create: jest.fn(),
          delete: jest.fn().mockImplementation(() => {
            deleted = true;
            return Promise.resolve({});
          }),
        },
        storeFollower: {
          upsert: jest.fn(),
          deleteMany: jest.fn().mockImplementation(() => {
            deletedFollowers = true;
            return Promise.resolve({});
          }),
        },
      };
      return cb(tx);
    });
    const result = await followsService.toggle('u1', {
      targetType: FollowTargetType.STORE,
      targetId: 'st1',
    });
    expect(result.action).toBe('unfollowed');
    expect(deleted).toBe(true);
    expect(deletedFollowers).toBe(true);
  });

  it('maps concurrent P2002/P2025 collisions to idempotent outcomes', async () => {
    storeDetails.findUnique.mockResolvedValue(activeStore());
    $transaction.mockRejectedValue(prismaErr('P2002'));
    expect(
      (await followsService.toggle('u1', { targetType: FollowTargetType.STORE, targetId: 'st1' }))
        .action
    ).toBe('followed');

    $transaction.mockRejectedValue(prismaErr('P2025'));
    expect(
      (await followsService.toggle('u1', { targetType: FollowTargetType.STORE, targetId: 'st1' }))
        .action
    ).toBe('unfollowed');

    $transaction.mockRejectedValue(new Error('other'));
    await expect(
      followsService.toggle('u1', { targetType: FollowTargetType.STORE, targetId: 'st1' })
    ).rejects.toThrow('other');
  });

  it('rejects inactive stores, suspended owners and following your own store', async () => {
    storeDetails.findUnique.mockResolvedValue(activeStore({ status: 'SUSPENDED' }));
    await expect(
      followsService.toggle('u1', { targetType: FollowTargetType.STORE, targetId: 'st1' })
    ).rejects.toMatchObject({ code: 'STORE_NOT_FOUND' });

    storeDetails.findUnique.mockResolvedValue(
      activeStore({ sellerProfile: { userId: 'o', suspended: true, user: { isActive: true } } })
    );
    await expect(
      followsService.toggle('u1', { targetType: FollowTargetType.STORE, targetId: 'st1' })
    ).rejects.toMatchObject({ code: 'PUBLIC_ACCOUNT_BLOCKED' });

    storeDetails.findUnique.mockResolvedValue(
      activeStore({ sellerProfile: { userId: 'u1', suspended: false, user: { isActive: true } } })
    );
    await expect(
      followsService.toggle('u1', { targetType: FollowTargetType.STORE, targetId: 'st1' })
    ).rejects.toMatchObject({ code: 'CANNOT_FOLLOW_OWN_STORE' });
  });
});

describe('followsService.toggle — CATEGORY targets', () => {
  beforeEach(() => jest.clearAllMocks());

  it('rejects malformed category targets', async () => {
    await expect(
      followsService.toggle('u1', { targetType: FollowTargetType.CATEGORY, targetId: 'bogus' })
    ).rejects.toMatchObject({ code: 'INVALID_CATEGORY_TARGET' });
    await expect(
      followsService.toggle('u1', { targetType: FollowTargetType.CATEGORY, targetId: 'AD:' })
    ).rejects.toMatchObject({ code: 'INVALID_CATEGORY_TARGET' });
  });

  it('validates each category kind and its active flag', async () => {
    category.findUnique.mockResolvedValue({ id: 'c1', name: 'Cars', nameAr: 'سيارات' });
    repo.find.mockResolvedValue(null);
    repo.create.mockResolvedValue({});
    const adResult = await followsService.toggle('u1', {
      targetType: FollowTargetType.CATEGORY,
      targetId: 'AD:c1',
    });
    expect(adResult.action).toBe('followed');
    expect(events.onNewFollower).not.toHaveBeenCalled();

    productCategory.findUnique.mockResolvedValue(null);
    await expect(
      followsService.toggle('u1', { targetType: FollowTargetType.CATEGORY, targetId: 'PRODUCT:p1' })
    ).rejects.toMatchObject({ code: 'CATEGORY_NOT_FOUND' });

    serviceCategory.findUnique.mockResolvedValue({ id: 's1', isActive: false });
    await expect(
      followsService.toggle('u1', { targetType: FollowTargetType.CATEGORY, targetId: 'SERVICE:s1' })
    ).rejects.toMatchObject({ code: 'CATEGORY_NOT_FOUND' });
  });
});

describe('followsService read paths', () => {
  beforeEach(() => jest.clearAllMocks());

  it('status returns a boolean from the repository row', async () => {
    repo.find.mockResolvedValue({ id: 'f1' });
    expect(await followsService.status('u1', FollowTargetType.USER, 'u2')).toBe(true);
    repo.find.mockResolvedValue(null);
    expect(await followsService.status('u1', FollowTargetType.USER, 'u2')).toBe(false);
  });

  it('getFollowing hydrates user targets and drops rows whose target vanished', async () => {
    repo.listFollowing.mockResolvedValue({
      items: [
        { id: 'f1', followerId: 'u1', targetType: FollowTargetType.USER, targetId: 'u2', createdAt: new Date() },
        { id: 'f2', followerId: 'u1', targetType: FollowTargetType.USER, targetId: 'u3', createdAt: new Date() },
      ],
      total: 2,
    });
    user.findMany.mockResolvedValue([{ id: 'u2', name: 'سامي', avatarUrl: null, city: null }]);
    const result = await followsService.getFollowing('u1', FollowTargetType.USER, 1, 20);
    expect(result.items).toHaveLength(1);
    expect(result.items[0].target).toMatchObject({ id: 'u2' });
    expect(result.meta).toMatchObject({ total: 2, page: 1 });
  });

  it('getFollowers hydrates followers and drops inactive ones', async () => {
    repo.listFollowers.mockResolvedValue({
      items: [
        { id: 'f1', followerId: 'u7', targetType: FollowTargetType.USER, targetId: 'u2', createdAt: new Date() },
      ],
      total: 1,
    });
    user.findMany.mockResolvedValue([]);
    const result = await followsService.getFollowers(FollowTargetType.USER, 'u2', 1, 20);
    expect(result.items).toHaveLength(0);
  });

  it('getFollowers returns an active follower even though the target maps are empty', async () => {
    repo.listFollowers.mockResolvedValue({
      items: [
        { id: 'f1', followerId: 'u7', targetType: FollowTargetType.USER, targetId: 'u2', createdAt: new Date() },
      ],
      total: 1,
    });
    user.findMany.mockResolvedValue([{ id: 'u7', name: 'Follower', avatarUrl: null, sellerProfile: null }]);
    const result = await followsService.getFollowers(FollowTargetType.USER, 'u2', 1, 20);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ followerId: 'u7', follower: { id: 'u7' } });
    expect(result.meta).toMatchObject({ total: 1 });
  });

  it('getUserFollowers lets users list their own followers despite the self-follow rule', async () => {
    user.findUnique.mockResolvedValue(activeUser({ id: 'u2' }));
    repo.listFollowers.mockResolvedValue({ items: [], total: 0 });
    const result = await followsService.getUserFollowers('u2', 1, 20);
    expect(result.items).toEqual([]);
    // userBlock must not be consulted for the self path
    expect(userBlock.findFirst).not.toHaveBeenCalled();
  });

  it('getUserFollowing enforces the public-account gates', async () => {
    user.findUnique.mockResolvedValue(activeUser({ id: 'u2', sellerProfile: { suspended: true } }));
    await expect(followsService.getUserFollowing('u2')).rejects.toMatchObject({
      code: 'PUBLIC_ACCOUNT_BLOCKED',
    });
  });

  it('getFollowedTargetIds maps rows to ids', async () => {
    follow.findMany.mockResolvedValue([{ targetId: 'u2' }, { targetId: 'u3' }]);
    expect(await followsService.getFollowedTargetIds('u1', FollowTargetType.USER)).toEqual([
      'u2',
      'u3',
    ]);
  });
});

describe('followsService notifications', () => {
  beforeEach(() => jest.clearAllMocks());

  it('notifyActivity short-circuits with count 0 when nobody follows the targets', async () => {
    repo.findFollowerIds.mockResolvedValue([]);
    const result = await followsService.notifyActivity(FollowTargetType.USER, ['u2'], 't', 'b', {});
    expect(result).toEqual({ count: 0 });
    expect(events.onFollowedActivity).not.toHaveBeenCalled();
  });

  it('notifyActivityForTargets batches by type, dedupes followers and picks the type', async () => {
    repo.findFollowerIds
      .mockResolvedValueOnce(['u1', 'u2'])
      .mockResolvedValueOnce(['u2', 'u3']);
    await followsService.notifyActivityForTargets(
      [
        { targetType: FollowTargetType.USER, targetId: 'u2' },
        { targetType: FollowTargetType.USER, targetId: 'u5' },
        { targetType: FollowTargetType.STORE, targetId: 'st1' },
      ],
      't',
      'b',
      {}
    );
    expect(repo.findFollowerIds).toHaveBeenCalledTimes(2);
    const ids = events.onFollowedActivity.mock.calls[0][0] as string[];
    expect(ids.sort()).toEqual(['u1', 'u2', 'u3']);
    expect(events.onFollowedActivity.mock.calls[0][1].type).toBe('FOLLOWED_USER_ACTIVITY');
  });
});

describe('followsService.getFollowingFeed', () => {
  beforeEach(() => jest.clearAllMocks());

  it('rejects pages beyond the supported depth', async () => {
    await expect(followsService.getFollowingFeed('u1', 21, 20)).rejects.toMatchObject({
      statusCode: 400,
    });
  });

  it('merges the three streams sorted by createdAt with an exact total', async () => {
    follow.findMany
      .mockResolvedValueOnce([{ targetId: 'u2' }]) // USER
      .mockResolvedValueOnce([{ targetId: 'st1' }]) // STORE
      .mockResolvedValueOnce([{ targetId: 'AD:c1' }]); // CATEGORY
    storeDetails.findMany.mockResolvedValue([{ id: 'st1' }]);
    providerDetails.findMany.mockResolvedValue([]);
    const t1 = new Date('2026-01-03T00:00:00Z');
    const t2 = new Date('2026-01-02T00:00:00Z');
    const t3 = new Date('2026-01-01T00:00:00Z');
    ad.findMany.mockResolvedValue([
      { id: 'a1', title: 'إعلان', price: 10, images: [], city: 'غزة', createdAt: t2, userId: 'u2', storeId: null, categoryId: 'c1' },
    ]);
    product.findMany.mockResolvedValue([
      { id: 'p1', name: 'منتج', price: 20, images: [], createdAt: t1, storeId: 'st1', categoryId: 'c9' },
    ]);
    serviceListing.findMany.mockResolvedValue([
      { id: 's1', title: 'خدمة', price: 30, images: [], createdAt: t3, providerId: 'sp1', categoryId: 'c8' },
    ]);
    ad.count.mockResolvedValue(1);
    product.count.mockResolvedValue(1);
    serviceListing.count.mockResolvedValue(1);

    const result = await followsService.getFollowingFeed('u1', 1, 20);
    expect(result.items.map(i => `${i.type}:${i.id}`)).toEqual([
      'PRODUCT:p1',
      'AD:a1',
      'SERVICE:s1',
    ]);
    expect(result.meta.total).toBe(3);
  });

  it('returns an empty feed without store/provider lookups when nothing is followed', async () => {
    follow.findMany.mockResolvedValue([]);
    ad.findMany.mockResolvedValue([]);
    product.findMany.mockResolvedValue([]);
    serviceListing.findMany.mockResolvedValue([]);
    ad.count.mockResolvedValue(0);
    product.count.mockResolvedValue(0);
    serviceListing.count.mockResolvedValue(0);
    const result = await followsService.getFollowingFeed('u1', 1, 20);
    expect(result.items).toEqual([]);
    expect(storeDetails.findMany).not.toHaveBeenCalled();
    expect(providerDetails.findMany).not.toHaveBeenCalled();
  });
});
