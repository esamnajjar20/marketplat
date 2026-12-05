import { salesService } from '../../src/modules/commerce/sales/sales.service';
import { salesRepository } from '../../src/modules/commerce/sales/sales.repository';
import { invoicesService } from '../../src/modules/commerce/sales/invoices.service';
import { requireStoreAccess } from '../../src/modules/commerce/stores/store-members.service';
import { prisma } from '../../src/config/prisma';
import { NotFoundError } from '../../src/shared/errors/NotFoundError';

jest.mock('../../src/modules/commerce/sales/sales.repository');
jest.mock('../../src/modules/commerce/sales/invoices.service');
jest.mock('../../src/modules/commerce/stores/store-members.service');
jest.mock('../../src/config/prisma', () => ({
  prisma: {
    saleRecord: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
    },
    salePayment: { findUnique: jest.fn() },
    saleReturn: { findUnique: jest.fn() },
    product: { findUnique: jest.fn(), findMany: jest.fn(), update: jest.fn() },
    ad: { findUnique: jest.fn() },
    serviceListing: { findUnique: jest.fn() },
    serviceRequest: { findUnique: jest.fn() },
    user: {
      findUnique: jest.fn().mockResolvedValue({ salesCostTrackingEnabled: false }),
      update: jest.fn(),
    },
    storeDetails: { findFirst: jest.fn() },
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        saleRecord: { findUnique: jest.fn(), create: jest.fn(), update: jest.fn() },
      })
    ),
    $queryRaw: jest.fn().mockResolvedValue([]),
  },
}));

