import { customersService } from '../../src/modules/commerce/customers/customers.service';
import { customersRepository } from '../../src/modules/commerce/customers/customers.repository';
import { ConflictError } from '../../src/shared/errors/ConflictError';
import { salesAuditService } from '../../src/modules/commerce/sales/sales-audit.service';

jest.mock('../../src/modules/commerce/customers/customers.repository');
jest.mock('../../src/modules/commerce/sales/sales-audit.service', () => ({
  salesAuditService: { record: jest.fn() },
}));
const mockTx = {
  $queryRaw: jest.fn(),
  customer: { findUnique: jest.fn(), update: jest.fn(), delete: jest.fn() },
};
jest.mock('../../src/config/prisma', () => ({
  prisma: { $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(mockTx)) },
}));

describe('customersService', () => {
  beforeEach(() => jest.clearAllMocks());

  it('builds the customer overview from summary and the first list page in parallel', async () => {
    const summary = { totalCustomers: 4, vipCustomers: 1, debtors: 2, inactiveCustomers: 0, totalSpent: 120, averageCustomerSpend: 30 };
    const customers = { items: [{ id: 'c1' }], meta: { total: 1, page: 1, limit: 50, totalPages: 1, hasNextPage: false, hasPrevPage: false } };
    (customersRepository.summary as jest.Mock).mockResolvedValue(summary);
    (customersRepository.list as jest.Mock).mockResolvedValue(customers);

    await expect(customersService.overview('seller-1', { page: 1, limit: 50 })).resolves.toEqual({ summary, customers, failures: { summary: false, customers: false } });
    expect(customersRepository.summary).toHaveBeenCalledWith('seller-1');
    expect(customersRepository.list).toHaveBeenCalledWith('seller-1', { page: 1, limit: 50 });
  });

  it('keeps customer list available when the summary query fails', async () => {
    const customers = { items: [{ id: 'c1' }], meta: { total: 1, page: 1, limit: 50, totalPages: 1, hasNextPage: false, hasPrevPage: false } };
    (customersRepository.summary as jest.Mock).mockRejectedValue(new Error('summary unavailable'));
    (customersRepository.list as jest.Mock).mockResolvedValue(customers);

    await expect(customersService.overview('seller-1', { page: 1, limit: 50 })).resolves.toEqual({
      summary: null,
      customers,
      failures: { summary: true, customers: false },
    });
  });

  it('normalizes Palestinian-style phone input before lookup/create', async () => {
    (customersRepository.findByPhone as jest.Mock).mockResolvedValue(null);
    (customersRepository.create as jest.Mock).mockResolvedValue({ id: 'c1' });
    await customersService.create('u1', { name: 'Ali', phone: '059 123-4567', tags: [] });
    expect(customersRepository.findByPhone).toHaveBeenCalledWith('u1', '0591234567');
    expect(customersRepository.create).toHaveBeenCalledWith(expect.objectContaining({ phone: '0591234567' }));
  });

  it('folds Arabic-Indic digits in phone input before lookup/create', async () => {
    (customersRepository.findByPhone as jest.Mock).mockResolvedValue(null);
    (customersRepository.create as jest.Mock).mockResolvedValue({ id: 'c1' });
    await customersService.create('u1', { name: 'Ali', phone: '٠٥٩ ١٢٣-٤٥٦٧', tags: [] });
    expect(customersRepository.findByPhone).toHaveBeenCalledWith('u1', '0591234567');
    expect(customersRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({ phone: '0591234567' })
    );
  });

  it('stores null instead of an empty string when the phone has no digits', async () => {
    (customersRepository.create as jest.Mock).mockResolvedValue({ id: 'c1' });
    await customersService.create('u1', { name: 'Ali', phone: 'لا يوجد', tags: [] });
    expect(customersRepository.findByPhone).not.toHaveBeenCalled();
    expect(customersRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({ phone: null })
    );
  });

  it('folds Arabic-Indic digits in customer search queries', async () => {
    (customersRepository.search as jest.Mock).mockResolvedValue([]);
    await customersService.search('u1', '٠٥٩٩');
    expect(customersRepository.search).toHaveBeenCalledWith('u1', '0599');
  });

  it('folds Arabic-Indic digits in the ledger list query', async () => {
    (customersRepository.list as jest.Mock).mockResolvedValue({ items: [], meta: {} });
    await customersService.list('u1', { q: '٠٥٩٩' });
    expect(customersRepository.list).toHaveBeenCalledWith('u1', { q: '0599' });
  });
  it('prevents duplicate phone numbers inside one seller ledger', async () => {
    (customersRepository.findByPhone as jest.Mock).mockResolvedValue({ id: 'existing' });
    await expect(customersService.create('u1', { name: 'Ali', phone: '0591234567', tags: [] })).rejects.toThrow(ConflictError);
  });

  it('locks the customer and audits the really stored before-state on update', async () => {
    mockTx.$queryRaw.mockResolvedValue([{ id: 'c1' }]);
    mockTx.customer.findUnique.mockResolvedValue({ id: 'c1', name: 'Old', note: null });
    mockTx.customer.update.mockResolvedValue({ id: 'c1', name: 'New', note: null });

    await customersService.update('u1', 'c1', { name: 'New' });

    expect(mockTx.$queryRaw).toHaveBeenCalled();
    expect(salesAuditService.record).toHaveBeenCalledWith(
      mockTx,
      expect.objectContaining({
        action: 'CUSTOMER_UPDATED',
        before: { name: 'Old' },
        after: { name: 'New' },
      })
    );
  });

  it('rejects an update when the customer is not found under the lock', async () => {
    mockTx.$queryRaw.mockResolvedValue([]);
    await expect(customersService.update('u1', 'missing', { name: 'New' })).rejects.toMatchObject({
      code: 'CUSTOMER_NOT_FOUND',
    });
    expect(mockTx.customer.update).not.toHaveBeenCalled();
  });

  it('deletes a customer without debt and records a snapshot in the audit log', async () => {
    (customersRepository.findBySellerAndId as jest.Mock).mockResolvedValue({ id: 'c1', name: 'Ali', sales: [{ id: 's1' }] });
    mockTx.$queryRaw.mockResolvedValue([{ id: 'c1', totalDue: 0 }]);

    await customersService.remove('u1', 'c1', 'duplicate entry');

    expect(salesAuditService.record).toHaveBeenCalledWith(mockTx, expect.objectContaining({
      action: 'CUSTOMER_DELETED', entityId: 'c1', sellerId: 'u1', reason: 'duplicate entry',
      before: expect.objectContaining({ name: 'Ali', linkedSalesCount: 1 }),
    }));
    expect(mockTx.customer.delete).toHaveBeenCalledWith({ where: { id: 'c1' } });
  });

  it('refuses to delete a customer who still owes money', async () => {
    (customersRepository.findBySellerAndId as jest.Mock).mockResolvedValue({ id: 'c1', name: 'Ali', sales: [] });
    mockTx.$queryRaw.mockResolvedValue([{ id: 'c1', totalDue: 25 }]);

    await expect(customersService.remove('u1', 'c1')).rejects.toMatchObject({ code: 'CUSTOMER_HAS_DUE' });
    expect(mockTx.customer.delete).not.toHaveBeenCalled();
  });
});
