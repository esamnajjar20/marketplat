/**
 * X3-SEC (mission batch 3): the public GET
 * /follows/target/:targetType/:targetId/followers route must apply the same
 * visibility gates as the dedicated follower-list readers. Before the fix it
 * called the ungated followsService.getFollowers for every target type, so
 * anonymous callers could enumerate followers of suspended/inactive users and
 * of PENDING/BLOCKED stores.
 */
import { followsService } from '../../src/modules/engagement/follows/follows.service';
import { followsRepository } from '../../src/modules/engagement/follows/follows.repository';
import { prisma } from '../../src/config/prisma';
import { FollowTargetType } from '@prisma/client';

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

const db = prisma as unknown as {
  user: { findUnique: jest.Mock };
  storeDetails: { findUnique: jest.Mock };
};
const repo = followsRepository as unknown as { listFollowers: jest.Mock };

const EMPTY_PAGE = { items: [], total: 0 };

describe('followsService.getTargetFollowers visibility gates', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    repo.listFollowers.mockResolvedValue(EMPTY_PAGE);
  });

  it('USER target: missing or inactive user -> USER_NOT_FOUND, no list query', async () => {
    db.user.findUnique.mockResolvedValue(null);
    await expect(
      followsService.getTargetFollowers(FollowTargetType.USER, 'u-missing', 1, 20)
    ).rejects.toMatchObject({ code: 'USER_NOT_FOUND' });
    expect(repo.listFollowers).not.toHaveBeenCalled();
  });

  it('USER target: suspended seller -> PUBLIC_ACCOUNT_BLOCKED, no list query', async () => {
    db.user.findUnique.mockResolvedValue({
      id: 'u1',
      name: 'Seller',
      isActive: true,
      sellerProfile: { suspended: true },
    });
    await expect(
      followsService.getTargetFollowers(FollowTargetType.USER, 'u1', 1, 20)
    ).rejects.toMatchObject({ code: 'PUBLIC_ACCOUNT_BLOCKED' });
    expect(repo.listFollowers).not.toHaveBeenCalled();
  });

  it('USER target: active public user -> followers listed', async () => {
    db.user.findUnique.mockResolvedValue({
      id: 'u1',
      name: 'Seller',
      isActive: true,
      sellerProfile: { suspended: false },
    });
    const result = await followsService.getTargetFollowers(FollowTargetType.USER, 'u1', 1, 20);
    expect(repo.listFollowers).toHaveBeenCalledWith(FollowTargetType.USER, 'u1', 1, 20);
    expect(result.items).toEqual([]);
  });

  it('STORE target: non-ACTIVE store -> STORE_NOT_FOUND, no list query', async () => {
    db.storeDetails.findUnique.mockResolvedValue({
      id: 's1',
      status: 'PENDING',
      sellerProfile: { suspended: false, user: { isActive: true } },
    });
    await expect(
      followsService.getTargetFollowers(FollowTargetType.STORE, 's1', 1, 20)
    ).rejects.toMatchObject({ code: 'STORE_NOT_FOUND' });
    expect(repo.listFollowers).not.toHaveBeenCalled();
  });

  it('STORE target: suspended owner -> PUBLIC_ACCOUNT_BLOCKED, no list query', async () => {
    db.storeDetails.findUnique.mockResolvedValue({
      id: 's1',
      status: 'ACTIVE',
      sellerProfile: { suspended: true, user: { isActive: true } },
    });
    await expect(
      followsService.getTargetFollowers(FollowTargetType.STORE, 's1', 1, 20)
    ).rejects.toMatchObject({ code: 'PUBLIC_ACCOUNT_BLOCKED' });
    expect(repo.listFollowers).not.toHaveBeenCalled();
  });

  it('STORE target: active store with active owner -> followers listed', async () => {
    db.storeDetails.findUnique.mockResolvedValue({
      id: 's1',
      status: 'ACTIVE',
      sellerProfile: { suspended: false, user: { isActive: true } },
    });
    const result = await followsService.getTargetFollowers(FollowTargetType.STORE, 's1', 1, 20);
    expect(repo.listFollowers).toHaveBeenCalledWith(FollowTargetType.STORE, 's1', 1, 20);
    expect(result.items).toEqual([]);
  });

  it('CATEGORY target: public reference data, no user/store gate queries', async () => {
    const result = await followsService.getTargetFollowers(
      FollowTargetType.CATEGORY,
      'AD:cat-1',
      1,
      20
    );
    expect(repo.listFollowers).toHaveBeenCalledWith(FollowTargetType.CATEGORY, 'AD:cat-1', 1, 20);
    expect(db.user.findUnique).not.toHaveBeenCalled();
    expect(db.storeDetails.findUnique).not.toHaveBeenCalled();
    expect(result.items).toEqual([]);
  });
});
