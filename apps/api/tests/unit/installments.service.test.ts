import { installmentsService } from '../../src/modules/commerce/sales/installments.service';
import { prisma } from '../../src/config/prisma';
import { BadRequestError } from '../../src/shared/errors/BadRequestError';

jest.mock('../../src/config/prisma', () => ({
  prisma: {
    saleInstallment: { findUnique: jest.fn(), findMany: jest.fn() },
    $transaction: jest.fn(),
  },
}));

const tx = {
  $queryRaw: jest.fn(),
  saleRecord: { findUnique: jest.fn(), update: jest.fn(), aggregate: jest.fn() },
  saleInstallment: {
    findUnique: jest.fn(),
    findMany: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn(),
    delete: jest.fn(),
  },
  salesAuditEntry: { create: jest.fn() },
  salePayment: { create: jest.fn(), findUnique: jest.fn() },
  customer: { update: jest.fn() },
};

const sale = {
  id: 'sale-1',
  sellerId: 'seller-1',
  totalPrice: 100,
  refundedAmount: 20,
  paidAmount: 30,
  dueAmount: 50,
  dueDate: null,
  customerId: null,
};
const installment = {
  id: 'installment-1',
  saleId: 'sale-1',
  installmentNo: 1,
  amount: 50,
  paidAmount: 10,
  status: 'PARTIAL',
};

describe('installmentsService.overview', () => {
  afterEach(() => jest.restoreAllMocks());

  it('combines upcoming and overdue lists while preserving each service result', async () => {
    const upcoming = [{ id: 'upcoming-1' }];
    const overdue = [{ id: 'overdue-1' }];
    const upcomingSpy = jest
      .spyOn(installmentsService, 'upcoming')
      .mockResolvedValue(upcoming as never);
    const overdueSpy = jest
      .spyOn(installmentsService, 'overdue')
      .mockResolvedValue(overdue as never);

    await expect(installmentsService.overview('seller-1')).resolves.toEqual({ upcoming, overdue });
    expect(upcomingSpy).toHaveBeenCalledWith('seller-1');
    expect(overdueSpy).toHaveBeenCalledWith('seller-1');
  });
});

