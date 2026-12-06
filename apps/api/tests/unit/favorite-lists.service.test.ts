/**
 * favorite-lists.service unit coverage (coverage batch 2).
 */
import { favoriteListsService } from '../../src/modules/engagement/favorites/favorite-lists.service';
import { prisma } from '../../src/config/prisma';

jest.mock('../../src/config/prisma', () => ({
  prisma: {
    favoriteList: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      count: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    favorite: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
  },
}));

const favoriteList = prisma.favoriteList as unknown as {
  findMany: jest.Mock;
  findUnique: jest.Mock;
  count: jest.Mock;
  create: jest.Mock;
  update: jest.Mock;
  delete: jest.Mock;
};
const favorite = prisma.favorite as unknown as { findUnique: jest.Mock; update: jest.Mock };

describe('favoriteListsService', () => {
  beforeEach(() => jest.clearAllMocks());

  describe('list', () => {
    it('maps lists with their favorite counts', async () => {
      favoriteList.findMany.mockResolvedValue([
        { id: 'l1', name: 'سيارات', sortOrder: 0, createdAt: new Date('2026-01-01'), _count: { favorites: 4 } },
      ]);
      const result = await favoriteListsService.list('u1');
      expect(result).toEqual([
        { id: 'l1', name: 'سيارات', sortOrder: 0, itemsCount: 4, createdAt: new Date('2026-01-01') },
      ]);
      expect(favoriteList.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { userId: 'u1' } })
      );
    });
  });

  describe('create', () => {
    it('rejects empty and over-long names', async () => {
      await expect(favoriteListsService.create('u1', '   ')).rejects.toMatchObject({
        code: 'INVALID_LIST_NAME',
      });
      await expect(favoriteListsService.create('u1', 'x'.repeat(41))).rejects.toMatchObject({
        code: 'INVALID_LIST_NAME',
      });
      expect(favoriteList.create).not.toHaveBeenCalled();
    });

    it('enforces the 20-list cap', async () => {
      favoriteList.count.mockResolvedValue(20);
      await expect(favoriteListsService.create('u1', 'هواتف')).rejects.toMatchObject({
        code: 'LIST_LIMIT',
      });
    });

    it('creates with sortOrder = current count and trims the name', async () => {
      favoriteList.count.mockResolvedValue(2);
      favoriteList.create.mockResolvedValue({ id: 'l3', name: 'هواتف', sortOrder: 2 });
      const result = await favoriteListsService.create('u1', '  هواتف  ');
      expect(favoriteList.create).toHaveBeenCalledWith({
        data: { userId: 'u1', name: 'هواتف', sortOrder: 2 },
      });
      expect(result).toMatchObject({ id: 'l3' });
    });

    it('maps a unique-violation to ConflictError', async () => {
      favoriteList.count.mockResolvedValue(0);
      favoriteList.create.mockRejectedValue({ code: 'P2002' });
      await expect(favoriteListsService.create('u1', 'سيارات')).rejects.toMatchObject({
        code: 'LIST_NAME_EXISTS',
      });
    });

    it('rethrows unexpected create errors', async () => {
      favoriteList.count.mockResolvedValue(0);
      favoriteList.create.mockRejectedValue(new Error('db down'));
      await expect(favoriteListsService.create('u1', 'سيارات')).rejects.toThrow('db down');
    });
  });

  describe('rename', () => {
    it('404s when the list is missing and 403s on another user', async () => {
      favoriteList.findUnique.mockResolvedValue(null);
      await expect(favoriteListsService.rename('u1', 'l1', 'x')).rejects.toMatchObject({
        code: 'LIST_NOT_FOUND',
      });
      favoriteList.findUnique.mockResolvedValue({ id: 'l1', userId: 'u2' });
      await expect(favoriteListsService.rename('u1', 'l1', 'x')).rejects.toMatchObject({
        code: 'NOT_YOUR_LIST',
      });
    });

    it('renames and maps P2002 to ConflictError', async () => {
      favoriteList.findUnique.mockResolvedValue({ id: 'l1', userId: 'u1' });
      favoriteList.update.mockResolvedValue({ id: 'l1', name: 'جديد' });
      await favoriteListsService.rename('u1', 'l1', 'جديد');
      expect(favoriteList.update).toHaveBeenCalledWith({ where: { id: 'l1' }, data: { name: 'جديد' } });

      favoriteList.update.mockRejectedValue({ code: 'P2002' });
      await expect(favoriteListsService.rename('u1', 'l1', 'مكرر')).rejects.toMatchObject({
        code: 'LIST_NAME_EXISTS',
      });
    });
  });

  describe('remove', () => {
    it('deletes only the owner\'s list', async () => {
      favoriteList.findUnique.mockResolvedValue({ id: 'l1', userId: 'u1' });
      await favoriteListsService.remove('u1', 'l1');
      expect(favoriteList.delete).toHaveBeenCalledWith({ where: { id: 'l1' } });

      favoriteList.findUnique.mockResolvedValue({ id: 'l1', userId: 'u2' });
      await expect(favoriteListsService.remove('u1', 'l1')).rejects.toMatchObject({
        code: 'NOT_YOUR_LIST',
      });
    });
  });

  describe('moveFavorite', () => {
    it('404s on a missing favorite and 403s on another user', async () => {
      favorite.findUnique.mockResolvedValue(null);
      await expect(favoriteListsService.moveFavorite('u1', 'f1', 'l1')).rejects.toMatchObject({
        code: 'FAVORITE_NOT_FOUND',
      });
      favorite.findUnique.mockResolvedValue({ id: 'f1', userId: 'u2' });
      await expect(favoriteListsService.moveFavorite('u1', 'f1', 'l1')).rejects.toMatchObject({
        code: 'NOT_YOUR_FAVORITE',
      });
    });

    it('requires the target list to exist and belong to the user', async () => {
      favorite.findUnique.mockResolvedValue({ id: 'f1', userId: 'u1' });
      favoriteList.findUnique.mockResolvedValue({ id: 'l1', userId: 'u2' });
      await expect(favoriteListsService.moveFavorite('u1', 'f1', 'l1')).rejects.toMatchObject({
        code: 'LIST_NOT_FOUND',
      });
    });

    it('moves to a list, or back to unlisted with null', async () => {
      favorite.findUnique.mockResolvedValue({ id: 'f1', userId: 'u1' });
      favoriteList.findUnique.mockResolvedValue({ id: 'l1', userId: 'u1' });
      favorite.update.mockResolvedValue({});
      await favoriteListsService.moveFavorite('u1', 'f1', 'l1');
      expect(favorite.update).toHaveBeenCalledWith({ where: { id: 'f1' }, data: { listId: 'l1' } });

      await favoriteListsService.moveFavorite('u1', 'f1', null);
      expect(favorite.update).toHaveBeenLastCalledWith({ where: { id: 'f1' }, data: { listId: null } });
      // no list lookup for the unlisted target
      expect(favoriteList.findUnique).toHaveBeenCalledTimes(1);
    });
  });
});
