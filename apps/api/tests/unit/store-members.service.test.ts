/**
 * store-members.service unit coverage (coverage batch 3).
 */
import {
  storeMembersService,
  requireStoreAccess,
  requireStoreAccessForProducts,
} from '../../src/modules/commerce/stores/store-members.service';
import { storeMembersRepository } from '../../src/modules/commerce/stores/store-members.repository';
import { storesRepository } from '../../src/modules/commerce/stores/stores.repository';
import { sellersRepository } from '../../src/modules/identity/sellers/sellers.repository';
import { notificationEvents } from '../../src/modules/engagement/notifications/notifications.service';
import { auditLog } from '../../src/shared/audit/auditLog';
import { prisma } from '../../src/config/prisma';

jest.mock('../../src/config/prisma', () => ({
  prisma: {
    user: { findUnique: jest.fn() },
    storeMember: { findMany: jest.fn(), count: jest.fn() },
    $transaction: jest.fn(),
  },
}));
jest.mock('../../src/modules/commerce/stores/store-members.repository', () => ({
  storeMembersRepository: {
    findActive: jest.fn(),
    findActiveOrPending: jest.fn(),
    findById: jest.fn(),
    updateRole: jest.fn(),
    softRemove: jest.fn(),
    findManyByStoreId: jest.fn(),
    findActiveByUserId: jest.fn(),
  },
}));
jest.mock('../../src/modules/commerce/stores/stores.repository', () => ({
  storesRepository: {
    findByIdForAccess: jest.fn(),
    findBySlugForAccess: jest.fn(),
    findBySellerProfileId: jest.fn(),
    findManyForStaffAccess: jest.fn(),
  },
}));
jest.mock('../../src/modules/identity/sellers/sellers.repository', () => ({
  sellersRepository: { findByUserId: jest.fn() },
}));
jest.mock('../../src/modules/engagement/notifications/notifications.service', () => ({
  notificationEvents: { onStoreMemberInvited: jest.fn().mockResolvedValue({ count: 1 }) },
}));
jest.mock('../../src/shared/audit/auditLog', () => ({
  auditLog: jest.fn().mockResolvedValue(undefined),
  AuditEvent: { STORE_MEMBER_INVITED: 'STORE_MEMBER_INVITED', STORE_MEMBER_REMOVED: 'STORE_MEMBER_REMOVED' },
}));
jest.mock('../../src/shared/jobs/backgroundTask', () => ({ reportBackgroundFailure: jest.fn() }));
jest.mock('../../src/shared/observability/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}));

const members = storeMembersRepository as unknown as {
  findActive: jest.Mock;
  findActiveOrPending: jest.Mock;
  findById: jest.Mock;
  updateRole: jest.Mock;
  softRemove: jest.Mock;
  findManyByStoreId: jest.Mock;
  findActiveByUserId: jest.Mock;
};
const stores = storesRepository as unknown as {
  findByIdForAccess: jest.Mock;
  findBySlugForAccess: jest.Mock;
  findBySellerProfileId: jest.Mock;
  findManyForStaffAccess: jest.Mock;
};
const sellers = sellersRepository as unknown as { findByUserId: jest.Mock };
const userFind = prisma.user.findUnique as jest.Mock;
const storeMemberFindMany = prisma.storeMember.findMany as jest.Mock;
const storeMemberCount = prisma.storeMember.count as jest.Mock;
const $transaction = prisma.$transaction as jest.Mock;

const storeRow = (over: Record<string, unknown> = {}) => ({
  id: 'st1',
  name: 'متجر',
  slug: 'matjar',
  status: 'ACTIVE',
  plan: 'FREE',
  sellerProfileId: 'sp1',
  sellerProfile: { id: 'sp1', userId: 'owner1', suspended: false },
  ...over,
});

const memberRow = (over: Record<string, unknown> = {}) => ({
  id: 'm1',
  storeId: 'st1',
  userId: 'u2',
  role: 'STAFF',
  status: 'ACTIVE',
  invitedAt: new Date('2026-01-01'),
  ...over,
});

const activeUser = { id: 'u2', email: 'u2@x.com', name: 'سامي', isActive: true };

describe('requireStoreAccess', () => {
  beforeEach(() => jest.clearAllMocks());

  it('resolves by id then slug and 404s when neither hits', async () => {
    stores.findByIdForAccess.mockResolvedValue(null);
    stores.findBySlugForAccess.mockResolvedValue(null);
    await expect(requireStoreAccess('u1', 'nope')).rejects.toMatchObject({
      code: 'STORE_NOT_FOUND',
    });
  });

  it('returns the owner kind for the owning user without a membership lookup', async () => {
    stores.findByIdForAccess.mockResolvedValue(storeRow());
    const access = await requireStoreAccess('owner1', 'st1', 'manageProducts');
    expect(access.kind).toBe('owner');
    expect(members.findActive).not.toHaveBeenCalled();
  });

  it('blocks management on BLOCKED stores and suspended owners, even for the owner', async () => {
    stores.findByIdForAccess.mockResolvedValue(storeRow({ status: 'BLOCKED' }));
    await expect(requireStoreAccess('owner1', 'st1', 'manageProducts')).rejects.toMatchObject({
      code: 'STORE_BLOCKED',
    });
    // read-only access (no capability) is still allowed
    const access = await requireStoreAccess('owner1', 'st1');
    expect(access.kind).toBe('owner');

    stores.findByIdForAccess.mockResolvedValue(
      storeRow({ sellerProfile: { id: 'sp1', userId: 'owner1', suspended: true } })
    );
    await expect(requireStoreAccess('owner1', 'st1', 'manageProducts')).rejects.toMatchObject({
      code: 'STORE_OWNER_SUSPENDED',
    });
  });

  it('denies non-members and enforces the capability matrix', async () => {
    stores.findByIdForAccess.mockResolvedValue(storeRow());
    members.findActive.mockResolvedValue(null);
    await expect(requireStoreAccess('u2', 'st1')).rejects.toMatchObject({
      code: 'STORE_ACCESS_DENIED',
    });

    members.findActive.mockResolvedValue(memberRow({ role: 'EDITOR' }));
    await expect(requireStoreAccess('u2', 'st1', 'managePromotions')).rejects.toMatchObject({
      code: 'STORE_ROLE_INSUFFICIENT',
    });
    const access = await requireStoreAccess('u2', 'st1', 'manageProducts');
    expect(access).toMatchObject({ kind: 'member', role: 'EDITOR' });
  });
});

describe('storeMembersService.invite', () => {
  beforeEach(() => jest.clearAllMocks());

  const okTx = (created: unknown) =>
    $transaction.mockImplementation(async (cb: (tx: unknown) => unknown) =>
      cb({
        storeMember: {
          findFirst: jest.fn().mockResolvedValue(null),
          count: jest.fn().mockResolvedValue(0),
          create: jest.fn().mockResolvedValue(created),
        },
      })
    );

  it('creates a PENDING membership and fires audit + notification', async () => {
    stores.findByIdForAccess.mockResolvedValue(storeRow());
    userFind.mockResolvedValue(activeUser);
    sellers.findByUserId.mockResolvedValue(null);
    okTx({ id: 'm9', status: 'PENDING' });
    const result = await storeMembersService.invite('owner1', 'st1', {
      email: 'U2@x.com ',
      role: 'STAFF',
    } as never);
    expect(result).toMatchObject({ id: 'm9' });
    expect(userFind).toHaveBeenCalledWith(
      expect.objectContaining({ where: { email: 'u2@x.com' } })
    );
    expect(auditLog).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'STORE_MEMBER_INVITED', userId: 'owner1' })
    );
    expect(notificationEvents.onStoreMemberInvited).toHaveBeenCalledWith('u2', 'st1', 'm9', 'متجر');
  });

  it('only the owner can invite a MANAGER', async () => {
    stores.findByIdForAccess.mockResolvedValue(storeRow());
    members.findActive.mockResolvedValue(memberRow({ role: 'MANAGER', userId: 'mgr1' }));
    await expect(
      storeMembersService.invite('mgr1', 'st1', { email: 'u2@x.com', role: 'MANAGER' } as never)
    ).rejects.toMatchObject({ code: 'STORE_OWNER_ONLY' });
  });

  it('rejects unknown/inactive targets, self-invites and the store owner', async () => {
    stores.findByIdForAccess.mockResolvedValue(storeRow());
    userFind.mockResolvedValue(null);
    await expect(
      storeMembersService.invite('owner1', 'st1', { email: 'x@x.com', role: 'STAFF' } as never)
    ).rejects.toMatchObject({ code: 'USER_NOT_FOUND' });

    userFind.mockResolvedValue({ ...activeUser, id: 'owner1' });
    await expect(
      storeMembersService.invite('owner1', 'st1', { email: 'x@x.com', role: 'STAFF' } as never)
    ).rejects.toMatchObject({ code: 'CANNOT_INVITE_SELF' });

    userFind.mockResolvedValue(activeUser);
    sellers.findByUserId.mockResolvedValue({ id: 'sp1' });
    await expect(
      storeMembersService.invite('owner1', 'st1', { email: 'x@x.com', role: 'STAFF' } as never)
    ).rejects.toMatchObject({ code: 'ALREADY_STORE_OWNER' });
  });

  it('rejects duplicate membership and over-cap stores inside the transaction', async () => {
    stores.findByIdForAccess.mockResolvedValue(storeRow());
    userFind.mockResolvedValue(activeUser);
    sellers.findByUserId.mockResolvedValue(null);

    $transaction.mockImplementation(async (cb: (tx: unknown) => unknown) =>
      cb({
        storeMember: {
          findFirst: jest.fn().mockResolvedValue({ id: 'm0', status: 'ACTIVE' }),
          count: jest.fn(),
          create: jest.fn(),
        },
      })
    );
    await expect(
      storeMembersService.invite('owner1', 'st1', { email: 'x@x.com', role: 'STAFF' } as never)
    ).rejects.toMatchObject({ code: 'ALREADY_MEMBER' });

    $transaction.mockImplementation(async (cb: (tx: unknown) => unknown) =>
      cb({
        storeMember: {
          findFirst: jest.fn().mockResolvedValue(null),
          count: jest.fn().mockResolvedValue(5), // FREE plan cap
          create: jest.fn(),
        },
      })
    );
    await expect(
      storeMembersService.invite('owner1', 'st1', { email: 'x@x.com', role: 'STAFF' } as never)
    ).rejects.toMatchObject({ code: 'STORE_MEMBER_LIMIT' });
  });

  it('FEATURED stores get 20 seats', async () => {
    stores.findByIdForAccess.mockResolvedValue(storeRow({ plan: 'FEATURED' }));
    userFind.mockResolvedValue(activeUser);
    sellers.findByUserId.mockResolvedValue(null);
    $transaction.mockImplementation(async (cb: (tx: unknown) => unknown) =>
      cb({
        storeMember: {
          findFirst: jest.fn().mockResolvedValue(null),
          count: jest.fn().mockResolvedValue(19),
          create: jest.fn().mockResolvedValue({ id: 'm10' }),
        },
      })
    );
    const result = await storeMembersService.invite('owner1', 'st1', {
      email: 'x@x.com',
      role: 'STAFF',
    } as never);
    expect(result).toMatchObject({ id: 'm10' });
  });

  it('translates a P2034 serialization failure into the right conflict', async () => {
    stores.findByIdForAccess.mockResolvedValue(storeRow());
    userFind.mockResolvedValue(activeUser);
    sellers.findByUserId.mockResolvedValue(null);
    $transaction.mockRejectedValue({ code: 'P2034' });

    // a concurrent invite won the race
    members.findActiveOrPending.mockResolvedValue({ id: 'm0', status: 'PENDING' });
    storeMemberCount.mockResolvedValue(1);
    await expect(
      storeMembersService.invite('owner1', 'st1', { email: 'x@x.com', role: 'STAFF' } as never)
    ).rejects.toMatchObject({ code: 'ALREADY_MEMBER' });

    // no member but capacity filled
    members.findActiveOrPending.mockResolvedValue(null);
    storeMemberCount.mockResolvedValue(5);
    await expect(
      storeMembersService.invite('owner1', 'st1', { email: 'x@x.com', role: 'STAFF' } as never)
    ).rejects.toMatchObject({ code: 'STORE_MEMBER_LIMIT' });

    // neither: generic retry conflict
    members.findActiveOrPending.mockResolvedValue(null);
    storeMemberCount.mockResolvedValue(0);
    await expect(
      storeMembersService.invite('owner1', 'st1', { email: 'x@x.com', role: 'STAFF' } as never)
    ).rejects.toMatchObject({ code: 'STORE_MEMBER_CONFLICT' });
  });
});