const tx = {
  customer: { findFirst: jest.fn(), create: jest.fn(), update: jest.fn() },
  saleRecord: {
    update: jest.fn(),
    findUnique: jest.fn(),
    findMany: jest.fn(),
    aggregate: jest.fn(),
    delete: jest.fn(),
  },
  salePayment: {
    findUnique: jest.fn(),
    findFirst: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
  },
  saleReturn: { findUnique: jest.fn(), findFirst: jest.fn(), delete: jest.fn() },
  salesAuditEntry: { create: jest.fn() },
  stockMovement: { create: jest.fn() },
  product: { update: jest.fn() },
  saleInstallment: {
    createMany: jest.fn(),
    findUnique: jest.fn(),
    findMany: jest.fn(),
    update: jest.fn(),
  },
  saleItem: { create: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
  $queryRaw: jest.fn(),
};

const base = {
  entityType: 'FREE' as const,
  entityTitle: 'Manual sale',
  quantity: 2,
  unitPrice: 25,
  buyerName: 'Customer',
  paidAmount: 50,
  currency: 'ILS',
};

describe('salesService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (prisma.$transaction as jest.Mock).mockImplementation(async (fn: any) => fn(tx));
    (invoicesService.nextInvoiceNumber as jest.Mock).mockResolvedValue('INV-2026-0001');
    (salesRepository.create as jest.Mock).mockResolvedValue({
      id: 'sale-1',
      ...base,
      sellerId: 'user-1',
      totalPrice: 50,
      dueAmount: 0,
      returns: [],
      items: [],
      customerId: null,
    });
    (salesRepository.findByIdTx as jest.Mock).mockResolvedValue({ id: 'sale-1' });
    (tx.saleRecord.findMany as jest.Mock).mockResolvedValue([]);
  });

  const matchingReplaySale = {
    id: 'sale-existing',
    sellerId: 'user-1',
    offlineOperationId: 'op-1',
    entityType: 'FREE',
    entityId: null,
    entityTitle: 'Manual sale',
    quantity: 2,
    unitPrice: 25,
    totalPrice: 50,
    paidAmount: 50,
    currency: 'ILS',
    buyerName: 'Customer',
    buyerPhone: null,
    customerId: null,
    serviceRequestId: null,
    dueDate: null,
    note: null,
    internalNote: null,
    soldAt: new Date('2026-01-01T00:00:00.000Z'),
    items: [
      {
        entityType: 'FREE',
        entityId: null,
        productId: null,
        title: 'Manual sale',
        quantity: 2,
        unitPrice: 25,
        lineTotal: 50,
      },
    ],
    payments: [],
    installments: [],
  };

  it('returns the existing sale for the same offline operation idempotency key and payload', async () => {
    (prisma.saleRecord.findFirst as jest.Mock).mockResolvedValue({ id: 'sale-existing' });
    (salesRepository.findById as jest.Mock).mockResolvedValue(matchingReplaySale);
    const result = await salesService.create('user-1', base, 'op-1');
    expect(result).toEqual(matchingReplaySale);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects reusing a sale idempotency key with a different payload', async () => {
    (prisma.saleRecord.findFirst as jest.Mock).mockResolvedValue({ id: 'sale-existing' });
    (salesRepository.findById as jest.Mock).mockResolvedValue(matchingReplaySale);
    await expect(
      salesService.create('user-1', { ...base, quantity: 3 }, 'op-1')
    ).rejects.toMatchObject({ code: 'SALE_OPERATION_CONFLICT' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('creates a paid free-form sale with a server-generated invoice number', async () => {
    const result = await salesService.create('user-1', base);
    expect(invoicesService.nextInvoiceNumber).toHaveBeenCalled();
    expect(salesRepository.create).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        invoiceNumber: 'INV-2026-0001',
        totalPrice: 50,
        paidAmount: 50,
        dueAmount: 0,
        paymentStatus: 'PAID',
      })
    );
    expect(result).toEqual({ id: 'sale-1' });
  });

  it('requires store management access before associating a free-form sale with a store', async () => {
    (requireStoreAccess as jest.Mock).mockRejectedValue(new Error('store access denied'));

    await expect(
      salesService.create('user-1', { ...base, storeId: 'other-store' })
    ).rejects.toThrow('store access denied');

    expect(requireStoreAccess).toHaveBeenCalledWith('user-1', 'other-store', 'manageProducts');
    expect(salesRepository.create).not.toHaveBeenCalled();
  });

  it('persists the canonical authorized store id for a free-form sale', async () => {
    (requireStoreAccess as jest.Mock).mockResolvedValue({
      kind: 'owner',
      store: { id: 'canonical-store-id' },
    });

    await salesService.create('user-1', { ...base, storeId: 'store-slug-or-id' });

    expect(salesRepository.create).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        store: { connect: { id: 'canonical-store-id' } },
      })
    );
  });

  it('loads a POS cart in one product query and authorizes its store once', async () => {
    const products = [
      {
        id: 'product-1',
        name: 'First',
        images: ['first.jpg'],
        price: 10,
        costPrice: 4,
        storeId: 'store-1',
        status: 'ACTIVE',
      },
      {
        id: 'product-2',
        name: 'Second',
        images: [],
        price: 20,
        costPrice: 8,
        storeId: 'store-1',
        status: 'ACTIVE',
      },
    ];
    (prisma.product.findMany as jest.Mock).mockResolvedValue(products);
    (requireStoreAccess as jest.Mock).mockResolvedValue({
      kind: 'owner',
      store: { id: 'store-1' },
    });
    tx.$queryRaw
      .mockResolvedValueOnce([
        { id: 'product-1', storeId: 'store-1', stockQuantity: 10, status: 'ACTIVE' },
      ])
      .mockResolvedValueOnce([
        { id: 'product-2', storeId: 'store-1', stockQuantity: 10, status: 'ACTIVE' },
      ]);
    (tx.stockMovement.create as jest.Mock).mockResolvedValue({ id: 'movement-1' });

    await salesService.create('user-1', {
      ...base,
      entityType: 'PRODUCT',
      paidAmount: 0,
      items: [
        { productId: 'product-1', quantity: 2, unitPrice: 10, discount: 0 },
        { productId: 'product-2', quantity: 1, unitPrice: 20, discount: 0 },
      ],
    });

    expect(prisma.product.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.product.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ['product-1', 'product-2'] } },
        select: expect.objectContaining({ id: true, storeId: true, status: true }),
      })
    );
    expect(prisma.product.findUnique).not.toHaveBeenCalled();
    expect(requireStoreAccess).toHaveBeenCalledTimes(1);
    expect(requireStoreAccess).toHaveBeenCalledWith('user-1', 'store-1', 'manageProducts');
    expect(tx.saleItem.create).toHaveBeenCalledTimes(2);
  });

  it('rejects a mixed-store POS cart before sale creation', async () => {
    (prisma.product.findMany as jest.Mock).mockResolvedValue([
      {
        id: 'product-1',
        name: 'First',
        images: [],
        price: 10,
        costPrice: null,
        storeId: 'store-1',
        status: 'ACTIVE',
      },
      {
        id: 'product-2',
        name: 'Second',
        images: [],
        price: 20,
        costPrice: null,
        storeId: 'store-2',
        status: 'ACTIVE',
      },
    ]);
    (requireStoreAccess as jest.Mock).mockResolvedValue({
      kind: 'owner',
      store: { id: 'store-1' },
    });

    await expect(
      salesService.create('user-1', {
        ...base,
        entityType: 'PRODUCT',
        items: [
          { productId: 'product-1', quantity: 1, unitPrice: 10, discount: 0 },
          { productId: 'product-2', quantity: 1, unitPrice: 20, discount: 0 },
        ],
      })
    ).rejects.toMatchObject({ code: 'POS_MULTI_STORE_NOT_SUPPORTED' });

    expect(prisma.product.findMany).toHaveBeenCalledTimes(1);
    expect(requireStoreAccess).toHaveBeenCalledTimes(2);
    expect(requireStoreAccess).toHaveBeenNthCalledWith(1, 'user-1', 'store-1', 'manageProducts');
    expect(requireStoreAccess).toHaveBeenNthCalledWith(2, 'user-1', 'store-2', 'manageProducts');
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(salesRepository.create).not.toHaveBeenCalled();
  });

  it('reuses the current-month summary for both dashboard summary and comparison', async () => {
    const current = { totalRevenue: 100, totalCost: 30, netProfit: 70 } as any;
    const previous = { totalRevenue: 80, totalCost: 25, netProfit: 55 } as any;
    (salesRepository.summary as jest.Mock)
      .mockResolvedValueOnce(current)
      .mockResolvedValueOnce(previous);
    (salesRepository.topProducts as jest.Mock).mockResolvedValue([]);
    (salesRepository.topCustomers as jest.Mock).mockResolvedValue([]);
    (prisma.$queryRaw as jest.Mock).mockResolvedValue([
      { totalDue: 0, overdueDue: 0, dueToday: 0, debtorCount: 0n },
    ]);
    (prisma.product.findMany as jest.Mock).mockResolvedValue([]);

    const result = await salesService.dashboard('user-1');

    expect(salesRepository.summary).toHaveBeenCalledTimes(2);
    expect(result.summary).toBe(current);
    expect(result.compare.current).toBe(current);
    expect(result.compare.previous).toBe(previous);
    expect(result.compare.revenueChangePercentage).toBe(25);
  });

  it('locks and re-reads a sale before recalculating derived payment fields during edit', async () => {
    const freshSale = {
      id: 'sale-1',
      sellerId: 'user-1',
      customerId: null,
      totalPrice: 100,
      refundedAmount: 20,
      paidAmount: 30,
      dueAmount: 50,
      dueDate: null,
      items: [],
    };
    (salesRepository.findById as jest.Mock).mockResolvedValue(freshSale);
    (tx.$queryRaw as jest.Mock).mockResolvedValue([{ id: 'sale-1' }]);
    (tx.saleRecord.findUnique as jest.Mock).mockResolvedValue(freshSale);
    (tx.saleRecord.update as jest.Mock).mockResolvedValue({ id: 'sale-1' });
    (salesRepository.findByIdTx as jest.Mock).mockResolvedValue({
      id: 'sale-1',
      buyerName: 'Updated',
    });

    const result = await salesService.update('user-1', 'sale-1', { buyerName: 'Updated' });

    expect(tx.$queryRaw).toHaveBeenCalled();
    expect(tx.saleRecord.update).toHaveBeenCalledWith({
      where: { id: 'sale-1' },
      data: expect.objectContaining({
        buyerName: 'Updated',
        paymentStatus: 'PARTIAL',
        dueAmount: 50,
      }),
    });
    expect(result).toEqual({ id: 'sale-1', buyerName: 'Updated' });
  });

  it('recomputes customer purchase-date aggregates when a sale date is edited', async () => {
    const soldAt = new Date('2026-01-15T12:00:00.000Z');
    const freshSale = {
      id: 'sale-1',
      sellerId: 'user-1',
      customerId: 'customer-1',
      totalPrice: 100,
      refundedAmount: 0,
      paidAmount: 100,
      dueAmount: 0,
      dueDate: null,
      items: [],
    };
    (salesRepository.findById as jest.Mock).mockResolvedValue(freshSale);
    (tx.$queryRaw as jest.Mock).mockResolvedValue([{ id: 'sale-1' }]);
    (tx.saleRecord.findUnique as jest.Mock).mockResolvedValue(freshSale);
    (tx.saleRecord.aggregate as jest.Mock).mockResolvedValue({
      _sum: { totalPrice: 100, refundedAmount: 0, dueAmount: 0 },
      _count: { _all: 1 },
      _min: { soldAt },
      _max: { soldAt },
    });
    (tx.customer.update as jest.Mock).mockResolvedValue({});
    (tx.saleRecord.update as jest.Mock).mockResolvedValue({ id: 'sale-1' });
    (salesRepository.findByIdTx as jest.Mock).mockResolvedValue({ id: 'sale-1', soldAt });

    await salesService.update('user-1', 'sale-1', { soldAt });

    expect(tx.saleRecord.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { sellerId: 'user-1', customerId: 'customer-1' },
        _min: { soldAt: true },
        _max: { soldAt: true },
      })
    );
    expect(tx.customer.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'customer-1' },
        data: expect.objectContaining({ firstPurchaseAt: soldAt, lastPurchaseAt: soldAt }),
      })
    );
    // One lock serializes the sale mutation; the second serializes aggregate refreshes
    // across concurrent mutations of different sales for the same customer.
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
  });

  it('restores returned quantities on deletion only when they were not already restocked', async () => {
    const sale = {
      id: 'sale-1',
      sellerId: 'user-1',
      storeId: null,
      customerId: null,
      items: [
        {
          id: 'item-1',
          entityType: 'PRODUCT',
          productId: 'product-1',
          quantity: 10,
          returnedQuantity: 4,
          returns: [
            { quantity: 2, restockedToInventory: true },
            { quantity: 2, restockedToInventory: false },
          ],
        },
      ],
    };
    (salesRepository.findById as jest.Mock).mockResolvedValue(sale);
    (tx.$queryRaw as jest.Mock)
      .mockResolvedValueOnce([{ id: 'sale-1' }])
      .mockResolvedValueOnce([
        { id: 'product-1', storeId: 'store-1', stockQuantity: 5, status: 'ACTIVE' },
      ]);
    (tx.saleRecord.findUnique as jest.Mock).mockResolvedValue(sale);
    (tx.product.update as jest.Mock).mockResolvedValue({});

    await salesService.remove('user-1', 'sale-1');

    expect(tx.stockMovement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        productId: 'product-1',
        previousQuantity: 5,
        newQuantity: 13,
        delta: 8,
        reason: 'SALE_DELETE:sale-1:item-1',
      }),
    });
    expect(tx.product.update).toHaveBeenCalledWith({
      where: { id: 'product-1' },
      data: expect.objectContaining({ stockQuantity: 13 }),
    });
    expect(salesRepository.delete).toHaveBeenCalledWith(tx, 'sale-1');
  });

  it('replays a general sale payment with the same operation ID and payload without creating another payment', async () => {
    const sale = {
      id: 'sale-1',
      sellerId: 'user-1',
      customerId: null,
      totalPrice: 100,
      refundedAmount: 0,
      paidAmount: 20,
      dueAmount: 80,
      dueDate: null,
      items: [],
    };
    (salesRepository.findById as jest.Mock).mockResolvedValue(sale);
    (tx.$queryRaw as jest.Mock).mockResolvedValue([{ id: 'sale-1' }]);
    (tx.saleRecord.findUnique as jest.Mock).mockResolvedValue(sale);
    tx.salePayment.findUnique.mockResolvedValue({
      saleId: 'sale-1',
      amount: 20,
      method: 'CASH',
      transferRef: null,
      paidAt: new Date('2026-11-23T10:00:00.000Z'),
      note: null,
    });
    (salesRepository.findByIdTx as jest.Mock).mockResolvedValue({ id: 'sale-1', paidAmount: 20 });

    await expect(
      salesService.addPayment('user-1', 'sale-1', {
        amount: 20,
        method: 'CASH',
        offlineOperationId: 'sale-payment-op-001',
      })
    ).resolves.toEqual({ id: 'sale-1', paidAmount: 20 });

    expect(salesRepository.addPayment).not.toHaveBeenCalled();
    expect(tx.saleRecord.update).not.toHaveBeenCalled();
  });

  it('rejects reusing a general sale payment operation ID with different payment data', async () => {
    const sale = {
      id: 'sale-1',
      sellerId: 'user-1',
      customerId: null,
      totalPrice: 100,
      refundedAmount: 0,
      paidAmount: 20,
      dueAmount: 80,
      dueDate: null,
      items: [],
    };
    (salesRepository.findById as jest.Mock).mockResolvedValue(sale);
    (tx.$queryRaw as jest.Mock).mockResolvedValue([{ id: 'sale-1' }]);
    (tx.saleRecord.findUnique as jest.Mock).mockResolvedValue(sale);
    tx.salePayment.findUnique.mockResolvedValue({
      saleId: 'sale-1',
      amount: 20,
      method: 'CASH',
      transferRef: null,
      paidAt: new Date('2026-11-23T10:00:00.000Z'),
      note: null,
    });

    await expect(
      salesService.addPayment('user-1', 'sale-1', {
        amount: 25,
        method: 'CASH',
        offlineOperationId: 'sale-payment-op-001',
      })
    ).rejects.toMatchObject({ code: 'PAYMENT_OPERATION_CONFLICT' });
    expect(salesRepository.addPayment).not.toHaveBeenCalled();
  });

  it('persists the offline operation ID when creating a general sale payment', async () => {
    const sale = {
      id: 'sale-1',
      sellerId: 'user-1',
      customerId: null,
      totalPrice: 100,
      refundedAmount: 0,
      paidAmount: 20,
      dueAmount: 80,
      dueDate: null,
      items: [],
    };
    (salesRepository.findById as jest.Mock).mockResolvedValue(sale);
    (tx.$queryRaw as jest.Mock).mockResolvedValue([{ id: 'sale-1' }]);
    (tx.saleRecord.findUnique as jest.Mock).mockResolvedValue(sale);
    tx.salePayment.findUnique.mockResolvedValue(null);
    (salesRepository.findByIdTx as jest.Mock).mockResolvedValue({ id: 'sale-1', paidAmount: 30 });

    await salesService.addPayment('user-1', 'sale-1', {
      amount: 10,
      method: 'CASH',
      offlineOperationId: 'sale-payment-op-002',
    });

    expect(salesRepository.addPayment).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        offlineOperationId: 'sale-payment-op-002',
        sale: { connect: { id: 'sale-1' } },
        amount: 10,
      })
    );
  });

  it('replays a sale return with the same operation ID and rejects changed payloads', async () => {
    const sale = {
      id: 'sale-1',
      sellerId: 'user-1',
      customerId: null,
      totalPrice: 100,
      refundedAmount: 10,
      paidAmount: 100,
      dueDate: null,
      items: [
        {
          id: 'item-1',
          entityType: 'FREE',
          productId: null,
          quantity: 2,
          returnedQuantity: 1,
          lineTotal: 100,
          returns: [{ quantity: 1, refundAmount: 10, restockedToInventory: false }],
        },
      ],
    };
    (salesRepository.findById as jest.Mock).mockResolvedValue(sale);
    (tx.$queryRaw as jest.Mock).mockResolvedValue([{ id: 'sale-1' }]);
    (tx.saleRecord.findUnique as jest.Mock).mockResolvedValue(sale);
    tx.saleReturn.findUnique.mockResolvedValue({
      saleId: 'sale-1',
      itemId: 'item-1',
      quantity: 1,
      refundAmount: 10,
      reason: 'OTHER',
      reasonNote: null,
      restockedToInventory: false,
    });
    (salesRepository.findByIdTx as jest.Mock).mockResolvedValue({ id: 'sale-1' });

    await expect(
      salesService.addReturn('user-1', 'sale-1', {
        itemId: 'item-1',
        quantity: 1,
        refundAmount: 10,
        reason: 'OTHER',
        restockedToInventory: false,
        offlineOperationId: 'sale-return-op-001',
      })
    ).resolves.toEqual({ id: 'sale-1' });
    await expect(
      salesService.addReturn('user-1', 'sale-1', {
        itemId: 'item-1',
        quantity: 1,
        refundAmount: 15,
        reason: 'OTHER',
        restockedToInventory: false,
        offlineOperationId: 'sale-return-op-001',
      })
    ).rejects.toMatchObject({ code: 'RETURN_OPERATION_CONFLICT' });
    expect(salesRepository.addReturn).not.toHaveBeenCalled();
    expect(tx.saleItem.update).not.toHaveBeenCalled();
  });

  it('rejects a refund above the proportional value of the returned item quantity', async () => {
    const sale = {
      id: 'sale-1',
      sellerId: 'user-1',
      storeId: null,
      customerId: null,
      totalPrice: 100,
      refundedAmount: 0,
      paidAmount: 100,
      dueDate: null,
      items: [
        {
          id: 'item-1',
          entityType: 'FREE',
          productId: null,
          quantity: 2,
          returnedQuantity: 0,
          lineTotal: 100,
          returns: [],
        },
      ],
    };
    (salesRepository.findById as jest.Mock).mockResolvedValue(sale);
    (tx.$queryRaw as jest.Mock).mockResolvedValue([{ id: 'sale-1' }]);
    (tx.saleRecord.findUnique as jest.Mock).mockResolvedValue(sale);

    await expect(
      salesService.addReturn('user-1', 'sale-1', {
        itemId: 'item-1',
        quantity: 1,
        refundAmount: 75,
        reason: 'OTHER',
        restockedToInventory: false,
      } as any)
    ).rejects.toThrow('Refund exceeds the refundable value of the returned item quantity.');

    expect(salesRepository.addReturn).not.toHaveBeenCalled();
    expect(tx.saleItem.update).not.toHaveBeenCalled();
  });

  it('subtracts previous item refunds when calculating the next quantity refund ceiling', async () => {
    const sale = {
      id: 'sale-1',
      sellerId: 'user-1',
      storeId: null,
      customerId: null,
      totalPrice: 100,
      refundedAmount: 40,
      paidAmount: 100,
      dueDate: null,
      items: [
        {
          id: 'item-1',
          entityType: 'FREE',
          productId: null,
          quantity: 2,
          returnedQuantity: 1,
          lineTotal: 100,
          returns: [{ quantity: 1, refundAmount: 40, restockedToInventory: false }],
        },
      ],
    };
    (salesRepository.findById as jest.Mock).mockResolvedValue(sale);
    (tx.$queryRaw as jest.Mock).mockResolvedValue([{ id: 'sale-1' }]);
    (tx.saleRecord.findUnique as jest.Mock).mockResolvedValue(sale);
    (salesRepository.findByIdTx as jest.Mock).mockResolvedValue({ id: 'sale-1' });

    await expect(
      salesService.addReturn('user-1', 'sale-1', {
        itemId: 'item-1',
        quantity: 1,
        refundAmount: 60,
        reason: 'OTHER',
        restockedToInventory: false,
      } as any)
    ).resolves.toEqual({ id: 'sale-1' });

    expect(salesRepository.addReturn).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        item: { connect: { id: 'item-1' } },
        quantity: 1,
        refundAmount: 60,
      })
    );
  });

  it('rejects an unknown product before writing the sale', async () => {
    (prisma.product.findUnique as jest.Mock).mockResolvedValue(null);
    await expect(
      salesService.create('user-1', { ...base, entityType: 'PRODUCT', entityId: 'missing' })
    ).rejects.toThrow(NotFoundError);
    expect(salesRepository.create).not.toHaveBeenCalled();
  });

  it('rejects a product owned by a different store access path', async () => {
    (prisma.product.findUnique as jest.Mock).mockResolvedValue({
      id: 'p1',
      storeId: 'store-1',
      status: 'ACTIVE',
      images: [],
      price: 10,
      wholesalePrice: null,
    });
    (requireStoreAccess as jest.Mock).mockRejectedValue(new Error('denied'));
    await expect(
      salesService.create('user-1', { ...base, entityType: 'PRODUCT', entityId: 'p1' })
    ).rejects.toThrow('denied');
    expect(salesRepository.create).not.toHaveBeenCalled();
  });
});

