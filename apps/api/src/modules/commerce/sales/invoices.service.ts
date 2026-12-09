import { Prisma } from '@prisma/client';

export const invoicesService = {
  /**
   * Reserves the next invoice number for ONE seller and year (INV-YYYY-NNNN).
   * Numbers are per seller, so one seller never sees gaps caused by others.
   * A transaction-scoped advisory lock keyed by seller+year serialises
   * concurrent sales of the same seller and also closes the first-row race.
   * If the counter row is missing, it starts after the highest number already
   * issued to that seller for the year, so an existing invoice is never reused.
   */
  nextInvoiceNumber: async (tx: Prisma.TransactionClient, sellerId: string): Promise<string> => {
    const year = new Date().getFullYear();
    await tx.$executeRaw(
      Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`invoice:${sellerId}:${year}`}, 0))`
    );
    const existing = await tx.sellerInvoiceCounter.findUnique({
      where: { sellerId_year: { sellerId, year } },
    });
    let issued: number;
    if (existing) {
      issued = existing.nextValue;
      await tx.sellerInvoiceCounter.update({
        where: { sellerId_year: { sellerId, year } },
        data: { nextValue: { increment: 1 } },
      });
    } else {
      const rows = await tx.$queryRaw<Array<{ maxSeq: number | bigint | null }>>(
        Prisma.sql`
          SELECT MAX(split_part("invoiceNumber", '-', 3)::int) AS "maxSeq"
          FROM "sale_records"
          WHERE "sellerId" = ${sellerId}
            AND "invoiceNumber" ~ ${`^INV-${year}-[0-9]+$`}
        `
      );
      issued = Number(rows[0]?.maxSeq ?? 0) + 1;
      await tx.sellerInvoiceCounter.create({
        data: { sellerId, year, nextValue: issued + 1 },
      });
    }
    return `INV-${year}-${String(issued).padStart(4, '0')}`;
  },
};
