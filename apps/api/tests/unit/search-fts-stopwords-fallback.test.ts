import { storesRepository } from '../../src/modules/commerce/stores/stores.repository';
import { productsRepository } from '../../src/modules/commerce/products/products.repository';
import { serviceListingsRepository } from '../../src/modules/services/service-listings/service-listings.repository';
import { analyzeSearchQuery } from '../../src/shared/search/searchQueryIntelligence';
import { prisma } from '../../src/config/prisma';

jest.mock('../../src/config/prisma', () => ({
  prisma: {
    storeDetails: { findMany: jest.fn(), count: jest.fn() },
    product: { findMany: jest.fn(), count: jest.fn() },
    serviceListing: { findMany: jest.fn(), count: jest.fn() },
    $queryRaw: jest.fn(),
  },
}));

// A query made entirely of stop words (both "بدي" and "جديد" are in
// STOP_WORDS in searchQueryIntelligence.ts). analyzeSearchQuery returns
// tsQueryString: null for it — the documented contract there ("when every
// token was a stop word ... the repository treats it as no full-text filter
// at all") and search.repository.ts's `if (!tsQueryString) return null`
// both say: no FTS filter, plain browse. Raw input is NOT a valid
// to_tsquery operand: a space or any tsquery metacharacter in it is a
// Postgres syntax error → 500 on the public listing endpoints.
const STOP_WORDS_ONLY_QUERY = 'بدي جديد';

describe('findMany FTS: stop-words-only search must not feed raw input to to_tsquery', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (prisma.storeDetails.findMany as jest.Mock).mockResolvedValue([]);
    (prisma.storeDetails.count as jest.Mock).mockResolvedValue(0);
    (prisma.product.findMany as jest.Mock).mockResolvedValue([]);
    (prisma.product.count as jest.Mock).mockResolvedValue(0);
    (prisma.serviceListing.findMany as jest.Mock).mockResolvedValue([]);
    (prisma.serviceListing.count as jest.Mock).mockResolvedValue(0);
    (prisma.$queryRaw as jest.Mock).mockResolvedValue([]);
  });

  it('analyzeSearchQuery really returns no tsQueryString for the fixture', () => {
    expect(analyzeSearchQuery(STOP_WORDS_ONLY_QUERY).tsQueryString).toBeNull();
  });

  it('storesRepository.findMany issues no raw FTS query and returns a plain browse', async () => {
    const result = await storesRepository.findMany({ search: STOP_WORDS_ONLY_QUERY });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(prisma.storeDetails.findMany).toHaveBeenCalledTimes(1);
    const where = (prisma.storeDetails.findMany as jest.Mock).mock.calls[0][0].where;
    expect(where.id).toBeUndefined();
    expect(result).toEqual({ stores: [], total: 0 });
  });

  it('productsRepository.findMany issues no raw FTS query and returns a plain browse', async () => {
    const result = await productsRepository.findMany({ search: STOP_WORDS_ONLY_QUERY });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(prisma.product.findMany).toHaveBeenCalledTimes(1);
    const where = (prisma.product.findMany as jest.Mock).mock.calls[0][0].where;
    expect(where.id).toBeUndefined();
    expect(result).toEqual({ products: [], total: 0 });
  });

  it('serviceListingsRepository.findMany issues no raw FTS query and returns a plain browse', async () => {
    const result = await serviceListingsRepository.findMany({ search: STOP_WORDS_ONLY_QUERY });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(prisma.serviceListing.findMany).toHaveBeenCalledTimes(1);
    const where = (prisma.serviceListing.findMany as jest.Mock).mock.calls[0][0].where;
    expect(where.id).toBeUndefined();
    expect(result).toEqual({ listings: [], total: 0 });
  });
});

describe('findMany FTS: a real search still uses the analyzed tsQueryString, never raw input', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (prisma.storeDetails.findMany as jest.Mock).mockResolvedValue([]);
    (prisma.storeDetails.count as jest.Mock).mockResolvedValue(0);
    (prisma.product.findMany as jest.Mock).mockResolvedValue([]);
    (prisma.product.count as jest.Mock).mockResolvedValue(0);
    (prisma.serviceListing.findMany as jest.Mock).mockResolvedValue([]);
    (prisma.serviceListing.count as jest.Mock).mockResolvedValue(0);
    (prisma.$queryRaw as jest.Mock).mockResolvedValue([]);
  });

  const REAL_QUERY = 'أحذية رياضية';

  it.each([
    ['stores', () => storesRepository.findMany({ search: REAL_QUERY })],
    ['products', () => productsRepository.findMany({ search: REAL_QUERY })],
    ['service-listings', () => serviceListingsRepository.findMany({ search: REAL_QUERY })],
  ])('%s repository passes the analyzed tsQueryString to to_tsquery', async (_name, run) => {
    const { tsQueryString } = analyzeSearchQuery(REAL_QUERY);
    expect(tsQueryString).not.toBeNull();
    await run();
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    // tagged-template call: first arg is the strings array, second is the
    // single interpolated value (effectiveTs).
    const interpolatedValue = (prisma.$queryRaw as jest.Mock).mock.calls[0][1];
    expect(interpolatedValue).toBe(tsQueryString);
    expect(interpolatedValue).not.toBe(REAL_QUERY);
  });
});
