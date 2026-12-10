import {
  productsRepository,
  productWithRelations,
  productPublicDetailWithRelations,
} from '../../src/modules/commerce/products/products.repository';
import { prisma } from '../../src/config/prisma';
import { NotFoundError } from '../../src/shared/errors/NotFoundError';

jest.mock('../../src/config/prisma', () => ({
  prisma: {
    product: {
      findUnique: jest.fn(),
      update: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
    },
    $queryRaw: jest.fn().mockResolvedValue([]),
    $transaction: jest.fn(),
  },
}));

const mockTx = { product: { create: jest.fn() } } as any;
const storeId = 'store-1';


describe('productsRepository', () => {
  beforeEach(() => jest.clearAllMocks());

  describe('create', () => {
    it('creates a product with all provided fields under the given storeId', async () => {
      const data = {
        categoryId: 'cat-1',
        name: 'Product 1',
        description: 'A long enough description',
        images: ['http://img'],
        price: 100,
        discountPrice: 80,
        wholesalePrice: 70,
        wholesaleMinQty: 10,
        availability: 'IN_STOCK' as const,
      };
      mockTx.product.create.mockResolvedValue({ id: 'product-1' });

      await productsRepository.create(mockTx, storeId, data);

      expect(mockTx.product.create).toHaveBeenCalledWith({
        data: {
          storeId,
          categoryId: data.categoryId,
          name: data.name,
          description: data.description,
          images: data.images,
          price: data.price,
          discountPrice: data.discountPrice,
          wholesalePrice: data.wholesalePrice,
          wholesaleMinQty: data.wholesaleMinQty,
          availability: data.availability,
          stockQuantity: null,
        },
      });
    });

    it('creates a product without optional wholesale/discount fields', async () => {
      const data = {
        categoryId: 'cat-1',
        name: 'Product 1',
        description: 'A long enough description',
        images: [] as string[],
        price: 50,
        availability: 'IN_STOCK' as const,
      };
      mockTx.product.create.mockResolvedValue({ id: 'product-2' });

      await productsRepository.create(mockTx, storeId, data);

      const call = mockTx.product.create.mock.calls[0][0];
      expect(call.data.discountPrice).toBeUndefined();
      expect(call.data.wholesalePrice).toBeUndefined();
      expect(call.data.wholesaleMinQty).toBeUndefined();
    });
  });

  describe('findById / findPublicById / incrementViews', () => {
    it('findById queries by id only, with no relations included', async () => {
      (prisma.product.findUnique as jest.Mock).mockResolvedValue(null);
      await productsRepository.findById('product-1');
      expect(prisma.product.findUnique).toHaveBeenCalledWith({ where: { id: 'product-1' } });
    });

    it('findPublicById includes store+sellerProfile, storeType product fields and category', async () => {
      (prisma.product.findUnique as jest.Mock).mockResolvedValue(null);
      await productsRepository.findPublicById('product-1');
      expect(prisma.product.findUnique).toHaveBeenCalledWith({
        where: { id: 'product-1' },
        include: productWithRelations,
      });
      expect(productWithRelations.store.include.sellerProfile).toBe(true);
      expect(productWithRelations.store.include.storeType.include.fields).toEqual({
        where: { isActive: true, scope: 'PRODUCT' },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      });
      expect(productWithRelations.category).toEqual({
        select: { id: true, name: true, nameAr: true },
      });
    });

    it('findPublicDetailById projects owner state and one live promotion in the detail lookup', async () => {
      (prisma.product.findUnique as jest.Mock).mockResolvedValue(null);
      await productsRepository.findPublicDetailById('product-1');
      expect(prisma.product.findUnique).toHaveBeenCalledWith({
        where: { id: 'product-1' }, include: productPublicDetailWithRelations,
      });
      expect(productPublicDetailWithRelations.store.include.sellerProfile).toEqual({
        include: { user: { select: { isActive: true } } },
      });
      expect(productPublicDetailWithRelations.promotions).toEqual({
        where: { status: { in: ['SCHEDULED', 'ACTIVE'] } }, take: 1,
      });
    });

    it('incrementViews increments the views counter by 1', async () => {
      (prisma.product.update as jest.Mock).mockResolvedValue({});
      await productsRepository.incrementViews('product-1');
      expect(prisma.product.update).toHaveBeenCalledWith({
        where: { id: 'product-1' },
        data: { views: { increment: 1 } },
      });
    });
  });

  describe('update / softDelete', () => {
    it('update passes through the given partial data', async () => {
      (prisma.product.update as jest.Mock).mockResolvedValue({});
      await productsRepository.update('product-1', 'store-1', { name: 'New name', price: 99 });
      expect(prisma.product.update).toHaveBeenCalledWith({
        where: { id: 'product-1', storeId: 'store-1' },
        data: { name: 'New name', price: 99 },
      });
    });

    it('softDelete sets status to DELETED', async () => {
      (prisma.product.update as jest.Mock).mockResolvedValue({});
      await productsRepository.softDelete('product-1', 'store-1');
      expect(prisma.product.update).toHaveBeenCalledWith({
        where: { id: 'product-1', storeId: 'store-1' },
        data: { status: 'DELETED' },
      });
    });
  });

  describe('findMany — filter branches', () => {
    beforeEach(() => {
      (prisma.product.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.product.count as jest.Mock).mockResolvedValue(0);
    });

    it('applies only the base ACTIVE + store-ACTIVE filter with no optional filters given', async () => {
      await productsRepository.findMany({} as any);
      const call = (prisma.product.findMany as jest.Mock).mock.calls[0][0];
      expect(call.where).toEqual({
        status: 'ACTIVE',
        store: { status: 'ACTIVE', sellerProfile: { suspended: false, user: { isActive: true } } },
      });
      expect(call.orderBy).toEqual({ createdAt: 'desc' });
    });

    it('applies categoryId filter', async () => {
      await productsRepository.findMany({ categoryId: 'cat-1' } as any);
      const call = (prisma.product.findMany as jest.Mock).mock.calls[0][0];
      expect(call.where.categoryId).toBe('cat-1');
    });

    it('applies storeId filter', async () => {
      await productsRepository.findMany({ storeId: 'store-1' } as any);
      const call = (prisma.product.findMany as jest.Mock).mock.calls[0][0];
      expect(call.where.storeId).toBe('store-1');
    });

    it('applies availability filter', async () => {
      await productsRepository.findMany({ availability: 'LIMITED' } as any);
      const call = (prisma.product.findMany as jest.Mock).mock.calls[0][0];
      expect(call.where.availability).toBe('LIMITED');
    });

    // PROMO-1 (): relation filter powering the Home "عروض
    // مميزة" section and /products?hasPromotion=true — see this
    // model's own doc comment in the repository for the status-based
    // (not window-checked) staleness tradeoff.
    it('applies the hasPromotion filter as a promotions relation "some" filter', async () => {
      await productsRepository.findMany({ hasPromotion: true } as any);
      const call = (prisma.product.findMany as jest.Mock).mock.calls[0][0];
      expect(call.where.promotions).toEqual({
        some: { status: { in: ['SCHEDULED', 'ACTIVE'] } },
      });
    });

    it('omits the promotions filter entirely when hasPromotion is false or undefined', async () => {
      await productsRepository.findMany({ hasPromotion: false } as any);
      let call = (prisma.product.findMany as jest.Mock).mock.calls[0][0];
      expect(call.where.promotions).toBeUndefined();

      await productsRepository.findMany({} as any);
      call = (prisma.product.findMany as jest.Mock).mock.calls[1][0];
      expect(call.where.promotions).toBeUndefined();
    });

    // PROMO-1 (, full scope): the `promotions` key is a
    // separate top-level filter from `store`/`categoryId`/`OR`, so it
    // must combine cleanly with them rather than one silently
    // replacing another — this test closes the "combination with other
    // filters untested" gap flagged for the minimal version.
    it('combines hasPromotion with city and categoryId while full-text search adds an ID constraint', async () => {
      (prisma.$queryRaw as jest.Mock).mockResolvedValueOnce([{ id: 'product-1' }]);
      await productsRepository.findMany({
        hasPromotion: true,
        city: 'Gaza',
        categoryId: 'cat-1',
        search: 'خلاط',
      } as any);
      const call = (prisma.product.findMany as jest.Mock).mock.calls[0][0];

      expect(call.where.promotions).toEqual({
        some: { status: { in: ['SCHEDULED', 'ACTIVE'] } },
      });
      expect(call.where.categoryId).toBe('cat-1');
      expect(call.where.store).toEqual({
        status: 'ACTIVE',
        sellerProfile: { suspended: false, user: { isActive: true } },
        city: 'Gaza',
      });
      expect(call.where.id).toEqual({ in: ['product-1'] });
      expect(call.where.OR).toBeUndefined();
    });

    it('applies city filter via the store relation (overriding the base store filter)', async () => {
      await productsRepository.findMany({ city: 'Gaza' } as any);
      const call = (prisma.product.findMany as jest.Mock).mock.calls[0][0];
      expect(call.where.store).toEqual({
        status: 'ACTIVE',
        sellerProfile: { suspended: false, user: { isActive: true } },
        city: 'Gaza',
      });
    });

    it('applies only minPrice when maxPrice is omitted', async () => {
      await productsRepository.findMany({ minPrice: 50 } as any);
      const call = (prisma.product.findMany as jest.Mock).mock.calls[0][0];
      expect(call.where.price).toEqual({ gte: 50 });
    });

    it('applies only maxPrice when minPrice is omitted', async () => {
      await productsRepository.findMany({ maxPrice: 200 } as any);
      const call = (prisma.product.findMany as jest.Mock).mock.calls[0][0];
      expect(call.where.price).toEqual({ lte: 200 });
    });

    it('combines minPrice and maxPrice', async () => {
      await productsRepository.findMany({ minPrice: 50, maxPrice: 200 } as any);
      const call = (prisma.product.findMany as jest.Mock).mock.calls[0][0];
      expect(call.where.price).toEqual({ gte: 50, lte: 200 });
    });

    it('constrains results to the full-text-search matching ids (no ILIKE OR)', async () => {
      (prisma.$queryRaw as jest.Mock).mockResolvedValueOnce([{ id: 'product-1' }, { id: 'product-2' }]);
      await productsRepository.findMany({ search: 'phone' } as any);
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
      const call = (prisma.product.findMany as jest.Mock).mock.calls[0][0];
      expect(call.where.id).toEqual({ in: ['product-1', 'product-2'] });
      expect(call.where.OR).toBeUndefined();
    });

    it('returns an empty page without querying products when full-text search matches nothing', async () => {
      (prisma.$queryRaw as jest.Mock).mockResolvedValueOnce([]);
      const result = await productsRepository.findMany({ search: 'phone' } as any);
      expect(result).toEqual({ products: [], total: 0 });
      expect(prisma.product.findMany).not.toHaveBeenCalled();
      expect(prisma.product.count).not.toHaveBeenCalled();
    });

    it('combines every optional filter at once', async () => {
      (prisma.$queryRaw as jest.Mock).mockResolvedValueOnce([{ id: 'product-1' }]);
      await productsRepository.findMany({
        categoryId: 'cat-1',
        storeId: 'store-1',
        city: 'Gaza',
        availability: 'OUT_OF_STOCK',
        minPrice: 50,
        maxPrice: 200,
        search: 'phone',
        sortBy: 'price',
        sortOrder: 'asc',
      } as any);
      const call = (prisma.product.findMany as jest.Mock).mock.calls[0][0];
      expect(call.where).toEqual({
        status: 'ACTIVE',
        categoryId: 'cat-1',
        storeId: 'store-1',
        availability: 'OUT_OF_STOCK',
        store: { status: 'ACTIVE', sellerProfile: { suspended: false, user: { isActive: true } }, city: 'Gaza' },
        price: { gte: 50, lte: 200 },
        id: { in: ['product-1'] },
      });
      expect(call.orderBy).toEqual({ price: 'asc' });
    });

    it('applies pagination skip/take', async () => {
      await productsRepository.findMany({ page: 3, limit: 10 } as any);
      const call = (prisma.product.findMany as jest.Mock).mock.calls[0][0];
      expect(call.skip).toBe(20);
      expect(call.take).toBe(10);
    });

    it('returns products and total', async () => {
      (prisma.product.findMany as jest.Mock).mockResolvedValue([{ id: 'product-1' }]);
      (prisma.product.count as jest.Mock).mockResolvedValue(1);

      const result = await productsRepository.findMany({} as any);

      expect(result).toEqual({ products: [{ id: 'product-1' }], total: 1 });
    });
  });

  describe('findManyByStoreId', () => {
    beforeEach(() => {
      (prisma.product.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.product.count as jest.Mock).mockResolvedValue(0);
    });

    it('excludes DELETED products by default when no status filter is given', async () => {
      await productsRepository.findManyByStoreId(storeId, {});
      const call = (prisma.product.findMany as jest.Mock).mock.calls[0][0];
      expect(call.where).toEqual({ storeId, status: { not: 'DELETED' } });
    });

    it('filters to the exact status when one is given', async () => {
      await productsRepository.findManyByStoreId(storeId, { status: 'PAUSED' });
      const call = (prisma.product.findMany as jest.Mock).mock.calls[0][0];
      expect(call.where).toEqual({ storeId, status: 'PAUSED' });
    });

    it('orders by createdAt desc', async () => {
      await productsRepository.findManyByStoreId(storeId, {});
      const call = (prisma.product.findMany as jest.Mock).mock.calls[0][0];
      expect(call.orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);
    });

    it('applies default pagination', async () => {
      await productsRepository.findManyByStoreId(storeId, {});
      const call = (prisma.product.findMany as jest.Mock).mock.calls[0][0];
      expect(call.skip).toBe(0);
      expect(call.take).toBe(20);
    });

    it('applies custom pagination', async () => {
      await productsRepository.findManyByStoreId(storeId, { page: 2, limit: 5 });
      const call = (prisma.product.findMany as jest.Mock).mock.calls[0][0];
      expect(call.skip).toBe(5);
      expect(call.take).toBe(5);
    });

    it('returns products and total', async () => {
      (prisma.product.findMany as jest.Mock).mockResolvedValue([{ id: 'product-1' }]);
      (prisma.product.count as jest.Mock).mockResolvedValue(1);

      const result = await productsRepository.findManyByStoreId(storeId, {});

      expect(result).toEqual({ products: [{ id: 'product-1' }], total: 1 });
    });
  });

  // Regression: updateWithStockMovement used to throw
  // `new Error('PRODUCT_NOT_FOUND')`. The service layer's own findById
  // returns soft-deleted rows, so PATCH /products/:id or /:id/stock on an
  // already-DELETED product deterministically reached that line, and the
  // plain Error surfaced to the client as a 500 (error.middleware has no
  // mapping for it) instead of the 404 PRODUCT_NOT_FOUND every other
  // missing-product path returns.
  describe('updateWithStockMovement — missing/deleted product error shape', () => {
    const buildTx = (
      lockedRow: { id: string; storeId: string; stockQuantity: number | null; status: string } | null
    ) => ({
      $queryRaw: jest.fn().mockResolvedValue(lockedRow ? [lockedRow] : []),
      product: { findUnique: jest.fn(), update: jest.fn() },
      stockMovement: { create: jest.fn() },
    });

    it('throws NotFoundError (404), not a plain 500 Error, when the product is soft-deleted', async () => {
      const tx = buildTx({ id: 'product-1', storeId, stockQuantity: 5, status: 'DELETED' });
      (prisma.$transaction as jest.Mock).mockImplementation((cb: any) => cb(tx));

      await expect(
        productsRepository.updateWithStockMovement('product-1', storeId, 'user-1', {
          stockQuantity: 9,
        })
      ).rejects.toBeInstanceOf(NotFoundError);
      expect(tx.product.update).not.toHaveBeenCalled();
    });

    it('throws NotFoundError when the locked row belongs to another store', async () => {
      const tx = buildTx({ id: 'product-1', storeId: 'store-2', stockQuantity: 5, status: 'ACTIVE' });
      (prisma.$transaction as jest.Mock).mockImplementation((cb: any) => cb(tx));

      await expect(
        productsRepository.updateWithStockMovement('product-1', storeId, 'user-1', {
          stockQuantity: 9,
        })
      ).rejects.toBeInstanceOf(NotFoundError);
      expect(tx.product.update).not.toHaveBeenCalled();
    });

    it('throws NotFoundError when the row does not exist at all', async () => {
      const tx = buildTx(null);
      (prisma.$transaction as jest.Mock).mockImplementation((cb: any) => cb(tx));

      await expect(
        productsRepository.updateWithStockMovement('missing', storeId, 'user-1', {
          stockQuantity: 9,
        })
      ).rejects.toBeInstanceOf(NotFoundError);
    });
  });
});