describe('salesService payment corrections', () => {
  const sale = {
    id: 'sale-1',
    sellerId: 'user-1',
    customerId: null,
    totalPrice: 100,
    refundedAmount: 0,
    paidAmount: 60,
    dueAmount: 40,
    dueDate: null,
    items: [],
  };
  const payment = {
    id: 'pay-1',
    saleId: 'sale-1',
    amount: 60,
    method: 'CASH',
    transferRef: null,
    note: null,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    (prisma.$transaction as jest.Mock).mockImplementation(async (fn: any) => fn(tx));
    (salesRepository.findById as jest.Mock).mockResolvedValue(sale);
    (salesRepository.findByIdTx as jest.Mock).mockResolvedValue({ id: 'sale-1' });
    (tx.$queryRaw as jest.Mock).mockResolvedValue([{ id: 'sale-1' }]);
    (tx.saleRecord.findUnique as jest.Mock).mockResolvedValue(sale);
    (tx.salePayment.findFirst as jest.Mock).mockResolvedValue(payment);
  });

  it('voids a payment, restores the debt and writes an audit entry with the reason', async () => {
    await salesService.voidPayment('user-1', 'sale-1', 'pay-1', { reason: 'entered by mistake' });

    expect(tx.salePayment.delete).toHaveBeenCalledWith({ where: { id: 'pay-1' } });
    expect(tx.saleRecord.update).toHaveBeenCalledWith({
      where: { id: 'sale-1' },
      data: { paidAmount: 0, dueAmount: 100, paymentStatus: 'UNPAID' },
    });
    expect(tx.salesAuditEntry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'PAYMENT_VOIDED',
        entityId: 'pay-1',
        saleId: 'sale-1',
        sellerId: 'user-1',
        reason: 'entered by mistake',
      }),
    });
  });

  it('edits a payment amount, recalculates the balance and audits before/after', async () => {
    (tx.salePayment.update as jest.Mock).mockResolvedValue({ ...payment, amount: 40 });

    await salesService.updatePayment('user-1', 'sale-1', 'pay-1', {
      amount: 40,
      reason: 'wrong amount typed',
    });

    expect(tx.saleRecord.update).toHaveBeenCalledWith({
      where: { id: 'sale-1' },
      data: { paidAmount: 40, dueAmount: 60, paymentStatus: 'PARTIAL' },
    });
    expect(tx.salesAuditEntry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'PAYMENT_UPDATED', reason: 'wrong amount typed' }),
    });
  });

  it('rejects a corrected payment that would exceed the sale total', async () => {
    await expect(
      salesService.updatePayment('user-1', 'sale-1', 'pay-1', {
        amount: 150,
        reason: 'wrong amount typed',
      })
    ).rejects.toMatchObject({ code: 'PAYMENT_EXCEEDS_SALE_TOTAL' });
    expect(tx.salePayment.update).not.toHaveBeenCalled();
    expect(tx.salesAuditEntry.create).not.toHaveBeenCalled();
  });

  it('refuses a payment that belongs to another sale', async () => {
    (tx.salePayment.findFirst as jest.Mock).mockResolvedValue(null);
    await expect(
      salesService.voidPayment('user-1', 'sale-1', 'pay-x', { reason: 'not mine' })
    ).rejects.toMatchObject({ code: 'PAYMENT_NOT_FOUND' });
  });

  it('moves the linked installment back when its payment is voided', async () => {
    const installmentPayment = { ...payment, amount: 30, note: 'INSTALLMENT:2' };
    (tx.salePayment.findFirst as jest.Mock).mockResolvedValue(installmentPayment);
    (tx.saleInstallment.findUnique as jest.Mock).mockResolvedValue({
      id: 'inst-2',
      amount: 30,
      paidAmount: 30,
      dueDate: new Date('2099-01-01'),
      paidAt: new Date(),
      status: 'PAID',
    });
    (tx.saleInstallment.findMany as jest.Mock).mockResolvedValue([]);

    await salesService.voidPayment('user-1', 'sale-1', 'pay-1', { reason: 'bounced transfer' });

    expect(tx.saleInstallment.update).toHaveBeenCalledWith({
      where: { id: 'inst-2' },
      data: { paidAmount: 0, status: 'PENDING', paidAt: null },
    });
  });
});

