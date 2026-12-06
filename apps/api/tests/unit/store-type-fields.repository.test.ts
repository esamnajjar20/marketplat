/**
 * store-type-fields.repository unit coverage (coverage batch 4).
 */
import { storeTypeFieldsRepository } from '../../src/modules/commerce/store-types/store-type-fields.repository';
import { prisma } from '../../src/config/prisma';

jest.mock('../../src/config/prisma', () => ({
  prisma: {
    storeTypeField: { findMany: jest.fn(), findUnique: jest.fn(), create: jest.fn(), update: jest.fn() },
    storeDetails: { count: jest.fn() },
    product: { count: jest.fn() },
    $queryRaw: jest.fn(),
  },
}));

const field = prisma.storeTypeField as unknown as {
  findMany: jest.Mock;
  findUnique: jest.Mock;
  create: jest.Mock;
  update: jest.Mock;
};
const storeCount = prisma.storeDetails.count as jest.Mock;
const productCount = prisma.product.count as jest.Mock;
const $queryRaw = prisma.$queryRaw as jest.Mock;

describe('storeTypeFieldsRepository', () => {
  beforeEach(() => jest.clearAllMocks());

  it('findActive filters by active flag and optional scope, sorted by sortOrder', async () => {
    field.findMany.mockResolvedValue([]);
    await storeTypeFieldsRepository.findActive('t1');
    expect(field.findMany).toHaveBeenCalledWith({
      where: { storeTypeId: 't1', isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    await storeTypeFieldsRepository.findActive('t1', 'PRODUCT');
    expect(field.findMany).toHaveBeenLastCalledWith({
      where: { storeTypeId: 't1', isActive: true, scope: 'PRODUCT' },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
  });

  it('findAll includes inactive fields and findById uses findUnique', async () => {
    field.findMany.mockResolvedValue([]);
    await storeTypeFieldsRepository.findAll('t1');
    expect(field.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { storeTypeId: 't1' } })
    );
    field.findUnique.mockResolvedValue({ id: 'f1' });
    expect(await storeTypeFieldsRepository.findById('f1')).toEqual({ id: 'f1' });
  });

  it('counts stores and products by type', async () => {
    storeCount.mockResolvedValue(7);
    expect(await storeTypeFieldsRepository.countStoresByType('t1')).toBe(7);
    productCount.mockResolvedValue(42);
    expect(await storeTypeFieldsRepository.countProductsByType('t1')).toBe(42);
    expect(productCount).toHaveBeenCalledWith({ where: { store: { storeTypeId: 't1' } } });
  });

  it('countRecordsWithAttribute reads raw counts for both scopes', async () => {
    $queryRaw.mockResolvedValue([{ count: 5n }]);
    expect(await storeTypeFieldsRepository.countRecordsWithAttribute('t1', 'STORE', 'color')).toBe(5);
    expect(await storeTypeFieldsRepository.countRecordsWithAttribute('t1', 'PRODUCT', 'color')).toBe(5);

    $queryRaw.mockResolvedValue([]);
    expect(await storeTypeFieldsRepository.countRecordsWithAttribute('t1', 'STORE', 'x')).toBe(0);
  });

  it('countRecordsMissingRequiredAttribute reads raw counts for both scopes', async () => {
    $queryRaw.mockResolvedValue([{ count: 3n }]);
    expect(
      await storeTypeFieldsRepository.countRecordsMissingRequiredAttribute('t1', 'STORE', 'warranty')
    ).toBe(3);
    expect(
      await storeTypeFieldsRepository.countRecordsMissingRequiredAttribute('t1', 'PRODUCT', 'warranty')
    ).toBe(3);
  });

  it('create applies the documented defaults', async () => {
    field.create.mockResolvedValue({ id: 'f1' });
    await storeTypeFieldsRepository.create('t1', { key: 'color', labelAr: 'اللون', type: 'TEXT' } as never);
    const data = field.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      storeTypeId: 't1',
      key: 'color',
      scope: 'STORE',
      showOnCard: false,
      showOnPage: true,
      required: false,
      sortOrder: 0,
    });
    expect(data.options).toBeUndefined();
  });

  it('update only writes provided fields and maps null options to JsonNull', async () => {
    field.update.mockResolvedValue({});
    await storeTypeFieldsRepository.update('f1', { labelAr: 'جديد' } as never);
    expect(field.update.mock.calls[0][0].data).toEqual({ labelAr: 'جديد' });

    await storeTypeFieldsRepository.update('f1', { options: null, isActive: false } as never);
    const data = field.update.mock.calls[1][0].data;
    expect(data.isActive).toBe(false);
    expect(data.options).toBeDefined(); // Prisma.JsonNull sentinel, not SQL NULL
    expect(data.options).not.toBeNull();
  });
});
