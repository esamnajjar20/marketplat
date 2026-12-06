/**
 * BOOTSTRAP-CACHE-01: getBootstrap caching behavior.
 *
 * The six downstream services are mocked; the real bootstrapCache runs
 * against the globally mocked cacheRedis (a real Map store), so
 * hit/miss/invalidation behavior is exercised end to end.
 */
import { usersService } from '../../src/modules/identity/users/users.service';
import { usersRepository } from '../../src/modules/identity/users/users.repository';
import { notificationsService } from '../../src/modules/engagement/notifications/notifications.service';
import { conversationsService } from '../../src/modules/engagement/conversations/conversations.service';
import { sellersService } from '../../src/modules/identity/sellers/sellers.service';
import { storesService } from '../../src/modules/commerce/stores/stores.service';
import { serviceProvidersService } from '../../src/modules/services/service-providers/service-providers.service';
import { favoritesService } from '../../src/modules/engagement/favorites/favorites.service';
import { bootstrapCache } from '../../src/shared/cache/bootstrapCache';
import { cacheRedis } from '../../src/config/redis';

jest.mock('../../src/modules/identity/users/users.repository');
jest.mock('../../src/modules/engagement/notifications/notifications.service', () => ({
  notificationsService: {
    getUnreadCount: jest.fn(),
    getMyNotifications: jest.fn(),
  },
}));
jest.mock('../../src/modules/engagement/conversations/conversations.service', () => ({
  conversationsService: { getUnreadCount: jest.fn() },
}));
jest.mock('../../src/modules/identity/sellers/sellers.service', () => ({
  sellersService: { getMySellerProfile: jest.fn(), getMyAttention: jest.fn() },
}));
jest.mock('../../src/modules/commerce/stores/stores.service', () => ({
  storesService: { getMyStore: jest.fn() },
}));
jest.mock('../../src/modules/services/service-providers/service-providers.service', () => ({
  serviceProvidersService: { getMyServiceProvider: jest.fn() },
}));
jest.mock('../../src/modules/engagement/favorites/favorites.service', () => ({
  favoritesService: { getMyFavorites: jest.fn() },
}));

const USER_ID = 'user-bootstrap-1';

function armHappyPath() {
  (usersRepository.findById as jest.Mock).mockResolvedValue({
    id: USER_ID,
    name: 'Bootstrap User',
    email: 'bootstrap@example.com',
    role: 'USER',
    isActive: true,
  });
  (notificationsService.getUnreadCount as jest.Mock).mockResolvedValue(4);
  (conversationsService.getUnreadCount as jest.Mock).mockResolvedValue({ count: 2 });
  (notificationsService.getMyNotifications as jest.Mock).mockResolvedValue({ items: [], meta: { total: 0 } });
  (sellersService.getMySellerProfile as jest.Mock).mockResolvedValue(null);
  (sellersService.getMyAttention as jest.Mock).mockResolvedValue(null);
  (storesService.getMyStore as jest.Mock).mockResolvedValue(null);
  (serviceProvidersService.getMyServiceProvider as jest.Mock).mockResolvedValue(null);
  (favoritesService.getMyFavorites as jest.Mock).mockResolvedValue({ items: [], meta: { total: 0 } });
}

describe('usersService.getBootstrap — BOOTSTRAP-CACHE-01', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    armHappyPath();
  });

  it('miss: runs the fan-out, returns the payload, and populates the cache', async () => {
    const first = await usersService.getBootstrap(USER_ID);

    expect(first.me?.id).toBe(USER_ID);
    expect(first.notificationsUnread).toBe(4);
    expect(first.conversationsUnread).toBe(2);
    expect(notificationsService.getUnreadCount).toHaveBeenCalledTimes(1);

    const raw = await cacheRedis.get(`bootstrap:v1:${USER_ID}`);
    expect(raw).not.toBeNull();
    expect(JSON.parse(raw as string).notificationsUnread).toBe(4);
  });

  it('hit: a second call within the TTL is served from cache without re-running the fan-out', async () => {
    const first = await usersService.getBootstrap(USER_ID);
    const second = await usersService.getBootstrap(USER_ID);

    expect(second).toEqual(first);
    expect(notificationsService.getUnreadCount).toHaveBeenCalledTimes(1);
    expect(conversationsService.getUnreadCount).toHaveBeenCalledTimes(1);
    expect(favoritesService.getMyFavorites).toHaveBeenCalledTimes(1);
  });

  it('recomputes after invalidation', async () => {
    await usersService.getBootstrap(USER_ID);
    await bootstrapCache.invalidate(USER_ID);
    (notificationsService.getUnreadCount as jest.Mock).mockResolvedValue(7);

    const fresh = await usersService.getBootstrap(USER_ID);

    expect(fresh.notificationsUnread).toBe(7);
    expect(notificationsService.getUnreadCount).toHaveBeenCalledTimes(2);
  });

  it('soft: a Redis read failure falls through to the uncached fan-out', async () => {
    const getSpy = jest.spyOn(cacheRedis, 'get').mockRejectedValueOnce(new Error('redis down'));

    const payload = await usersService.getBootstrap(USER_ID);

    expect(payload.me?.id).toBe(USER_ID);
    expect(payload.notificationsUnread).toBe(4);
    expect(getSpy).toHaveBeenCalled();
  });

  it('a cached null-field payload round-trips (soft fan-out failures are cached as null)', async () => {
    (notificationsService.getMyNotifications as jest.Mock).mockRejectedValue(new Error('downstream outage'));

    const first = await usersService.getBootstrap(USER_ID);
    expect(first.notifications).toBeNull();

    const second = await usersService.getBootstrap(USER_ID);
    expect(second.notifications).toBeNull();
    // The failure payload was cached — the failing call ran once only.
    expect(notificationsService.getMyNotifications).toHaveBeenCalledTimes(1);
  });
});
