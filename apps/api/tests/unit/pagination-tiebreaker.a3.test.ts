/**
 * Mission batch 2 (A3-commerce-stores): offset pagination must be stable.
 *
 * Postgres only guarantees row order for the columns in ORDER BY. When rows
 * tie on every sort key — trivially common here:
 *   - stores directory sorted by `name` (duplicate store names) or even the
 *     default (plan has only two values, createdAt can collide on bulk seeds),
 *   - customers list where lastPurchaseAt is NULL for every customer that
 *     never bought (i.e. most of them) —
 * the database is free to return tied rows in any order *per query*. With
 * LIMIT/OFFSET paging that means the same row can appear on page 1 and page
 * 2, or never appear at all. Every peer module in this codebase already
 * appends a unique `id` tiebreaker (promotions, store-reviews,
 * store-followers, quick-replies); these three queries did not.
 *
 * Each test below fails against the pre-fix repository (no `id` in orderBy)
 * and passes with the fix.
 */
import { storesRepository } from '../../src/modules/commerce/stores/stores.repository';
import { customersRepository } from '../../src/modules/commerce/customers/customers.repository';
import { prisma } from '../../src/config/prisma';

jest.mock('../../src/config/prisma', () => ({
  prisma: {
    storeDetails: {
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
    },
    product: { count: jest.fn() },
    customer: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
    },
    $queryRaw: jest.fn().mockResolvedValue([]),
    $transaction: jest.fn((ops: unknown[]) => Promise.all(ops)),
  },
}));

const orderByOf = (model: 'storeDetails' | 'customer') =>
  (prisma[model].findMany as jest.Mock).mock.calls[0][0].orderBy;

describe('stable pagination tiebreakers (A3)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (prisma.storeDetails.findMany as jest.Mock).mockResolvedValue([]);
    (prisma.storeDetails.count as jest.Mock).mockResolvedValue(0);
    (prisma.customer.findMany as jest.Mock).mockResolvedValue([]);
    (prisma.customer.count as jest.Mock).mockResolvedValue(0);
  });

  it('stores directory default sort ends with a unique id tiebreaker', async () => {
    await storesRepository.findMany({});

    const orderBy = orderByOf('storeDetails');
    expect(orderBy[orderBy.length - 1]).toEqual({ id: 'desc' });
    expect(orderBy).toEqual([{ plan: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }]);
  });

  it('stores directory name sort (heavy ties) ends with a unique id tiebreaker', async () => {
    await storesRepository.findMany({ sortBy: 'name', sortOrder: 'asc' });

    const orderBy = orderByOf('storeDetails');
    expect(orderBy).toEqual([{ plan: 'desc' }, { name: 'asc' }, { id: 'desc' }]);
  });

  it('admin store directory paginates with a unique id tiebreaker', async () => {
    await storesRepository.findManyForAdmin({ skip: 20, take: 10 });

    const orderBy = orderByOf('storeDetails');
    expect(orderBy[orderBy.length - 1]).toEqual({ id: 'desc' });
  });

  it('admin store directory feature-requested view keeps the tiebreaker', async () => {
    await storesRepository.findManyForAdmin({ skip: 0, take: 20, featureRequested: true });

    const orderBy = orderByOf('storeDetails');
    expect(orderBy).toEqual([
      { featureRequestedAt: 'desc' },
      { createdAt: 'desc' },
      { id: 'desc' },
    ]);
  });

  it('customers list (lastPurchaseAt mostly NULL) ends with a unique id tiebreaker', async () => {
    await customersRepository.list('seller-1', { page: 2, limit: 10 });

    const orderBy = orderByOf('customer');
    expect(orderBy[orderBy.length - 1]).toEqual({ id: 'asc' });
    expect(orderBy).toEqual([{ lastPurchaseAt: 'desc' }, { name: 'asc' }, { id: 'asc' }]);
  });
});