describe('storeMembersService.acceptInvite', () => {
  beforeEach(() => jest.clearAllMocks());

  const acceptTx = (member: unknown, updatedCount = 1) =>
    $transaction.mockImplementation(async (cb: (tx: unknown) => unknown) =>
      cb({
        storeMember: {
          findUnique: jest.fn().mockResolvedValue(member),
          count: jest.fn().mockResolvedValue(1),
          updateMany: jest.fn().mockResolvedValue({ count: updatedCount }),
          findUniqueOrThrow: jest.fn().mockResolvedValue({ ...(member as object), status: 'ACTIVE' }),
        },
      })
    );

  it('activates a pending invitation for its invitee', async () => {
    acceptTx({ id: 'm1', userId: 'u2', storeId: 'st1', status: 'PENDING', store: { plan: 'FREE' } });
    const result = await storeMembersService.acceptInvite('u2', 'm1');
    expect(result.status).toBe('ACTIVE');
  });

  it('rejects missing, foreign and non-pending invitations', async () => {
    acceptTx(null);
    await expect(storeMembersService.acceptInvite('u2', 'm1')).rejects.toMatchObject({
      code: 'INVITE_NOT_FOUND',
    });
    acceptTx({ id: 'm1', userId: 'u9', status: 'PENDING', store: { plan: 'FREE' } });
    await expect(storeMembersService.acceptInvite('u2', 'm1')).rejects.toMatchObject({
      code: 'INVITE_NOT_YOURS',
    });
    acceptTx({ id: 'm1', userId: 'u2', status: 'ACTIVE', store: { plan: 'FREE' } });
    await expect(storeMembersService.acceptInvite('u2', 'm1')).rejects.toMatchObject({
      code: 'INVITE_NOT_PENDING',
    });
  });

  it('rejects legacy over-capacity stores and lost races', async () => {
    $transaction.mockImplementation(async (cb: (tx: unknown) => unknown) =>
      cb({
        storeMember: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'm1', userId: 'u2', storeId: 'st1', status: 'PENDING', store: { plan: 'FREE' },
          }),
          count: jest.fn().mockResolvedValue(6), // > FREE cap of 5
          updateMany: jest.fn(),
          findUniqueOrThrow: jest.fn(),
        },
      })
    );
    await expect(storeMembersService.acceptInvite('u2', 'm1')).rejects.toMatchObject({
      code: 'STORE_MEMBER_LIMIT',
    });

    acceptTx({ id: 'm1', userId: 'u2', storeId: 'st1', status: 'PENDING', store: { plan: 'FREE' } }, 0);
    await expect(storeMembersService.acceptInvite('u2', 'm1')).rejects.toMatchObject({
      code: 'INVITE_NOT_PENDING',
    });
  });

  it('maps P2034 to a retry conflict', async () => {
    $transaction.mockRejectedValue({ code: 'P2034' });
    await expect(storeMembersService.acceptInvite('u2', 'm1')).rejects.toMatchObject({
      code: 'STORE_MEMBER_CONFLICT',
    });
  });
});

