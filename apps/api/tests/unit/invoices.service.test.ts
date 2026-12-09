import { invoicesService } from '../../src/modules/commerce/sales/invoices.service';

function makeTx(opts: { counter?: { nextValue: number } | null; maxSeq?: number | null }) {
  return {
    $executeRaw: jest.fn().mockResolvedValue(1),
    $queryRaw: jest.fn().mockResolvedValue([{ maxSeq: opts.maxSeq ?? null }]),
    sellerInvoiceCounter: {
      findUnique: jest.fn().mockResolvedValue(opts.counter ?? null),
      update: jest.fn().mockResolvedValue({}),
      create: jest.fn().mockResolvedValue({}),
    },
  };
}

describe('invoicesService.nextInvoiceNumber (per seller)', () => {
  const year = new Date().getFullYear();

  it('starts at 0001 for a seller with no counter and no invoices', async () => {
    const tx = makeTx({});
    const n = await invoicesService.nextInvoiceNumber(tx as never, 'seller-a');
    expect(n).toBe(`INV-${year}-0001`);
    expect(tx.sellerInvoiceCounter.create).toHaveBeenCalledWith({
      data: { sellerId: 'seller-a', year, nextValue: 2 },
    });
  });

  it('continues after the highest existing invoice when the counter row is missing', async () => {
    const tx = makeTx({ maxSeq: 27 });
    expect(await invoicesService.nextInvoiceNumber(tx as never, 'seller-a')).toBe(`INV-${year}-0028`);
    expect(tx.sellerInvoiceCounter.create).toHaveBeenCalledWith({
      data: { sellerId: 'seller-a', year, nextValue: 29 },
    });
  });

  it('uses and increments the seller counter when it exists', async () => {
    const tx = makeTx({ counter: { nextValue: 5 } });
    expect(await invoicesService.nextInvoiceNumber(tx as never, 'seller-a')).toBe(`INV-${year}-0005`);
    expect(tx.sellerInvoiceCounter.update).toHaveBeenCalledWith({
      where: { sellerId_year: { sellerId: 'seller-a', year } },
      data: { nextValue: { increment: 1 } },
    });
    expect(tx.sellerInvoiceCounter.create).not.toHaveBeenCalled();
  });

  it('keys the counter and the advisory lock by seller', async () => {
    const a = makeTx({ counter: { nextValue: 1 } });
    const b = makeTx({ counter: { nextValue: 1 } });
    await invoicesService.nextInvoiceNumber(a as never, 'seller-a');
    await invoicesService.nextInvoiceNumber(b as never, 'seller-b');
    expect(a.sellerInvoiceCounter.findUnique).toHaveBeenCalledWith({ where: { sellerId_year: { sellerId: 'seller-a', year } } });
    expect(b.sellerInvoiceCounter.findUnique).toHaveBeenCalledWith({ where: { sellerId_year: { sellerId: 'seller-b', year } } });
    expect(JSON.stringify(a.$executeRaw.mock.calls[0])).toContain('seller-a');
    expect(JSON.stringify(b.$executeRaw.mock.calls[0])).toContain('seller-b');
  });
});