describe('installmentsService.pay', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (prisma.$transaction as jest.Mock).mockImplementation(
      async (callback: (transactionClient: any) => unknown) => callback(tx)
    );
    (prisma.saleInstallment.findUnique as jest.Mock).mockResolvedValue({
      id: installment.id,
      saleId: sale.id,
    });
    tx.$queryRaw.mockResolvedValue([{ id: sale.id }]);
    tx.saleRecord.findUnique.mockResolvedValue(sale);
    tx.saleInstallment.findUnique.mockResolvedValue(installment);
    tx.saleInstallment.update.mockImplementation(async ({ data }) => ({ ...installment, ...data }));
    tx.saleRecord.update.mockResolvedValue({
      ...sale,
      paidAmount: 50,
      dueAmount: 30,
      paymentStatus: 'PARTIAL',
    });
    tx.salePayment.create.mockResolvedValue({ id: 'payment-1' });
    tx.salePayment.findUnique.mockResolvedValue(null);
  });

  it('locks the sale and computes the remaining balance after refunds', async () => {
    await installmentsService.pay('seller-1', 'installment-1', 20);

    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.saleInstallment.update).toHaveBeenCalledWith({
      where: { id: 'installment-1' },
      data: { paidAmount: 30, paidAt: undefined, status: 'PARTIAL' },
    });
    expect(tx.saleRecord.update).toHaveBeenCalledWith({
      where: { id: 'sale-1' },
      data: { paidAmount: 50, dueAmount: 30, paymentStatus: 'PARTIAL' },
    });
    expect(tx.salePayment.create).toHaveBeenCalledWith({
      data: {
        saleId: 'sale-1',
        amount: 20,
        method: 'OTHER',
        transferRef: null,
        note: 'INSTALLMENT:1',
      },
    });
  });

  it('persists an offline operation ID for an installment payment', async () => {
    await installmentsService.pay('seller-1', 'installment-1', 20, 'installment-op-123');
    expect(tx.salePayment.create).toHaveBeenCalledWith({
      data: {
        offlineOperationId: 'installment-op-123',
        saleId: 'sale-1',
        amount: 20,
        method: 'OTHER',
        transferRef: null,
        note: 'INSTALLMENT:1',
      },
    });
  });

  it('returns the current installment without side effects when the same operation is retried', async () => {
    tx.salePayment.findUnique.mockResolvedValue({
      id: 'payment-existing',
      offlineOperationId: 'installment-op-123',
      saleId: 'sale-1',
      amount: 20,
      method: 'OTHER',
      note: 'INSTALLMENT:1',
    });
    const result = await installmentsService.pay(
      'seller-1',
      'installment-1',
      20,
      'installment-op-123'
    );
    expect(result).toEqual(installment);
    expect(tx.salePayment.create).not.toHaveBeenCalled();
    expect(tx.saleInstallment.update).not.toHaveBeenCalled();
    expect(tx.saleRecord.update).not.toHaveBeenCalled();
  });

  it('rejects reusing an installment operation ID with a different amount', async () => {
    tx.salePayment.findUnique.mockResolvedValue({
      id: 'payment-existing',
      offlineOperationId: 'installment-op-123',
      saleId: 'sale-1',
      amount: 15,
      method: 'OTHER',
      note: 'INSTALLMENT:1',
    });
    await expect(
      installmentsService.pay('seller-1', 'installment-1', 20, 'installment-op-123')
    ).rejects.toMatchObject({ code: 'PAYMENT_OPERATION_CONFLICT' });
    expect(tx.salePayment.create).not.toHaveBeenCalled();
    expect(tx.saleInstallment.update).not.toHaveBeenCalled();
  });

  it('stores the selected installment payment method and normalized transfer reference', async () => {
    await installmentsService.pay(
      'seller-1',
      'installment-1',
      20,
      'installment-op-palpay',
      'PALPAY',
      '  PP-REF-7788  '
    );

    expect(tx.salePayment.create).toHaveBeenCalledWith({
      data: {
        offlineOperationId: 'installment-op-palpay',
        saleId: 'sale-1',
        amount: 20,
        method: 'PALPAY',
        transferRef: 'PP-REF-7788',
        note: 'INSTALLMENT:1',
      },
    });
  });

  it('treats whitespace-only transfer references as null on idempotent installment retries', async () => {
    tx.salePayment.findUnique.mockResolvedValue({
      id: 'payment-existing',
      offlineOperationId: 'installment-op-no-ref',
      saleId: 'sale-1',
      amount: 20,
      method: 'PALPAY',
      transferRef: null,
      note: 'INSTALLMENT:1',
    });

    await expect(
      installmentsService.pay(
        'seller-1',
        'installment-1',
        20,
        'installment-op-no-ref',
        'PALPAY',
        '   '
      )
    ).resolves.toEqual(installment);
    expect(tx.salePayment.create).not.toHaveBeenCalled();
  });

  it('closes remaining installments once the net sale balance is fully paid', async () => {
    tx.saleRecord.findUnique.mockResolvedValue({
      ...sale,
      totalPrice: 100,
      refundedAmount: 20,
      paidAmount: 60,
    });
    tx.saleInstallment.findUnique.mockResolvedValue({ ...installment, amount: 50, paidAmount: 30 });

    const result = await installmentsService.pay('seller-1', 'installment-1', 20);

    expect(tx.saleInstallment.updateMany).toHaveBeenCalledWith({
      where: { saleId: 'sale-1', status: { not: 'PAID' } },
      data: { status: 'PAID', paidAt: expect.any(Date) },
    });
    expect(result.status).toBe('PAID');
  });

  it('does not close other installments while a balance remains', async () => {
    await installmentsService.pay('seller-1', 'installment-1', 20);
    expect(tx.saleInstallment.updateMany).not.toHaveBeenCalled();
  });

  it('rejects payment that fits the installment but exceeds the net sale balance', async () => {
    tx.saleRecord.findUnique.mockResolvedValue({
      ...sale,
      totalPrice: 100,
      refundedAmount: 50,
      paidAmount: 40,
    });
    tx.saleInstallment.findUnique.mockResolvedValue({ ...installment, amount: 40, paidAmount: 0 });

    await expect(installmentsService.pay('seller-1', 'installment-1', 20)).rejects.toBeInstanceOf(
      BadRequestError
    );
    expect(tx.saleInstallment.update).not.toHaveBeenCalled();
    expect(tx.salePayment.create).not.toHaveBeenCalled();
  });

  it('locks the customer before recomputing aggregates after an installment payment', async () => {
    const soldAt = new Date('2026-02-01T00:00:00.000Z');
    tx.saleRecord.findUnique.mockResolvedValue({ ...sale, customerId: 'customer-1' });
    tx.saleRecord.aggregate.mockResolvedValue({
      _sum: { totalPrice: 100, refundedAmount: 20, dueAmount: 30 },
      _count: { _all: 1 },
      _min: { soldAt },
      _max: { soldAt },
    });

    await installmentsService.pay('seller-1', 'installment-1', 20);

    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    expect(tx.saleRecord.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { sellerId: 'seller-1', customerId: 'customer-1' },
      })
    );
    expect(tx.customer.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'customer-1' },
        data: expect.objectContaining({ totalSpent: 80, totalDue: 30, lastPurchaseAt: soldAt }),
      })
    );
  });

  it('re-reads the installment after acquiring the sale lock', async () => {
    // The service reads the lightweight reference before the transaction
    // via prisma.saleInstallment.findUnique, then performs one fresh read
    // after acquiring the sale lock via tx.saleInstallment.findUnique.
    tx.saleInstallment.findUnique.mockResolvedValueOnce({ ...installment, paidAmount: 50 });

    await expect(installmentsService.pay('seller-1', 'installment-1', 1)).rejects.toBeInstanceOf(
      BadRequestError
    );
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.saleInstallment.update).not.toHaveBeenCalled();
  });
});