describe('storeMembersService.updateRole', () => {
  beforeEach(() => jest.clearAllMocks());

  it('owner can change any role; MANAGER cannot promote to or edit a MANAGER', async () => {
    stores.findByIdForAccess.mockResolvedValue(storeRow());
    members.findById.mockResolvedValue(memberRow());
    members.updateRole.mockResolvedValue(memberRow({ role: 'EDITOR' }));
    const result = await storeMembersService.updateRole('owner1', 'st1', 'm1', {
      role: 'EDITOR',
    } as never);
    expect(result.role).toBe('EDITOR');

    // MANAGER actor promoting to MANAGER → owner only
    members.findActive.mockResolvedValue(memberRow({ userId: 'mgr1', role: 'MANAGER' }));
    await expect(
      storeMembersService.updateRole('mgr1', 'st1', 'm1', { role: 'MANAGER' } as never)
    ).rejects.toMatchObject({ code: 'STORE_OWNER_ONLY' });

    // MANAGER actor changing an existing MANAGER → owner only
    members.findById.mockResolvedValue(memberRow({ role: 'MANAGER' }));
    await expect(
      storeMembersService.updateRole('mgr1', 'st1', 'm1', { role: 'STAFF' } as never)
    ).rejects.toMatchObject({ code: 'STORE_OWNER_ONLY' });
  });

  it('rejects unknown, cross-store and removed memberships', async () => {
    stores.findByIdForAccess.mockResolvedValue(storeRow());
    members.findById.mockResolvedValue(null);
    await expect(
      storeMembersService.updateRole('owner1', 'st1', 'm1', { role: 'STAFF' } as never)
    ).rejects.toMatchObject({ code: 'MEMBER_NOT_FOUND' });

    members.findById.mockResolvedValue(memberRow({ storeId: 'other' }));
    await expect(
      storeMembersService.updateRole('owner1', 'st1', 'm1', { role: 'STAFF' } as never)
    ).rejects.toMatchObject({ code: 'MEMBER_NOT_FOUND' });

    members.findById.mockResolvedValue(memberRow({ status: 'REMOVED' }));
    await expect(
      storeMembersService.updateRole('owner1', 'st1', 'm1', { role: 'STAFF' } as never)
    ).rejects.toMatchObject({ code: 'MEMBER_REMOVED' });
  });
});