describe('salesService.report', () => {
  beforeEach(() => jest.clearAllMocks());

  it('counts the full export scope once using the seller and all requested filters', async () => {
    (prisma.saleRecord.count as jest.Mock).mockResolvedValue(1501);

    await expect(
      salesService.reportExportCount('seller-1', {
        page: 1,
        limit: 500,
        storeId: 'store-1',
        status: 'PAID',
      } as any)
    ).resolves.toBe(1501);

    expect(prisma.saleRecord.count).toHaveBeenCalledWith({
      where: { sellerId: 'seller-1', storeId: 'store-1', paymentStatus: 'PAID' },
    });
  });

  it('fetches export pages without rerunning the expensive full-report aggregates', async () => {
    (prisma.saleRecord.findMany as jest.Mock).mockResolvedValue([
      {
        id: 'sale-1',
        invoiceNumber: 'INV-1',
        soldAt: new Date('2026-10-05T10:00:00.000Z'),
        buyerName: 'Customer',
        buyerPhone: null,
        entityTitle: 'Item',
        totalPrice: 100,
        refundedAmount: 10,
        paidAmount: 90,
        dueAmount: 0,
        paymentStatus: 'PAID',
        currency: 'ILS',
        store: { name: 'Store' },
        items: [
          {
            title: 'Item',
            quantity: 2,
            returnedQuantity: 1,
            unitPrice: 50,
            lineTotal: 100,
            costPrice: 20,
          },
        ],
      },
    ]);

    const rows = await salesService.reportExportRows('seller-1', {
      page: 3,
      limit: 500,
      storeId: 'store-1',
      status: 'PAID',
    } as any);

    expect(prisma.saleRecord.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { sellerId: 'seller-1', storeId: 'store-1', paymentStatus: 'PAID' },
        skip: 1000,
        take: 500,
      })
    );
    expect(salesRepository.reportTotals).not.toHaveBeenCalled();
    expect(rows[0]).toMatchObject({ id: 'sale-1', quantity: 1, revenue: 90, cost: 20, profit: 70 });
  });

  it('returns the capped rows but takes totals from the full-set aggregate, not from the rows', async () => {
    (prisma.saleRecord.findMany as jest.Mock).mockResolvedValue([
      {
        id: 'sale-1',
        invoiceNumber: 'INV-1',
        soldAt: new Date('2026-10-05T10:00:00.000Z'),
        buyerName: 'Customer',
        buyerPhone: null,
        entityTitle: 'Item',
        totalPrice: 100,
        refundedAmount: 0,
        paidAmount: 100,
        dueAmount: 0,
        paymentStatus: 'PAID',
        currency: 'ILS',
        store: null,
        items: [
          {
            title: 'Item',
            quantity: 1,
            returnedQuantity: 0,
            unitPrice: 100,
            lineTotal: 100,
            costPrice: 60,
          },
        ],
      },
    ]);
    const fullSetTotals = {
      count: 1200,
      revenue: 120000,
      cost: 70000,
      profit: 50000,
      paid: 110000,
      due: 10000,
      refunded: 0,
    };
    (salesRepository.reportTotals as jest.Mock).mockResolvedValue(fullSetTotals);

    const result = await salesService.report('user-1', { page: 2, limit: 500 } as any);

    expect(prisma.saleRecord.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ skip: 500, take: 500 })
    );
    expect(prisma.saleRecord.count).not.toHaveBeenCalled();
    expect(salesRepository.reportTotals).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ limit: 500 })
    );
    expect(result.rows).toHaveLength(1);
    expect(result.count).toBe(1);
    expect(result.totalCount).toBe(1200);
    expect(result.page).toBe(2);
    expect(result.limit).toBe(500);
    expect(result.hasMore).toBe(true);
    // Not the sum of the one returned row (100 / 60 / 40).
    expect(result.totals).toEqual({
      revenue: 120000,
      cost: 70000,
      profit: 50000,
      paid: 110000,
      due: 10000,
      refunded: 0,
    });
  });
});

