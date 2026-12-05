import {
  storesRepository,
  storeDirectorySelect,
} from '../../src/modules/commerce/stores/stores.repository';
import { prisma } from '../../src/config/prisma';

jest.mock('../../src/config/prisma', () => ({
  prisma: {
    storeDetails: {
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
    },
    product: { count: jest.fn() },
    $queryRaw: jest.fn().mockResolvedValue([]),
  },
}));

const storeId = 'store-1';
const sellerProfileId = 'seller-profile-1';

// Matches storeWithSellerAndCounts in the repository (public surfaces).
const storeWithSellerAndCounts = {
  sellerProfile: true,
  storeType: {
    include: {
      fields: {
        where: { isActive: true },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      },
    },
  },
  _count: {
    select: {
      followers: true,
      products: { where: { status: 'ACTIVE' } },
    },
  },
};

const storeTypeWithFields = {
  storeType: {
    include: {
      fields: {
        where: { isActive: true },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      },
    },
  },
};

const createData = {
  name: 'My Store',
  slug: 'my-store-ab12',
  description: 'A store description with enough characters',
  city: 'غزة',
  address: 'Main street',
  phone: '0599111222',
  logoUrl: 'https://example.com/logo.png',
  coverImageUrl: 'https://example.com/cover.png',
  latitude: 31.5,
  longitude: 34.4,
  workingHours: {
    sun: { open: '09:00', close: '18:00' },
    mon: null,
    tue: null,
    wed: null,
    thu: null,
    fri: null,
    sat: null,
  },
};

