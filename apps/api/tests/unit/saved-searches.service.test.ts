import {
  savedSearchesService,
  savedSearchEvents,
  __testables__,
} from '../../src/modules/engagement/saved-searches/saved-searches.service';
import { savedSearchesRepository } from '../../src/modules/engagement/saved-searches/saved-searches.repository';
import { notificationEvents } from '../../src/modules/engagement/notifications';
import { BadRequestError } from '../../src/shared/errors/BadRequestError';
import { NotFoundError } from '../../src/shared/errors/NotFoundError';
import type { AdWithAuthor } from '../../src/modules/classifieds/ads/ads.repository';
import type { Product, ServiceListing } from '@prisma/client';

jest.mock('../../src/modules/engagement/saved-searches/saved-searches.repository');
jest.mock('../../src/modules/engagement/notifications');

function mockMatchingBatches(...batches: any[][]) {
  (savedSearchesRepository.iterateAllForMatching as jest.Mock).mockReturnValue(
    (async function* () {
      for (const batch of batches) if (batch.length > 0) yield batch;
    })()
  );
}

function mockMatchingSearches(rows: any[] = []) {
  mockMatchingBatches(rows);
}

const { matchesAdFilters, matchesProductFilters, matchesServiceFilters } = __testables__;
// Back-compat alias so the existing ad-matching test block below (all
// written against the old shared-name `matchesFilters`) didn't need
// every call site individually renamed.
const matchesFilters = matchesAdFilters;

const baseAd = {
  id: 'ad-1',
  userId: 'seller-1',
  title: 'iPhone 13 for sale',
  description: 'Excellent condition, barely used, comes with original box',
  city: 'Gaza',
  categoryId: 'cat-1',
  condition: 'USED',
  price: 500,
} as unknown as AdWithAuthor;