describe('salesService.debtOverview', () => {
  it('returns the debt list and summary together for the authenticated seller', async () => {
    const debtRows = {
      rows: [{ id: 'sale-debt-1' }],
      totalCount: 1,
      page: 1,
      limit: 20,
      totalPages: 1,
      hasNextPage: false,
      hasPrevPage: false,
    };
    const summary = { totalDue: 125, overdueDue: 25, dueToday: 10, debtorCount: 1 };
    const summarySpy = jest.spyOn(salesService, 'debtSummary').mockResolvedValue(summary);
    (salesRepository.debts as jest.Mock).mockResolvedValue(debtRows);

    await expect(salesService.debtOverview('seller-1', 1, 20)).resolves.toEqual({
      summary,
      debts: debtRows,
      failures: { summary: false, debts: false },
    });
    expect(summarySpy).toHaveBeenCalledWith('seller-1');
    expect(salesRepository.debts).toHaveBeenCalledWith('seller-1', 1, 20);
    summarySpy.mockRestore();
  });

  it('keeps the debt list available when summary calculation fails', async () => {
    const debtRows = {
      rows: [],
      totalCount: 0,
      page: 1,
      limit: 20,
      totalPages: 0,
      hasNextPage: false,
      hasPrevPage: false,
    };
    const summarySpy = jest
      .spyOn(salesService, 'debtSummary')
      .mockRejectedValue(new Error('summary unavailable'));
    (salesRepository.debts as jest.Mock).mockResolvedValue(debtRows);

    await expect(salesService.debtOverview('seller-1', 1, 20)).resolves.toEqual({
      summary: null,
      debts: debtRows,
      failures: { summary: true, debts: false },
    });
    summarySpy.mockRestore();
  });
});