describe('installmentsService.update / remove', () => {
  const dueSale = { ...sale, dueAmount: 80 };
  const open = {
    id: 'installment-1',
    saleId: 'sale-1',
    installmentNo: 1,
    amount: 40,
    paidAmount: 0,
    status: 'PENDING',
    dueDate: new Date('2099-01-01'),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    (prisma.$transaction as jest.Mock).mockImplementation(
      async (callback: (transactionClient: any) => unknown) => callback(tx)
    );
    (prisma.saleInstallment.findUnique as jest.Mock).mockResolvedValue({
      id: open.id,
      saleId: 'sale-1',
    });
    tx.$queryRaw.mockResolvedValue([{ id: 'sale-1' }]);
    tx.saleRecord.findUnique.mockResolvedValue(dueSale);
    tx.saleInstallment.findUnique.mockResolvedValue(open);
    tx.saleInstallment.findMany.mockResolvedValue([
      { id: 'installment-2', amount: 30, paidAmount: 0, status: 'PENDING' },
    ]);
  });

  it('reschedules an installment and records before/after with the reason', async () => {
    tx.saleInstallment.update.mockResolvedValue({ ...open, amount: 50 });
    await installmentsService.update('seller-1', open.id, {
      amount: 50,
      reason: 'customer asked for a bigger instalment',
    });
    expect(tx.saleInstallment.update).toHaveBeenCalledWith({
      where: { id: open.id },
      data: expect.objectContaining({ amount: 50, status: 'PENDING' }),
    });
    expect(tx.salesAuditEntry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'INSTALLMENT_UPDATED',
        reason: 'customer asked for a bigger instalment',
      }),
    });
  });

  it('rejects a schedule that exceeds the remaining sale balance', async () => {
    await expect(
      installmentsService.update('seller-1', open.id, { amount: 70, reason: 'too much' })
    ).rejects.toMatchObject({ code: 'INSTALLMENTS_EXCEED_DUE' });
    expect(tx.salesAuditEntry.create).not.toHaveBeenCalled();
  });

  it('rejects lowering an installment below what was already collected', async () => {
    tx.saleInstallment.findUnique.mockResolvedValue({ ...open, paidAmount: 25, status: 'PARTIAL' });
    await expect(
      installmentsService.update('seller-1', open.id, { amount: 20, reason: 'lowering' })
    ).rejects.toMatchObject({ code: 'INSTALLMENT_AMOUNT_BELOW_PAID' });
  });

  it('refuses to delete an installment that has collected payments', async () => {
    tx.saleInstallment.findUnique.mockResolvedValue({ ...open, paidAmount: 10, status: 'PARTIAL' });
    await expect(
      installmentsService.remove('seller-1', open.id, 'cancelled plan')
    ).rejects.toMatchObject({ code: 'INSTALLMENT_HAS_PAYMENTS' });
    expect(tx.saleInstallment.delete).not.toHaveBeenCalled();
  });

  it('deletes an unpaid installment after writing its snapshot to the audit log', async () => {
    await installmentsService.remove('seller-1', open.id, 'cancelled plan');
    expect(tx.salesAuditEntry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'INSTALLMENT_DELETED',
        entityId: open.id,
        reason: 'cancelled plan',
      }),
    });
    expect(tx.saleInstallment.delete).toHaveBeenCalledWith({ where: { id: open.id } });
  });
});
