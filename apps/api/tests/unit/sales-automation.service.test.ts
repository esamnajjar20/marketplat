/**
 * sales-automation.service unit coverage (coverage batch 4).
 */
import { salesAutomationService } from '../../src/modules/commerce/sales/sales-automation.service';
import { notificationsService } from '../../src/modules/engagement/notifications/notifications.service';
import { notificationDispatcher } from '../../src/shared/notifications/notificationDispatcher';
import { prisma } from '../../src/config/prisma';

jest.mock('../../src/config/prisma', () => ({
  prisma: {
    product: { findMany: jest.fn() },
    saleRecord: { findMany: jest.fn(), aggregate: jest.fn() },
    saleInstallment: { findMany: jest.fn() },
    customer: { findMany: jest.fn() },
    $transaction: jest.fn(),
  },
}));
jest.mock('../../src/modules/engagement/notifications/notifications.service', () => ({
  notificationsService: { userAllowsPreference: jest.fn() },
}));
jest.mock('../../src/shared/notifications/notificationDispatcher', () => ({
  notificationDispatcher: { publishDurable: jest.fn().mockResolvedValue(undefined) },
}));

const product = prisma.product as unknown as { findMany: jest.Mock };
const saleRecord = prisma.saleRecord as unknown as { findMany: jest.Mock; aggregate: jest.Mock };
const saleInstallment = prisma.saleInstallment as unknown as { findMany: jest.Mock };
const customer = prisma.customer as unknown as { findMany: jest.Mock };
const $transaction = prisma.$transaction as jest.Mock;
const allowsPref = notificationsService.userAllowsPreference as jest.Mock;
const publish = notificationDispatcher.publishDurable as jest.Mock;

/** tx stub: claimed=true means the alert was newly claimable (cooldown passed). */
const txFor = (claimed: boolean) => ({
  $queryRaw: jest.fn().mockResolvedValue(claimed ? [{ id: 'evt1' }] : []),
  notification: { create: jest.fn().mockResolvedValue({ id: 'n1' }) },
  notificationPushDispatch: { create: jest.fn().mockResolvedValue({}) },
});

describe('salesAutomationService.run', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    allowsPref.mockResolvedValue(true);
    product.findMany.mockResolvedValue([]);
    saleRecord.findMany.mockResolvedValue([]);
    saleInstallment.findMany.mockResolvedValue([]);
    customer.findMany.mockResolvedValue([]);
    saleRecord.aggregate.mockResolvedValue({
      _sum: { totalPrice: 1000, refundedAmount: 100 },
      _count: { id: 4 },
    });
    $transaction.mockImplementation(async (cb: (tx: unknown) => unknown) => cb(txFor(true)));
  });

  it('returns scan counts and sends the daily summary even with quiet lists', async () => {
    const result = await salesAutomationService.run('u1');
    expect(result.scanned).toEqual({
      lowStock: 0,
      overdueDebts: 0,
      upcomingInstallments: 0,
      inactiveCustomers: 0,
    });
    expect(result.notificationsSent).toBe(1); // daily summary only
    expect(publish).toHaveBeenCalledWith(prisma, ['n1'], 'sales-automation');
  });

  it('skips low-stock scanning entirely when the preference is off', async () => {
    allowsPref.mockResolvedValue(false);
    await salesAutomationService.run('u1');
    expect(product.findMany).not.toHaveBeenCalled();
  });

  it('notifies for each low-stock product, overdue sale, installment and inactive customer', async () => {
    product.findMany.mockResolvedValue([{ id: 'p1', name: 'منتج', stockQuantity: 2 }]);
    saleRecord.findMany.mockResolvedValue([
      { id: 's1', invoiceNumber: 'INV-1', buyerName: 'أحمد', dueAmount: 50.555, dueDate: new Date() },
    ]);
    saleInstallment.findMany.mockResolvedValue([
      {
        id: 'i1',
        amount: 100,
        dueDate: new Date(),
        installmentNo: 3,
        sale: { invoiceNumber: 'INV-1', buyerName: 'أحمد' },
      },
    ]);
    customer.findMany.mockResolvedValue([
      { id: 'c1', name: 'عميل', lastPurchaseAt: null, totalSpent: 0 },
    ]);
    const result = await salesAutomationService.run('u1');
    expect(result.notificationsSent).toBe(5); // 4 alerts + daily summary
    expect($transaction).toHaveBeenCalledTimes(5);
  });

  it('creates a push dispatch row only for LOW_STOCK alerts', async () => {
    product.findMany.mockResolvedValue([{ id: 'p1', name: 'منتج', stockQuantity: 0 }]);
    const txs: ReturnType<typeof txFor>[] = [];
    $transaction.mockImplementation(async (cb: (tx: unknown) => unknown) => {
      const tx = txFor(true);
      txs.push(tx);
      return cb(tx);
    });
    await salesAutomationService.run('u1');
    // first alert is LOW_STOCK → push dispatch; the daily summary is the other tx
    expect(txs).toHaveLength(2);
    expect(txs[0].notificationPushDispatch.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ idempotencyKey: 'push:n1' }) })
    );
    expect(txs[1].notificationPushDispatch.create).not.toHaveBeenCalled();
  });

  it('does not create notifications when the cooldown claim fails', async () => {
    product.findMany.mockResolvedValue([{ id: 'p1', name: 'منتج', stockQuantity: 1 }]);
    $transaction.mockImplementation(async (cb: (tx: unknown) => unknown) => cb(txFor(false)));
    const result = await salesAutomationService.run('u1');
    expect(result.notificationsSent).toBe(0);
    expect(publish).not.toHaveBeenCalled();
  });
});