describe('salesService edits, return cancellation and installment scheduling', () => {
  const item = {
    id: 'item-1',
    entityType: 'FREE',
    productId: null,
    quantity: 2,
    unitPrice: 50,
    lineTotal: 100,
    returnedQuantity: 0,
    returns: [],
  };
  const sale = {
    id: 'sale-1',
    sellerId: 'user-1',
    customerId: null,
    totalPrice: 100,
    refundedAmount: 0,
    paidAmount: 40,
    dueAmount: 60,
    dueDate: null,
    items: [item],
  };
  const lockedSale = (overrides: Record<string, unknown> = {}) => {
    const next = { ...sale, ...overrides };
    (salesRepository.findById as jest.Mock).mockResolvedValue(next);
    (tx.saleRecord.findUnique as jest.Mock).mockResolvedValue(next);
    return next;
  };

  beforeEach(() => {
    jest.clearAllMocks();
    (tx.$queryRaw as jest.Mock).mockReset();
    (tx.$queryRaw as jest.Mock).mockResolvedValue([{ id: 'sale-1' }]);
    (prisma.$transaction as jest.Mock).mockImplementation(async (fn: any) => fn(tx));
    (salesRepository.findByIdTx as jest.Mock).mockResolvedValue({ id: 'sale-1' });
    (tx.saleInstallment.findMany as jest.Mock).mockResolvedValue([]);
    lockedSale();
  });

  it('edits price and quantity, recomputes the balance and audits the stored values', async () => {
    (tx.saleRecord.update as jest.Mock).mockResolvedValue({
      id: 'sale-1',
      customerId: null,
      quantity: 2,
      unitPrice: 60,
      totalPrice: 120,
      dueAmount: 80,
      paymentStatus: 'PARTIAL',
    });

    await salesService.update('user-1', 'sale-1', {
      unitPrice: 60,
      quantity: 2,
      reason: 'price typo',
    });

    expect(tx.saleItem.update).toHaveBeenCalledWith({
      where: { id: 'item-1' },
      data: { quantity: 2, unitPrice: 60, lineTotal: 120 },
    });
    expect(tx.saleRecord.update).toHaveBeenCalledWith({
      where: { id: 'sale-1' },
      data: expect.objectContaining({ totalPrice: 120, dueAmount: 80, paymentStatus: 'PARTIAL' }),
    });
    expect(tx.salesAuditEntry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'SALE_UPDATED',
        reason: 'price typo',
        after: expect.objectContaining({ totalPrice: 120, unitPrice: 60 }),
      }),
    });
  });

  it('rejects price edits on multi-item sales, sales with returns and discounted sales', async () => {
    lockedSale({ items: [item, { ...item, id: 'item-2' }] });
    await expect(
      salesService.update('user-1', 'sale-1', { unitPrice: 10, reason: 'typo fix' })
    ).rejects.toMatchObject({ code: 'SALE_EDIT_MULTI_ITEM' });

    lockedSale({ refundedAmount: 10 });
    await expect(
      salesService.update('user-1', 'sale-1', { quantity: 3, reason: 'typo fix' })
    ).rejects.toMatchObject({ code: 'SALE_EDIT_HAS_RETURNS' });

    lockedSale({ items: [{ ...item, lineTotal: 90 }] });
    await expect(
      salesService.update('user-1', 'sale-1', { unitPrice: 10, reason: 'typo fix' })
    ).rejects.toMatchObject({ code: 'SALE_EDIT_HAS_DISCOUNT' });
    expect(tx.saleRecord.update).not.toHaveBeenCalled();
  });

  it('rejects a new total below what was already collected', async () => {
    await expect(
      salesService.update('user-1', 'sale-1', { unitPrice: 10, reason: 'typo fix' })
    ).rejects.toMatchObject({ code: 'SALE_TOTAL_BELOW_PAID' });
  });

  it('rejects a new balance smaller than the open installments', async () => {
    (tx.saleInstallment.findMany as jest.Mock).mockResolvedValue([{ amount: 50, paidAmount: 0 }]);
    await expect(
      salesService.update('user-1', 'sale-1', { unitPrice: 30, reason: 'typo fix' })
    ).rejects.toMatchObject({ code: 'SALE_TOTAL_BELOW_INSTALLMENTS' });
  });

  it('adjusts product stock when the quantity of a linked sale changes', async () => {
    const productItem = { ...item, entityType: 'PRODUCT', productId: 'p1' };
    lockedSale({ items: [productItem] });
    (tx.$queryRaw as jest.Mock)
      .mockResolvedValueOnce([{ id: 'sale-1' }])
      .mockResolvedValueOnce([{ id: 'p1', storeId: 's1', stockQuantity: 10, status: 'ACTIVE' }]);
    (tx.saleRecord.update as jest.Mock).mockResolvedValue({ id: 'sale-1', customerId: null });

    await salesService.update('user-1', 'sale-1', { quantity: 5, reason: 'bought more' });

    expect(tx.product.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: expect.objectContaining({ stockQuantity: 7 }),
    });
    expect(tx.stockMovement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ delta: -3, reason: 'SALE_EDIT:sale-1:item-1' }),
    });
  });

  it('refuses a quantity increase beyond available stock', async () => {
    lockedSale({ items: [{ ...item, entityType: 'PRODUCT', productId: 'p1' }] });
    (tx.$queryRaw as jest.Mock)
      .mockResolvedValueOnce([{ id: 'sale-1' }])
      .mockResolvedValueOnce([{ id: 'p1', storeId: 's1', stockQuantity: 2, status: 'ACTIVE' }]);
    await expect(
      salesService.update('user-1', 'sale-1', { quantity: 5, reason: 'bought more' })
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });
    expect(tx.saleRecord.update).not.toHaveBeenCalled();
  });

  it('re-links the sale to another customer and refreshes both customers', async () => {
    lockedSale({ customerId: 'old-c' });
    (tx.customer.findFirst as jest.Mock).mockResolvedValue({
      id: 'new-c',
      name: 'Sara',
      phone: '0599',
    });
    (tx.saleRecord.aggregate as jest.Mock).mockResolvedValue({
      _sum: { totalPrice: 0, refundedAmount: 0, dueAmount: 0 },
      _count: { _all: 0 },
      _min: {},
      _max: {},
    });
    (tx.customer.update as jest.Mock).mockResolvedValue({});
    (tx.saleRecord.update as jest.Mock).mockResolvedValue({ id: 'sale-1', customerId: 'new-c' });

    await salesService.update('user-1', 'sale-1', {
      customerId: 'new-c',
      reason: 'wrong customer',
    });

    expect(tx.saleRecord.update).toHaveBeenCalledWith({
      where: { id: 'sale-1' },
      data: expect.objectContaining({ customerId: 'new-c', buyerName: 'Sara', buyerPhone: '0599' }),
    });
    expect(tx.customer.update).toHaveBeenCalledTimes(2);
  });

  describe('removeReturn', () => {
    const ret = {
      id: 'ret-1',
      saleId: 'sale-1',
      itemId: 'item-1',
      quantity: 1,
      refundAmount: 30,
      restockedToInventory: true,
    };
    const productSale = () =>
      lockedSale({
        totalPrice: 100,
        refundedAmount: 30,
        paidAmount: 70,
        dueAmount: 0,
        items: [{ ...item, entityType: 'PRODUCT', productId: 'p1', returnedQuantity: 1 }],
      });

    it('cancels a return: reverses stock, restores the refund balance and audits', async () => {
      productSale();
      (tx.saleReturn.findFirst as jest.Mock).mockResolvedValue(ret);
      (tx.$queryRaw as jest.Mock)
        .mockResolvedValueOnce([{ id: 'sale-1' }])
        .mockResolvedValueOnce([{ id: 'p1', storeId: 's1', stockQuantity: 5, status: 'ACTIVE' }]);

      await salesService.removeReturn('user-1', 'sale-1', 'ret-1', {
        reason: 'entered by mistake',
      });

      expect(tx.product.update).toHaveBeenCalledWith({
        where: { id: 'p1' },
        data: expect.objectContaining({ stockQuantity: 4 }),
      });
      expect(tx.saleItem.update).toHaveBeenCalledWith({
        where: { id: 'item-1' },
        data: { returnedQuantity: { decrement: 1 } },
      });
      expect(tx.saleReturn.delete).toHaveBeenCalledWith({ where: { id: 'ret-1' } });
      expect(tx.saleRecord.update).toHaveBeenCalledWith({
        where: { id: 'sale-1' },
        data: { refundedAmount: 0, dueAmount: 30, paymentStatus: 'PARTIAL' },
      });
      expect(tx.salesAuditEntry.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          action: 'RETURN_VOIDED',
          entityId: 'ret-1',
          reason: 'entered by mistake',
        }),
      });
    });

    it('refuses when the returned units were already sold again', async () => {
      productSale();
      (tx.saleReturn.findFirst as jest.Mock).mockResolvedValue(ret);
      (tx.$queryRaw as jest.Mock)
        .mockResolvedValueOnce([{ id: 'sale-1' }])
        .mockResolvedValueOnce([{ id: 'p1', storeId: 's1', stockQuantity: 0, status: 'ACTIVE' }]);
      await expect(
        salesService.removeReturn('user-1', 'sale-1', 'ret-1', { reason: 'entered by mistake' })
      ).rejects.toMatchObject({ code: 'RETURN_STOCK_ALREADY_SOLD' });
      expect(tx.saleReturn.delete).not.toHaveBeenCalled();
    });

    it('refuses a return that belongs to another sale', async () => {
      (tx.saleReturn.findFirst as jest.Mock).mockResolvedValue(null);
      await expect(
        salesService.removeReturn('user-1', 'sale-1', 'ret-x', { reason: 'not mine' })
      ).rejects.toMatchObject({ code: 'RETURN_NOT_FOUND' });
    });
  });

  describe('scheduleInstallments', () => {
    const due = new Date('2099-01-01');

    it('numbers new installments after the existing ones and audits them', async () => {
      (tx.saleInstallment.findMany as jest.Mock).mockResolvedValue([
        { installmentNo: 1, amount: 20, paidAmount: 0 },
      ]);
      await salesService.scheduleInstallments('user-1', 'sale-1', {
        installments: [{ amount: 30, dueDate: due }],
      });
      expect(tx.saleInstallment.createMany).toHaveBeenCalledWith({
        data: [expect.objectContaining({ saleId: 'sale-1', installmentNo: 2, amount: 30 })],
      });
      expect(tx.salesAuditEntry.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ action: 'INSTALLMENTS_SCHEDULED', saleId: 'sale-1' }),
      });
    });

    it('rejects installments that exceed the amount due', async () => {
      (tx.saleInstallment.findMany as jest.Mock).mockResolvedValue([
        { installmentNo: 1, amount: 20, paidAmount: 0 },
      ]);
      await expect(
        salesService.scheduleInstallments('user-1', 'sale-1', {
          installments: [{ amount: 50, dueDate: due }],
        })
      ).rejects.toMatchObject({ code: 'INSTALLMENTS_EXCEED_DUE' });
      expect(tx.saleInstallment.createMany).not.toHaveBeenCalled();
    });

    it('rejects scheduling on a fully paid sale', async () => {
      lockedSale({ paidAmount: 100, dueAmount: 0 });
      await expect(
        salesService.scheduleInstallments('user-1', 'sale-1', {
          installments: [{ amount: 10, dueDate: due }],
        })
      ).rejects.toMatchObject({ code: 'SALE_NOTHING_DUE' });
    });
  });
});
