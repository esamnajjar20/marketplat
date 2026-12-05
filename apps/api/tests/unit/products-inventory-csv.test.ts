import { BadRequestError } from '../../src/shared/errors/BadRequestError';
import { prisma } from '../../src/config/prisma';
import { requireStoreAccessForProducts } from '../../src/modules/commerce/stores/store-members.service';
import { productsService } from '../../src/modules/commerce/products/products.service';
import {
  importProductInventoryCsv,
  streamStoreProductsCsv,
} from '../../src/modules/commerce/products/products-inventory-csv';

jest.mock('../../src/config/prisma', () => ({
  prisma: { product: { findMany: jest.fn() } },
}));
jest.mock('../../src/modules/commerce/stores/store-members.service', () => ({
  requireStoreAccessForProducts: jest.fn(),
}));
jest.mock('../../src/modules/commerce/products/products.service', () => ({
  productsService: { updateProduct: jest.fn() },
}));
jest.mock('../../src/shared/go-worker/requestJsonWithFallback', () => ({
  requestJsonWithGoFallback: jest.fn(async (options: { runExpressFallback: () => Promise<unknown> }) =>
    options.runExpressFallback()
  ),
}));

const mockStore = { id: 'store-1' };
const findMany = prisma.product.findMany as jest.Mock;
const requireStoreAccess = requireStoreAccessForProducts as jest.Mock;
const updateProduct = productsService.updateProduct as jest.Mock;

describe('product inventory CSV', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    requireStoreAccess.mockResolvedValue(mockStore);
    findMany.mockResolvedValue([{ id: 'p1' }]);
    updateProduct.mockResolvedValue({ id: 'p1' });
  });

  it('validates a full CSV before applying existing-product updates through productsService', async () => {
    const csv =
      'productId,name,price,stockQuantity\r\n' +
      'p1,"Android, phone",120,0\r\n';

    const result = await importProductInventoryCsv('user-1', 'store-1', csv);

    expect(requireStoreAccess).toHaveBeenCalledWith('user-1', 'manageProducts', 'store-1');
    expect(findMany).toHaveBeenCalledWith({
      where: { storeId: 'store-1', id: { in: ['p1'] }, status: { not: 'DELETED' } },
      select: { id: true },
    });
    expect(updateProduct).toHaveBeenCalledWith('user-1', 'p1', {
      price: 120,
      stockQuantity: 0,
    });
    expect(result).toMatchObject({
      storeId: 'store-1',
      totalRows: 1,
      updatedRows: 1,
      failedRows: 0,
      failures: [],
    });
  });

  it('rejects duplicate product IDs before any update', async () => {
    const csv = 'productId,price\np1,100\np1,90';
    await expect(importProductInventoryCsv('user-1', 'store-1', csv)).rejects.toThrow(
      BadRequestError
    );
    expect(findMany).not.toHaveBeenCalled();
    expect(updateProduct).not.toHaveBeenCalled();
  });

  it('rejects a file that references a product outside the selected store atomically', async () => {
    findMany.mockResolvedValue([]);
    const csv = 'productId,price\np1,100';
    await expect(importProductInventoryCsv('user-1', 'store-1', csv)).rejects.toThrow(
      'No rows were changed'
    );
    expect(updateProduct).not.toHaveBeenCalled();
  });

  it('continues after a per-product business-rule failure and reports partial results', async () => {
    findMany.mockResolvedValue([{ id: 'p1' }, { id: 'p2' }]);
    updateProduct
      .mockRejectedValueOnce(new BadRequestError('discountPrice must be less than price')) // a store-side rule rejects p1 after CSV parsing passed
      .mockResolvedValueOnce({ id: 'p2' });

    const result = await importProductInventoryCsv(
      'user-1',
      'store-1',
      'productId,price,discountPrice\np1,100,90\np2,200,180'
    );

    expect(updateProduct).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({
      totalRows: 2,
      updatedRows: 1,
      failedRows: 1,
      failures: [
        {
          rowNumber: 2,
          productId: 'p1',
          message: 'discountPrice must be less than price',
        },
      ],
    });
  });

  it('exports a BOM-prefixed, formula-safe CSV in bounded pages', async () => {
    findMany.mockResolvedValueOnce([
      {
        id: 'p1',
        name: '=1+1',
        price: '10.00',
        discountPrice: null,
        wholesalePrice: null,
        wholesaleMinQty: null,
        availability: 'IN_STOCK',
        stockQuantity: 1,
        views: 2,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-02T00:00:00.000Z'),
        category: { name: 'Phones', nameAr: 'هواتف' },
      },
    ]);

    const chunks: string[] = [];
    for await (const chunk of streamStoreProductsCsv('store-1')) chunks.push(chunk);
    const output = chunks.join('');

    expect(output.startsWith('\uFEFFproductId,name,category')).toBe(true);
    expect(output).toContain("p1,'=1+1,هواتف,10.00");
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { storeId: 'store-1', status: { not: 'DELETED' } },
        take: 500,
        orderBy: { id: 'asc' },
      })
    );
  });
});