describe('storeMembersService.remove', () => {
  beforeEach(() => jest.clearAllMocks());

  it('is idempotent on already-removed memberships', async () => {
    stores.findByIdForAccess.mockResolvedValue(storeRow());
    members.findById.mockResolvedValue(memberRow({ status: 'REMOVED' }));
    await storeMembersService.remove('owner1', 'st1', 'm1');
    expect(members.softRemove).not.toHaveBeenCalled();
  });

  it('lets a member leave even while the store is blocked', async () => {
    stores.findByIdForAccess.mockResolvedValue(storeRow({ status: 'BLOCKED' }));
    members.findById.mockResolvedValue(memberRow({ userId: 'u2' }));
    await storeMembersService.remove('u2', 'st1', 'm1');
    expect(members.softRemove).toHaveBeenCalledWith('m1');
    expect(auditLog).toHaveBeenCalledWith(
      expect.objectContaining({ details: expect.objectContaining({ wasSelf: true }) })
    );
  });

  it('MANAGER can remove STAFF but not another MANAGER; outsiders cannot remove', async () => {
    stores.findByIdForAccess.mockResolvedValue(storeRow());
    // actor is a MANAGER member
    members.findActive.mockResolvedValue(memberRow({ userId: 'mgr1', role: 'MANAGER' }));

    members.findById.mockResolvedValue(memberRow({ userId: 'u2', role: 'STAFF' }));
    await storeMembersService.remove('mgr1', 'st1', 'm1');
    expect(members.softRemove).toHaveBeenCalledWith('m1');

    members.findById.mockResolvedValue(memberRow({ userId: 'u3', role: 'MANAGER' }));
    await expect(storeMembersService.remove('mgr1', 'st1', 'm1')).rejects.toMatchObject({
      code: 'STORE_OWNER_ONLY',
    });

    members.findActive.mockResolvedValue(memberRow({ userId: 'ed1', role: 'EDITOR' }));
    members.findById.mockResolvedValue(memberRow({ userId: 'u2', role: 'STAFF' }));
    await expect(storeMembersService.remove('ed1', 'st1', 'm1')).rejects.toMatchObject({
      code: 'STORE_ROLE_INSUFFICIENT',
    });
  });

  it('404s on cross-store members', async () => {
    stores.findByIdForAccess.mockResolvedValue(storeRow());
    members.findById.mockResolvedValue(memberRow({ storeId: 'other' }));
    await expect(storeMembersService.remove('owner1', 'st1', 'm1')).rejects.toMatchObject({
      code: 'MEMBER_NOT_FOUND',
    });
  });
});