describe('storesRepository', () => {
  beforeEach(() => jest.clearAllMocks());

  describe('store access projections', () => {
    it('loads owner identity and suspension with the store row for the access gate', async () => {
      (prisma.storeDetails.findUnique as jest.Mock).mockResolvedValue(null);
      await storesRepository.findByIdForAccess(storeId);
      expect(prisma.storeDetails.findUnique).toHaveBeenCalledWith({
        where: { id: storeId },
        include: {
          sellerProfile: { select: { id: true, userId: true, suspended: true } },
          storeType: {
            include: {
              fields: {
                where: { isActive: true },
                orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
              },
            },
          },
        },
      });
    });

    it('supports the same joined access projection for slug lookup', async () => {
      (prisma.storeDetails.findUnique as jest.Mock).mockResolvedValue(null);
      await storesRepository.findBySlugForAccess('store-slug');
      expect(prisma.storeDetails.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { slug: 'store-slug' } })
      );
    });
  });

  describe('findManyForStaffAccess', () => {
    it('loads candidate stores and owner suspension flags in one query', async () => {
      (prisma.storeDetails.findMany as jest.Mock).mockResolvedValue([]);
      await storesRepository.findManyForStaffAccess(['store-1', 'store-2']);
      expect(prisma.storeDetails.findMany).toHaveBeenCalledWith({
        where: { id: { in: ['store-1', 'store-2'] } },
        include: {
          sellerProfile: { select: { suspended: true } },
          storeType: {
            include: {
              fields: {
                where: { isActive: true },
                orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
              },
            },
          },
        },
      });
    });

    it('does not issue a database query for an empty id list', async () => {
      await expect(storesRepository.findManyForStaffAccess([])).resolves.toEqual([]);
      expect(prisma.storeDetails.findMany).not.toHaveBeenCalled();
    });
  });

  describe('findBySellerProfileId', () => {
    it('queries storeDetails by sellerProfileId', async () => {
      (prisma.storeDetails.findUnique as jest.Mock).mockResolvedValue(null);
      await storesRepository.findBySellerProfileId(sellerProfileId);
      expect(prisma.storeDetails.findUnique).toHaveBeenCalledWith({
        where: { sellerProfileId },
        include: storeTypeWithFields,
      });
    });
  });

  describe('findById', () => {
    it('queries storeDetails by id with storeType fields', async () => {
      (prisma.storeDetails.findUnique as jest.Mock).mockResolvedValue(null);
      await storesRepository.findById(storeId);
      expect(prisma.storeDetails.findUnique).toHaveBeenCalledWith({
        where: { id: storeId },
        include: storeTypeWithFields,
      });
    });
  });

  describe('findPublicById', () => {
    it('queries by id including sellerProfile and follower/product counts', async () => {
      (prisma.storeDetails.findUnique as jest.Mock).mockResolvedValue(null);
      await storesRepository.findPublicById(storeId);
      expect(prisma.storeDetails.findUnique).toHaveBeenCalledWith({
        where: { id: storeId },
        include: storeWithSellerAndCounts,
      });
    });
  });

  describe('create', () => {
    it('creates a store scoped to the given sellerProfileId via the transaction client', async () => {
      const tx = { storeDetails: { create: jest.fn().mockResolvedValue({ id: storeId }) } } as any;

      await storesRepository.create(tx, sellerProfileId, createData);

      expect(tx.storeDetails.create).toHaveBeenCalledWith({
        data: {
          sellerProfileId,
          name: createData.name,
          slug: createData.slug,
          description: createData.description,
          city: createData.city,
          address: createData.address,
          phone: createData.phone,
          logoUrl: createData.logoUrl,
          coverImageUrl: createData.coverImageUrl,
          latitude: createData.latitude,
          longitude: createData.longitude,
          workingHours: createData.workingHours,
        },
        include: { storeType: true },
      });
    });

    it('does not touch the shared prisma client, only the passed transaction client', async () => {
      const tx = { storeDetails: { create: jest.fn().mockResolvedValue({ id: storeId }) } } as any;

      await storesRepository.create(tx, sellerProfileId, createData);

      expect(prisma.storeDetails.create).not.toHaveBeenCalled();
    });
  });

  describe('update', () => {
    it('updates the store with the given partial data', async () => {
      (prisma.storeDetails.update as jest.Mock).mockResolvedValue({ id: storeId });
      const patch = { name: 'Renamed Store' };

      await storesRepository.update(storeId, patch);

      expect(prisma.storeDetails.update).toHaveBeenCalledWith({
        where: { id: storeId },
        data: patch,
        include: { storeType: true },
      });
    });
  });

  describe('updateStatus', () => {
    it('updates only the status field', async () => {
      (prisma.storeDetails.update as jest.Mock).mockResolvedValue({ id: storeId });

      await storesRepository.updateStatus(storeId, 'ACTIVE');

      expect(prisma.storeDetails.update).toHaveBeenCalledWith({
        where: { id: storeId },
        data: { status: 'ACTIVE' },
      });
    });
  });

  describe('updateStoreType', () => {
    it('updates only the StoreType relation field', async () => {
      (prisma.storeDetails.update as jest.Mock).mockResolvedValue({ id: storeId });
      await storesRepository.updateStoreType(storeId, 'st_pharmacy');

      expect(prisma.storeDetails.update).toHaveBeenCalledWith({
        where: { id: storeId },
        data: { storeTypeId: 'st_pharmacy' },
        include: { storeType: true },
      });
    });
  });

  describe('findMany', () => {
    it('applies default pagination, ACTIVE-only filter, and plan-desc-first ordering', async () => {
      (prisma.storeDetails.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.storeDetails.count as jest.Mock).mockResolvedValue(0);

      await storesRepository.findMany({});

      expect(prisma.storeDetails.findMany).toHaveBeenCalledWith({
        where: { status: 'ACTIVE', sellerProfile: { suspended: false, user: { isActive: true } } },
        select: storeDirectorySelect,
        orderBy: [{ plan: 'desc' }, { createdAt: 'desc' }],
        skip: 0,
        take: 20,
      });
      expect(prisma.storeDetails.count).toHaveBeenCalledWith({
        where: { status: 'ACTIVE', sellerProfile: { suspended: false, user: { isActive: true } } },
      });
    });

    // AUDIT-FIX (ads-feature review, extended to stores): the public
    // store directory previously had no suspended-seller filter at
    // all — a suspended seller's store kept showing up here, the same
    // gap already in ads.repository.ts and search.repository.ts.
    it('selects only card-safe seller and store-type fields for public directory rows', async () => {
      (prisma.storeDetails.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.storeDetails.count as jest.Mock).mockResolvedValue(0);

      await storesRepository.findMany({});

      expect(prisma.storeDetails.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ select: storeDirectorySelect })
      );
      expect(storeDirectorySelect.sellerProfile.select).not.toHaveProperty('paymentMethods');
      expect(storeDirectorySelect.storeType.select).not.toHaveProperty('fields');
      expect(storeDirectorySelect).not.toHaveProperty('description');
      expect(storeDirectorySelect).not.toHaveProperty('phone');
      expect(storeDirectorySelect).not.toHaveProperty('workingHours');
    });

    it('excludes stores belonging to suspended sellers', async () => {
      (prisma.storeDetails.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.storeDetails.count as jest.Mock).mockResolvedValue(0);

      await storesRepository.findMany({});

      expect(prisma.storeDetails.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            sellerProfile: { suspended: false, user: { isActive: true } },
          }),
        })
      );
    });

    it('adds a city filter when provided', async () => {
      (prisma.storeDetails.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.storeDetails.count as jest.Mock).mockResolvedValue(0);

      await storesRepository.findMany({ city: 'غزة' });

      expect(prisma.storeDetails.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            status: 'ACTIVE',
            sellerProfile: { suspended: false, user: { isActive: true } },
            city: 'غزة',
          },
        })
      );
    });

    it('uses full-text search IDs for a search query', async () => {
      (prisma.$queryRaw as jest.Mock).mockResolvedValue([{ id: 'store-1' }]);
      (prisma.storeDetails.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.storeDetails.count as jest.Mock).mockResolvedValue(0);

      await storesRepository.findMany({ search: 'phones' });

      expect(prisma.storeDetails.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            status: 'ACTIVE',
            sellerProfile: { suspended: false, user: { isActive: true } },
            id: { in: ['store-1'] },
          },
        })
      );
    });

    it('filters by StoreType slug when provided', async () => {
      (prisma.storeDetails.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.storeDetails.count as jest.Mock).mockResolvedValue(0);

      await storesRepository.findMany({ type: 'restaurant' });

      expect(prisma.storeDetails.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            status: 'ACTIVE',
            sellerProfile: { suspended: false, user: { isActive: true } },
            storeType: { slug: 'restaurant' },
          },
        })
      );
      expect(prisma.storeDetails.count).toHaveBeenCalledWith({
        where: {
          status: 'ACTIVE',
          sellerProfile: { suspended: false, user: { isActive: true } },
          storeType: { slug: 'restaurant' },
        },
      });
    });

    it('honors a custom sortBy/sortOrder as the secondary sort after plan', async () => {
      (prisma.storeDetails.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.storeDetails.count as jest.Mock).mockResolvedValue(0);

      await storesRepository.findMany({ sortBy: 'name', sortOrder: 'asc' });

      expect(prisma.storeDetails.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: [{ plan: 'desc' }, { name: 'asc' }],
        })
      );
    });

    it('applies custom page/limit to skip/take', async () => {
      (prisma.storeDetails.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.storeDetails.count as jest.Mock).mockResolvedValue(0);

      await storesRepository.findMany({ page: 3, limit: 10 });

      expect(prisma.storeDetails.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ skip: 20, take: 10 })
      );
    });

    it('returns stores and total from Promise.all results', async () => {
      const stores = [{ id: storeId }];
      (prisma.storeDetails.findMany as jest.Mock).mockResolvedValue(stores);
      (prisma.storeDetails.count as jest.Mock).mockResolvedValue(1);

      const result = await storesRepository.findMany({});

      expect(result).toEqual({ stores, total: 1 });
    });
  });

  describe('findFeatured', () => {
    it('uses the compact directory projection for homepage featured stores', async () => {
      (prisma.storeDetails.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.storeDetails.count as jest.Mock).mockResolvedValue(0);

      await storesRepository.findFeatured({ limit: 6 });

      expect(prisma.storeDetails.findMany).toHaveBeenCalledWith({
        where: {
          status: 'ACTIVE',
          plan: 'FEATURED',
          sellerProfile: { suspended: false, user: { isActive: true } },
        },
        select: storeDirectorySelect,
        orderBy: { createdAt: 'desc' },
        take: 6,
      });
    });
  });

  describe('countActiveProducts', () => {
    it('counts ACTIVE products scoped to the given storeId', async () => {
      (prisma.product.count as jest.Mock).mockResolvedValue(5);

      const result = await storesRepository.countActiveProducts(storeId);

      expect(prisma.product.count).toHaveBeenCalledWith({
        where: { storeId, status: 'ACTIVE' },
      });
      expect(result).toBe(5);
    });
  });
});