describe('savedSearchesService', () => {
  beforeEach(() => jest.clearAllMocks());

  describe('getMySavedSearches', () => {
    it('delegates to the repository for the given userId', async () => {
      (savedSearchesRepository.findManyByUserId as jest.Mock).mockResolvedValue([]);
      await savedSearchesService.getMySavedSearches('user-1');
      expect(savedSearchesRepository.findManyByUserId).toHaveBeenCalledWith('user-1');
    });
  });

  describe('createSavedSearch', () => {
    const input = { label: 'Cheap phones', filters: { city: 'Gaza' } } as any;

    it('creates the saved search when under the per-user limit', async () => {
      (savedSearchesRepository.countByUserId as jest.Mock).mockResolvedValue(5);
      (savedSearchesRepository.create as jest.Mock).mockResolvedValue({ id: 'search-1' });

      const result = await savedSearchesService.createSavedSearch('user-1', input);

      expect(result).toEqual({ id: 'search-1' });
      expect(savedSearchesRepository.create).toHaveBeenCalledWith('user-1', 'Cheap phones', {
        city: 'Gaza',
      });
    });

    it('rejects at exactly the max limit (20)', async () => {
      (savedSearchesRepository.countByUserId as jest.Mock).mockResolvedValue(20);

      await expect(savedSearchesService.createSavedSearch('user-1', input)).rejects.toThrow(
        BadRequestError
      );
      expect(savedSearchesRepository.create).not.toHaveBeenCalled();
    });

    it('allows creation one below the max limit (19)', async () => {
      (savedSearchesRepository.countByUserId as jest.Mock).mockResolvedValue(19);
      (savedSearchesRepository.create as jest.Mock).mockResolvedValue({ id: 'search-1' });

      await expect(savedSearchesService.createSavedSearch('user-1', input)).resolves.toEqual({
        id: 'search-1',
      });
    });

    it('includes the limit in the error meta', async () => {
      (savedSearchesRepository.countByUserId as jest.Mock).mockResolvedValue(20);

      try {
        await savedSearchesService.createSavedSearch('user-1', input);
        fail('expected rejection');
      } catch (err) {
        expect((err as BadRequestError).meta).toEqual({ maxPerUser: 20 });
      }
    });
  });

  describe('deleteSavedSearch', () => {
    it('resolves silently when a row was actually deleted', async () => {
      (savedSearchesRepository.delete as jest.Mock).mockResolvedValue({ count: 1 });

      await expect(
        savedSearchesService.deleteSavedSearch('search-1', 'user-1')
      ).resolves.toBeUndefined();
    });

    it('throws NotFoundError when nothing was deleted (missing or wrong owner)', async () => {
      (savedSearchesRepository.delete as jest.Mock).mockResolvedValue({ count: 0 });

      await expect(savedSearchesService.deleteSavedSearch('search-1', 'user-1')).rejects.toThrow(
        NotFoundError
      );
    });
  });

  describe('matchesFilters (unit)', () => {
    it('matches when filters is empty-equivalent (all keys undefined)', () => {
      expect(matchesFilters(baseAd, { type: 'ads' })).toBe(true);
    });

    it('matches on q as a case-insensitive substring of the title', () => {
      expect(matchesFilters(baseAd, { type: 'ads', q: 'iphone' })).toBe(true);
      expect(matchesFilters(baseAd, { type: 'ads', q: 'IPHONE 13' })).toBe(true);
    });

    // AUDIT-FIX (5.11/9.7) regression: q previously matched title only,
    // so an ad matching solely through its description never surfaced
    // to a saved-search owner.
    it('matches on q as a case-insensitive substring of the description', () => {
      expect(matchesFilters(baseAd, { type: 'ads', q: 'original box' })).toBe(true);
      expect(matchesFilters(baseAd, { type: 'ads', q: 'BARELY USED' })).toBe(true);
    });

    it('does not match when q is not found in the title', () => {
      expect(matchesFilters(baseAd, { type: 'ads', q: 'samsung' })).toBe(false);
    });

    it('does not match when q is found in neither title nor description', () => {
      expect(matchesFilters(baseAd, { type: 'ads', q: 'samsung galaxy' })).toBe(false);
    });

    // AUDIT-FIX (saved-search q matching): q used to require the whole
    // phrase as a literal, contiguous substring — so a saved search's
    // words had to appear adjacent and in that exact order. Real
    // full-text search (GET /ads?search=) has never worked that way.
    it('matches regardless of word order (AND-of-words, not whole-phrase substring)', () => {
      expect(matchesFilters(baseAd, { type: 'ads', q: '13 iphone' })).toBe(true);
    });

    it('matches when the words are split across title and description', () => {
      expect(matchesFilters(baseAd, { type: 'ads', q: 'iphone original box' })).toBe(true);
    });

    it('still requires every word to be present (AND, not OR)', () => {
      expect(matchesFilters(baseAd, { type: 'ads', q: 'iphone samsung' })).toBe(false);
    });

    // AUDIT-FIX (saved-search q matching): q previously had no Arabic
    // letter-shape normalization at all, unlike every other search path
    // on the platform (arabic_normalize(), see searchTextMatch.ts).
    it('matches across Arabic alef/yeh letter-shape variants', () => {
      const arabicAd = {
        ...baseAd,
        title: 'سيارة اوتوماتيك للبيع',
        description: 'بحالة ممتازة، صيانة دورية',
      } as unknown as AdWithAuthor;

      // Query typed with a hamza variant (أ) where the ad used bare
      // alef (ا) — previously never matched.
      expect(matchesFilters(arabicAd, { type: 'ads', q: 'أوتوماتيك سيارة' })).toBe(true);
      // ta marbuta / ha (ة vs ه) is deliberately NOT folded by
      // normalizeSearchText — same conservative choice as
      // arabic_normalize(). Fuzzy typo tolerance (1-edit Levenshtein
      // on longer tokens) CAN still bridge this pair, which is an
      // intentional tradeoff of the fuzzy layer, not of the fold table.
      expect(matchesFilters(arabicAd, { type: 'ads', q: 'سياره' })).toBe(true);
    });

    it('matches on city case-insensitively', () => {
      expect(matchesFilters(baseAd, { type: 'ads', city: 'gaza' })).toBe(true);
      expect(matchesFilters(baseAd, { type: 'ads', city: 'GAZA' })).toBe(true);
    });

    it('does not match a different city', () => {
      expect(matchesFilters(baseAd, { type: 'ads', city: 'Ramallah' })).toBe(false);
    });

    it('matches on exact categoryId', () => {
      expect(matchesFilters(baseAd, { type: 'ads', categoryId: 'cat-1' })).toBe(true);
      expect(matchesFilters(baseAd, { type: 'ads', categoryId: 'cat-2' })).toBe(false);
    });

    it('matches on exact condition', () => {
      expect(matchesFilters(baseAd, { condition: 'USED' } as any)).toBe(true);
      expect(matchesFilters(baseAd, { condition: 'NEW' } as any)).toBe(false);
    });

    it('matches when price is within minPrice/maxPrice range', () => {
      expect(matchesFilters(baseAd, { type: 'ads', minPrice: 100, maxPrice: 1000 })).toBe(true);
    });

    it('does not match when price is below minPrice', () => {
      expect(matchesFilters(baseAd, { type: 'ads', minPrice: 600 })).toBe(false);
    });

    it('does not match when price is above maxPrice', () => {
      expect(matchesFilters(baseAd, { type: 'ads', maxPrice: 100 })).toBe(false);
    });

    it('does not match a priced filter when the ad has a null price', () => {
      const adNoPrice = { ...baseAd, price: null } as unknown as AdWithAuthor;
      expect(matchesFilters(adNoPrice, { type: 'ads', minPrice: 0 })).toBe(false);
      expect(matchesFilters(adNoPrice, { type: 'ads', maxPrice: 1000 })).toBe(false);
    });

    it('requires every provided filter to match simultaneously', () => {
      expect(
        matchesFilters(baseAd, { type: 'ads', city: 'Gaza', categoryId: 'cat-1', minPrice: 100 })
      ).toBe(true);
      expect(
        matchesFilters(baseAd, { type: 'ads', city: 'Gaza', categoryId: 'cat-2', minPrice: 100 })
      ).toBe(false);
    });
  });

  describe('savedSearchEvents.onAdCreated', () => {
    const otherUserSearch = {
      id: 'search-1',
      userId: 'buyer-1',
      label: 'Cheap phones',
      filters: { q: 'iPhone' },
    } as any;

    it("excludes the ad author's own saved searches from matching", async () => {
      const ownSearch = { ...otherUserSearch, userId: 'seller-1' };
      mockMatchingSearches([ownSearch]);

      await savedSearchEvents.onAdCreated(baseAd);

      expect(notificationEvents.onSavedSearchMatched).not.toHaveBeenCalled();
    });

    it('notifies matched saved searches and marks them notified', async () => {
      mockMatchingSearches([otherUserSearch]);
      (notificationEvents.onSavedSearchMatched as jest.Mock).mockResolvedValue({ count: 1 });
      (savedSearchesRepository.markNotified as jest.Mock).mockResolvedValue({ count: 1 });

      await savedSearchEvents.onAdCreated(baseAd);

      expect(notificationEvents.onSavedSearchMatched).toHaveBeenCalledWith(
        [{ userId: 'buyer-1', savedSearchId: 'search-1', label: 'Cheap phones' }],
        { type: 'ad', id: 'ad-1', title: 'iPhone 13 for sale' }
      );
      expect(savedSearchesRepository.markNotified).toHaveBeenCalledWith(['search-1']);
    });

    it('does nothing when no saved search matches', async () => {
      const nonMatching = { ...otherUserSearch, filters: { city: 'Ramallah' } };
      mockMatchingSearches([nonMatching]);

      await savedSearchEvents.onAdCreated(baseAd);

      expect(notificationEvents.onSavedSearchMatched).not.toHaveBeenCalled();
      expect(savedSearchesRepository.markNotified).not.toHaveBeenCalled();
    });

    it('does not call markNotified when there are no candidates at all', async () => {
      mockMatchingSearches([]);

      await savedSearchEvents.onAdCreated(baseAd);

      expect(savedSearchesRepository.markNotified).not.toHaveBeenCalled();
    });

    it('processes every matching page without a platform-wide hard ceiling', async () => {
      const secondSearch = { ...otherUserSearch, id: 'search-2', label: 'iPhone models' };
      mockMatchingBatches([otherUserSearch], [secondSearch]);
      (notificationEvents.onSavedSearchMatched as jest.Mock).mockResolvedValue({ count: 1 });
      (savedSearchesRepository.markNotified as jest.Mock).mockResolvedValue({ count: 1 });

      await savedSearchEvents.onAdCreated(baseAd);

      expect(notificationEvents.onSavedSearchMatched).toHaveBeenCalledTimes(2);
      expect(savedSearchesRepository.markNotified).toHaveBeenNthCalledWith(1, ['search-1']);
      expect(savedSearchesRepository.markNotified).toHaveBeenNthCalledWith(2, ['search-2']);
    });

    // PLATFORM-WIDE-01: a saved search of type 'products'/'services'
    // must never fire off an ad match, even if its stored filters
    // (q/categoryId/etc.) would otherwise satisfy matchesAdFilters.
    it('excludes saved searches of a different type (products/services)', async () => {
      const productTypeSearch = { ...otherUserSearch, filters: { q: 'iPhone', type: 'products' } };
      const serviceTypeSearch = {
        ...otherUserSearch,
        id: 'search-2',
        filters: { q: 'iPhone', type: 'services' },
      };
      mockMatchingSearches([productTypeSearch, serviceTypeSearch]);

      await savedSearchEvents.onAdCreated(baseAd);

      expect(notificationEvents.onSavedSearchMatched).not.toHaveBeenCalled();
    });
  });

  // PLATFORM-WIDE-01
  describe('matchesProductFilters (unit)', () => {
    const baseProduct = {
      id: 'product-1',
      storeId: 'store-1',
      name: 'iPhone 13 case',
      description: 'Durable silicone case, barely used stock',
      categoryId: 'pcat-1',
      price: 25,
    } as unknown as Product;

    it('matches on q against name or description, case-insensitively', () => {
      expect(matchesProductFilters(baseProduct, { q: 'iphone', type: 'products' })).toBe(true);
      expect(matchesProductFilters(baseProduct, { q: 'BARELY USED', type: 'products' })).toBe(true);
      expect(matchesProductFilters(baseProduct, { q: 'samsung', type: 'products' })).toBe(false);
    });

    it('matches regardless of word order, split across name/description', () => {
      expect(matchesProductFilters(baseProduct, { type: 'products', q: 'stock iphone' })).toBe(
        true
      );
    });

    it('matches on exact categoryId', () => {
      expect(matchesProductFilters(baseProduct, { categoryId: 'pcat-1', type: 'products' })).toBe(
        true
      );
      expect(matchesProductFilters(baseProduct, { categoryId: 'pcat-2', type: 'products' })).toBe(
        false
      );
    });

    it('matches when price is within minPrice/maxPrice range', () => {
      expect(
        matchesProductFilters(baseProduct, { minPrice: 10, maxPrice: 50, type: 'products' })
      ).toBe(true);
      expect(matchesProductFilters(baseProduct, { minPrice: 30, type: 'products' })).toBe(false);
      expect(matchesProductFilters(baseProduct, { maxPrice: 10, type: 'products' })).toBe(false);
    });
  });

  // PLATFORM-WIDE-01
  describe('matchesServiceFilters (unit)', () => {
    const baseListing = {
      id: 'listing-1',
      providerId: 'provider-1',
      title: 'Home AC repair',
      description: 'Same-day air conditioning repair and maintenance',
      categoryId: 'scat-1',
      price: 150,
    } as unknown as ServiceListing;

    it('matches on q against title or description, case-insensitively', () => {
      expect(matchesServiceFilters(baseListing, { q: 'ac repair', type: 'services' })).toBe(true);
      expect(matchesServiceFilters(baseListing, { q: 'plumbing', type: 'services' })).toBe(false);
    });

    it('matches regardless of word order', () => {
      expect(matchesServiceFilters(baseListing, { type: 'services', q: 'repair home' })).toBe(true);
    });

    it('matches on exact categoryId', () => {
      expect(matchesServiceFilters(baseListing, { categoryId: 'scat-1', type: 'services' })).toBe(
        true
      );
      expect(matchesServiceFilters(baseListing, { categoryId: 'scat-2', type: 'services' })).toBe(
        false
      );
    });

    it('does not match a priced filter when the listing has a null price (negotiable)', () => {
      const noPriceListing = { ...baseListing, price: null } as unknown as ServiceListing;
      expect(matchesServiceFilters(noPriceListing, { minPrice: 0, type: 'services' })).toBe(false);
    });
  });

  // PLATFORM-WIDE-01
  describe('savedSearchEvents.onProductCreated', () => {
    const baseProduct = {
      id: 'product-1',
      storeId: 'store-1',
      name: 'iPhone 13 case',
      description: 'Durable silicone case',
      categoryId: 'pcat-1',
      price: 25,
    } as unknown as Product;

    const productTypeSearch = {
      id: 'search-1',
      userId: 'buyer-1',
      label: 'Cheap phone cases',
      filters: { q: 'iPhone', type: 'products' },
    } as any;

    it("excludes the store owner's own saved searches from matching", async () => {
      const ownSearch = { ...productTypeSearch, userId: 'owner-1' };
      mockMatchingSearches([ownSearch]);

      await savedSearchEvents.onProductCreated(baseProduct, 'owner-1');

      expect(notificationEvents.onSavedSearchMatched).not.toHaveBeenCalled();
    });

    it('excludes saved searches of a different type (ads/services)', async () => {
      const adTypeSearch = { ...productTypeSearch, filters: { q: 'iPhone', type: 'ads' } };
      mockMatchingSearches([adTypeSearch]);

      await savedSearchEvents.onProductCreated(baseProduct, 'owner-1');

      expect(notificationEvents.onSavedSearchMatched).not.toHaveBeenCalled();
    });

    it('notifies matched saved searches and marks them notified', async () => {
      mockMatchingSearches([productTypeSearch]);
      (notificationEvents.onSavedSearchMatched as jest.Mock).mockResolvedValue({ count: 1 });
      (savedSearchesRepository.markNotified as jest.Mock).mockResolvedValue({ count: 1 });

      await savedSearchEvents.onProductCreated(baseProduct, 'owner-1');

      expect(notificationEvents.onSavedSearchMatched).toHaveBeenCalledWith(
        [{ userId: 'buyer-1', savedSearchId: 'search-1', label: 'Cheap phone cases' }],
        { type: 'product', id: 'product-1', title: 'iPhone 13 case' }
      );
      expect(savedSearchesRepository.markNotified).toHaveBeenCalledWith(['search-1']);
    });
  });

  // PLATFORM-WIDE-01
  describe('savedSearchEvents.onServiceListingCreated', () => {
    const baseListing = {
      id: 'listing-1',
      providerId: 'provider-1',
      title: 'Home AC repair',
      description: 'Same-day repair',
      categoryId: 'scat-1',
      price: 150,
    } as unknown as ServiceListing;

    const serviceTypeSearch = {
      id: 'search-1',
      userId: 'customer-1',
      label: 'AC repair nearby',
      filters: { q: 'ac repair', type: 'services' },
    } as any;

    it("excludes the provider's own saved searches from matching", async () => {
      const ownSearch = { ...serviceTypeSearch, userId: 'owner-1' };
      mockMatchingSearches([ownSearch]);

      await savedSearchEvents.onServiceListingCreated(baseListing, 'owner-1');

      expect(notificationEvents.onSavedSearchMatched).not.toHaveBeenCalled();
    });

    it('notifies matched saved searches and marks them notified', async () => {
      mockMatchingSearches([serviceTypeSearch]);
      (notificationEvents.onSavedSearchMatched as jest.Mock).mockResolvedValue({ count: 1 });
      (savedSearchesRepository.markNotified as jest.Mock).mockResolvedValue({ count: 1 });

      await savedSearchEvents.onServiceListingCreated(baseListing, 'owner-1');

      expect(notificationEvents.onSavedSearchMatched).toHaveBeenCalledWith(
        [{ userId: 'customer-1', savedSearchId: 'search-1', label: 'AC repair nearby' }],
        { type: 'service', id: 'listing-1', title: 'Home AC repair' }
      );
      expect(savedSearchesRepository.markNotified).toHaveBeenCalledWith(['search-1']);
    });
  });
});