describe('storeMembersService list paths', () => {
  beforeEach(() => jest.clearAllMocks());

  it('list returns members with pagination meta for owners and members', async () => {
    stores.findByIdForAccess.mockResolvedValue(storeRow());
    members.findManyByStoreId.mockResolvedValue({ members: [{ id: 'm1' }], total: 1 });
    const result = await storeMembersService.list('owner1', 'st1', { page: 1, limit: 20 } as never);
    expect(result.items).toEqual([{ id: 'm1' }]);
    expect(result.meta).toMatchObject({ total: 1, page: 1, limit: 20 });
  });

  it('listMyActiveMemberships and listMyPendingInvites query by user and status', async () => {
    storeMemberFindMany.mockResolvedValue([{ id: 'm1' }]);
    const active = await storeMembersService.listMyActiveMemberships('u2');
    expect(active).toEqual([{ id: 'm1' }]);
    expect(storeMemberFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'u2', status: 'ACTIVE' } })
    );

    storeMemberFindMany.mockResolvedValue([{ id: 'm2' }]);
    const pending = await storeMembersService.listMyPendingInvites('u2');
    expect(pending).toEqual([{ id: 'm2' }]);
    expect(storeMemberFindMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { userId: 'u2', status: 'PENDING' } })
    );
  });
});

