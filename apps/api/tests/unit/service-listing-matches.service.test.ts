/**
 * service-listing-matches.service unit coverage (coverage batch 4).
 */
import { serviceListingMatchesService } from '../../src/modules/services/service-listings/service-listing-matches.service';
import { serviceListingsRepository } from '../../src/modules/services/service-listings/service-listings.repository';

jest.mock('../../src/modules/services/service-listings/service-listings.repository', () => ({
  serviceListingsRepository: {
    findPublicById: jest.fn(),
    findMany: jest.fn(),
  },
}));

const repo = serviceListingsRepository as unknown as {
  findPublicById: jest.Mock;
  findMany: jest.Mock;
};

const provider = (over: Record<string, unknown> = {}) => ({
  id: 'prov2',
  serviceAreaCities: ['غزة'],
  sellerProfile: { suspended: false, verified: false, averageRating: null },
  ...over,
});

const listing = (over: Record<string, unknown> = {}) => ({
  id: 'l2',
  providerId: 'prov2',
  serviceTypeId: 'st1',
  categoryId: 'cat1',
  status: 'ACTIVE',
  createdAt: new Date('2026-01-02'),
  provider: provider(),
  ...over,
});

const source = (over: Record<string, unknown> = {}) => ({
  id: 'l1',
  providerId: 'prov1',
  serviceTypeId: 'st1',
  categoryId: 'cat9',
  status: 'ACTIVE',
  createdAt: new Date('2026-01-01'),
  provider: provider({ id: 'prov1' }),
  ...over,
});

describe('serviceListingMatchesService.getMatches', () => {
  beforeEach(() => jest.clearAllMocks());

  it('404s on missing, deleted or suspended-provider listings', async () => {
    repo.findPublicById.mockResolvedValue(null);
    await expect(serviceListingMatchesService.getMatches('l1')).rejects.toMatchObject({
      code: 'SERVICE_LISTING_NOT_FOUND',
    });

    repo.findPublicById.mockResolvedValue(source({ status: 'DELETED' }));
    await expect(serviceListingMatchesService.getMatches('l1')).rejects.toMatchObject({
      code: 'SERVICE_LISTING_NOT_FOUND',
    });

    repo.findPublicById.mockResolvedValue(
      source({ provider: provider({ id: 'prov1', sellerProfile: { suspended: true } }) })
    );
    await expect(serviceListingMatchesService.getMatches('l1')).rejects.toMatchObject({
      code: 'SERVICE_LISTING_NOT_FOUND',
    });
  });

  it('excludes the source and its own provider, then scores deterministically', async () => {
    repo.findPublicById.mockResolvedValue(source());
    repo.findMany.mockResolvedValue({
      listings: [
        listing({ id: 'l1', providerId: 'prov1' }), // the source itself
        listing({ id: 'l-own', providerId: 'prov1' }), // same provider
        listing({ id: 'l-full', categoryId: 'cat9', provider: provider({ sellerProfile: { suspended: false, verified: true, averageRating: 4.8 } }) }),
        listing({ id: 'l-base', categoryId: 'other', provider: provider({ serviceAreaCities: ['رفح'] }) }),
      ],
    });

    const matches = await serviceListingMatchesService.getMatches('l1', 8);
    expect(matches.map(m => m.id)).toEqual(['l-full', 'l-base']);

    const full = matches[0];
    expect(full.matchScore).toBe(50 + 30 + 10 + 5 + 5); // base + category + city + verified + rating
    expect(full.matchReasons[0]).toBe('نفس التخصص');

    const base = matches[1];
    expect(base.matchScore).toBe(50); // same service type only, different city
    expect(base.matchReasons).toEqual(['نفس مجال الخدمة']);
  });

  it('queries candidates by service type and the source city with a bounded limit', async () => {
    repo.findPublicById.mockResolvedValue(source());
    repo.findMany.mockResolvedValue({ listings: [] });
    await serviceListingMatchesService.getMatches('l1', 8);
    expect(repo.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        serviceTypeId: 'st1',
        city: 'غزة',
        limit: 24, // limit * 3, clamped to [12, 40]
        sortBy: 'createdAt',
      })
    );
  });

  it('breaks score ties by newest first and respects the limit', async () => {
    repo.findPublicById.mockResolvedValue(source());
    repo.findMany.mockResolvedValue({
      listings: [
        listing({ id: 'l-old', createdAt: new Date('2026-01-01') }),
        listing({ id: 'l-new', createdAt: new Date('2026-01-03') }),
      ],
    });
    const matches = await serviceListingMatchesService.getMatches('l1', 1);
    expect(matches).toHaveLength(1);
    expect(matches[0].id).toBe('l-new');
  });
});
