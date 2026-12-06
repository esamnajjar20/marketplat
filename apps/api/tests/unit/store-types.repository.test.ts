/**
 * store-types.repository unit coverage (coverage batch 2).
 */
import { storeTypesRepository } from '../../src/modules/commerce/store-types/store-types.repository';
import { prisma } from '../../src/config/prisma';

jest.mock('../../src/config/prisma', () => ({
  prisma: {
    storeType: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
  },
}));

const storeType = prisma.storeType as unknown as {
  findMany: jest.Mock;
  findUnique: jest.Mock;
  create: jest.Mock;
  update: jest.Mock;
};

describe('storeTypesRepository', () => {
  beforeEach(() => jest.clearAllMocks());

  it('findActive returns only active types with visible-store counts, sorted', async () => {
    storeType.findMany.mockResolvedValue([{ id: 'st_auto', _count: { stores: 3 } }]);
    const result = await storeTypesRepository.findActive();
    expect(result).toEqual([{ id: 'st_auto', _count: { stores: 3 } }]);
    expect(storeType.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { isActive: true },
        orderBy: [{ sortOrder: 'asc' }, { nameAr: 'asc' }],
      })
    );
    // The count only includes publicly visible stores.
    const include = storeType.findMany.mock.calls[0][0].include;
    expect(include._count.select.stores.where).toEqual({
      status: 'ACTIVE',
      sellerProfile: { suspended: false, user: { isActive: true } },
    });
  });

  it('findById and findBySlug use findUnique with the right key', async () => {
    storeType.findUnique.mockResolvedValue(null);
    await storeTypesRepository.findById('st_auto');
    await storeTypesRepository.findBySlug('auto');
    expect(storeType.findUnique).toHaveBeenNthCalledWith(1, { where: { id: 'st_auto' } });
    expect(storeType.findUnique).toHaveBeenNthCalledWith(2, { where: { slug: 'auto' } });
  });

  it('create derives the id from the slug and fills defaults', async () => {
    storeType.create.mockResolvedValue({ id: 'st_auto' });
    await storeTypesRepository.create({
      slug: 'auto',
      nameAr: 'سيارات',
      icon: 'car',
      labels: { singular: 'سيارة' },
    } as never);
    const data = storeType.create.mock.calls[0][0].data;
    expect(data.id).toBe('st_auto');
    expect(data.slug).toBe('auto');
    expect(data.sortOrder).toBe(0);
    expect(data.freeProductLimit).toBeNull();
    expect(data.presentation.card.title).toBe('متجر');
  });

  it('update only writes the fields that were provided', async () => {
    storeType.update.mockResolvedValue({});
    await storeTypesRepository.update('st_auto', { nameAr: 'مركبات' } as never);
    expect(storeType.update).toHaveBeenCalledWith({
      where: { id: 'st_auto' },
      data: { nameAr: 'مركبات' },
    });
  });

  it('setActive toggles isActive', async () => {
    storeType.update.mockResolvedValue({});
    await storeTypesRepository.setActive('st_auto', false);
    expect(storeType.update).toHaveBeenCalledWith({
      where: { id: 'st_auto' },
      data: { isActive: false },
    });
  });

  it('findAllForAdmin returns every type sorted', async () => {
    storeType.findMany.mockResolvedValue([]);
    await storeTypesRepository.findAllForAdmin();
    expect(storeType.findMany).toHaveBeenCalledWith({
      orderBy: [{ sortOrder: 'asc' }, { nameAr: 'asc' }],
    });
  });
});