describe('requireStoreAccessForProducts', () => {
  beforeEach(() => jest.clearAllMocks());

  it('uses the central gate when a store id is given', async () => {
    stores.findByIdForAccess.mockResolvedValue(storeRow());
    const store = await requireStoreAccessForProducts('owner1', 'manageProducts', 'st1');
    expect(store.id).toBe('st1');
  });

  it('owner path: suspended seller and BLOCKED own store are forbidden', async () => {
    sellers.findByUserId.mockResolvedValue({ id: 'sp1', suspended: true });
    await expect(requireStoreAccessForProducts('owner1')).rejects.toMatchObject({
      code: 'SELLER_SUSPENDED',
    });

    sellers.findByUserId.mockResolvedValue({ id: 'sp1', suspended: false });
    stores.findBySellerProfileId.mockResolvedValue({ id: 'st1', status: 'BLOCKED' });
    await expect(requireStoreAccessForProducts('owner1')).rejects.toMatchObject({
      code: 'STORE_BLOCKED',
    });
  });

  it('staff path: picks the oldest capable membership and skips blocked stores', async () => {
    sellers.findByUserId.mockResolvedValue(null);
    members.findActiveByUserId.mockResolvedValue([
      memberRow({ id: 'mA', storeId: 'stA', role: 'EDITOR', invitedAt: new Date('2026-01-05') }),
      memberRow({ id: 'mB', storeId: 'stB', role: 'EDITOR', invitedAt: new Date('2026-01-01') }),
    ]);
    stores.findManyForStaffAccess.mockResolvedValue([
      { id: 'stA', status: 'ACTIVE', sellerProfile: { suspended: false } },
      { id: 'stB', status: 'ACTIVE', sellerProfile: { suspended: false } },
    ]);
    const store = await requireStoreAccessForProducts('u2', 'manageProducts');
    expect(store.id).toBe('stB'); // oldest invitedAt wins

    // same memberships but the oldest store is BLOCKED → falls to the next
    stores.findManyForStaffAccess.mockResolvedValue([
      { id: 'stA', status: 'ACTIVE', sellerProfile: { suspended: false } },
      { id: 'stB', status: 'BLOCKED', sellerProfile: { suspended: false } },
    ]);
    const second = await requireStoreAccessForProducts('u2', 'manageProducts');
    expect(second.id).toBe('stA');
  });

  it('staff path: suspended store owner is forbidden, STAFF lacks manageProducts → STORE_REQUIRED', async () => {
    sellers.findByUserId.mockResolvedValue(null);
    members.findActiveByUserId.mockResolvedValue([memberRow({ role: 'EDITOR' })]);
    stores.findManyForStaffAccess.mockResolvedValue([
      { id: 'st1', status: 'ACTIVE', sellerProfile: { suspended: true } },
    ]);
    await expect(requireStoreAccessForProducts('u2')).rejects.toMatchObject({
      code: 'STORE_OWNER_SUSPENDED',
    });

    members.findActiveByUserId.mockResolvedValue([memberRow({ role: 'STAFF' })]);
    stores.findManyForStaffAccess.mockResolvedValue([]);
    await expect(requireStoreAccessForProducts('u2', 'manageProducts')).rejects.toMatchObject({
      code: 'STORE_REQUIRED',
    });
  });
});
