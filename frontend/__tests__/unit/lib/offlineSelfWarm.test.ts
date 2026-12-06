/**
 * __tests__/unit/lib/offlineSelfWarm.test.ts
 * warmSelfDataForOffline: after login, prefetch the user's own seller /
 * store / provider profiles plus the two category trees into the offline
 * caches — best-effort, user-scoped, deduped per user.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { QueryClient } from '@tanstack/react-query';

const getMyProfile = vi.fn();
const getMyStore = vi.fn();
const getMyProvider = vi.fn();
const productCatsGetAll = vi.fn();
const serviceCatsGetAll = vi.fn();
const saveOfflineJson = vi.fn();
const saveOfflineList = vi.fn();
let currentOfflineUserId: string | null = 'u1';
let warmingMode: 'off' | 'fast' | 'full' = 'full';
let allowBackgroundWarming = true;

vi.mock('@/api/sellers.api', () => ({ sellersApi: { getMyProfile } }));
vi.mock('@/api/stores.api', () => ({ storesApi: { getMyStore } }));
vi.mock('@/api/service-providers.api', () => ({ serviceProvidersApi: { getMyProvider } }));
vi.mock('@/api/product-categories.api', () => ({ productCategoriesApi: { getAll: productCatsGetAll } }));
vi.mock('@/api/service-categories.api', () => ({ serviceCategoriesApi: { getAll: serviceCatsGetAll } }));
vi.mock('@/lib/offlineJsonCache', () => ({
  saveOfflineJson,
  OFFLINE_JSON_KEYS: {
    sellerProfileSelf: 'k-seller', storeSelf: 'k-store', serviceProviderSelf: 'k-provider',
  },
}));
vi.mock('@/lib/offlineListCache', () => ({
  saveOfflineList,
  OFFLINE_LIST_KEYS: { productCategories: 'k-pcats', serviceCategories: 'k-scats' },
  OFFLINE_LIST_LIMITS: { productCategories: 500, serviceCategories: 500 },
}));
vi.mock('@/lib/offlineUserScope', () => ({
  getCurrentOfflineUserId: () => currentOfflineUserId,
}));
vi.mock('@/lib/networkPolicy', () => ({
  getNetworkPolicy: () => ({ allowBackgroundWarming }),
}));
vi.mock('@/lib/warmingPreferences', () => ({ getWarmingMode: () => warmingMode }));

type Mod = typeof import('@/lib/offlineSelfWarm');
const fresh = async (): Promise<Mod> => {
  vi.resetModules();
  return import('@/lib/offlineSelfWarm');
};

const ok = (data: unknown) => Promise.resolve({ data: { data } });

/** Minimal QueryClient stub: empty cache by default. */
const makeQueryClient = (seed: Record<string, unknown> = {}) => {
  const data = new Map(Object.entries(seed));
  const setQueryData = vi.fn((key: readonly unknown[], value: unknown) => {
    data.set(JSON.stringify(key), value);
  });
  const client = {
    getQueryData: (key: readonly unknown[]) => data.get(JSON.stringify(key)),
    getQueryState: (key: readonly unknown[]) =>
      data.has(JSON.stringify(key))
        ? { data: data.get(JSON.stringify(key)), dataUpdatedAt: Date.now() }
        : undefined,
    setQueryData,
  } as unknown as QueryClient & { setQueryData: ReturnType<typeof vi.fn> };
  return client;
};

beforeEach(() => {
  currentOfflineUserId = 'u1';
  warmingMode = 'full';
  allowBackgroundWarming = true;
  for (const fn of [getMyProfile, getMyStore, getMyProvider, productCatsGetAll,
    serviceCatsGetAll, saveOfflineJson, saveOfflineList]) fn.mockReset();
  getMyProfile.mockImplementation(() => ok({ id: 'sel-1' }));
  getMyStore.mockImplementation(() => ok({ id: 'sto-1' }));
  getMyProvider.mockImplementation(() => ok({ id: 'pro-1' }));
  productCatsGetAll.mockImplementation(() => ok([{ id: 'pc1' }]));
  serviceCatsGetAll.mockImplementation(() => ok([{ id: 'sc1' }]));
});

describe('guards', () => {
  it('does nothing without a user id', async () => {
    const mod = await fresh();
    await mod.warmSelfDataForOffline(makeQueryClient(), null);
    expect(getMyProfile).not.toHaveBeenCalled();
  });

  it('respects the warming-off preference', async () => {
    warmingMode = 'off';
    const mod = await fresh();
    await mod.warmSelfDataForOffline(makeQueryClient(), 'u1');
    expect(getMyProfile).not.toHaveBeenCalled();
    expect(saveOfflineJson).not.toHaveBeenCalled();
  });

  it('respects the shared network policy', async () => {
    allowBackgroundWarming = false;
    const mod = await fresh();
    await mod.warmSelfDataForOffline(makeQueryClient(), 'u1');
    expect(getMyProfile).not.toHaveBeenCalled();
  });
});

describe('happy path', () => {
  it('saves all three self profiles and both category trees for the user', async () => {
    const mod = await fresh();
    const qc = makeQueryClient();
    await mod.warmSelfDataForOffline(qc, 'u1');
    expect(saveOfflineJson).toHaveBeenCalledWith('k-seller', { id: 'sel-1' }, 'u1');
    expect(saveOfflineJson).toHaveBeenCalledWith('k-store', { id: 'sto-1' }, 'u1');
    expect(saveOfflineJson).toHaveBeenCalledWith('k-provider', { id: 'pro-1' }, 'u1');
    expect(saveOfflineList).toHaveBeenCalledWith('k-pcats', [{ id: 'pc1' }], 500);
    expect(saveOfflineList).toHaveBeenCalledWith('k-scats', [{ id: 'sc1' }], 500);
    expect(qc.setQueryData).toHaveBeenCalledTimes(5);
  });

  it('never throws when every fetch fails, and saves nothing', async () => {
    getMyProfile.mockRejectedValue(new Error('404'));
    getMyStore.mockRejectedValue(new Error('network'));
    getMyProvider.mockRejectedValue(new Error('500'));
    productCatsGetAll.mockRejectedValue(new Error('network'));
    serviceCatsGetAll.mockRejectedValue(new Error('network'));
    const mod = await fresh();
    await expect(mod.warmSelfDataForOffline(makeQueryClient(), 'u1')).resolves.toBeUndefined();
    expect(saveOfflineJson).not.toHaveBeenCalled();
    expect(saveOfflineList).not.toHaveBeenCalled();
  });

  it('keeps warming the rest when one profile fetch fails', async () => {
    getMyStore.mockRejectedValue(Object.assign(new Error('not found'), { statusCode: 404 }));
    const mod = await fresh();
    await mod.warmSelfDataForOffline(makeQueryClient(), 'u1');
    expect(saveOfflineJson).toHaveBeenCalledWith('k-seller', { id: 'sel-1' }, 'u1');
    expect(saveOfflineJson).not.toHaveBeenCalledWith('k-store', expect.anything(), 'u1');
    expect(saveOfflineJson).toHaveBeenCalledWith('k-provider', { id: 'pro-1' }, 'u1');
  });

  it('skips a profile whose payload is empty', async () => {
    getMyProfile.mockImplementation(() => ok(null));
    const mod = await fresh();
    await mod.warmSelfDataForOffline(makeQueryClient(), 'u1');
    expect(saveOfflineJson).not.toHaveBeenCalledWith('k-seller', expect.anything(), expect.anything());
    expect(saveOfflineJson).toHaveBeenCalledWith('k-store', { id: 'sto-1' }, 'u1');
  });

  it('does not save an empty category tree', async () => {
    productCatsGetAll.mockImplementation(() => ok([]));
    const mod = await fresh();
    await mod.warmSelfDataForOffline(makeQueryClient(), 'u1');
    expect(saveOfflineList).not.toHaveBeenCalledWith('k-pcats', expect.anything(), expect.anything());
    expect(saveOfflineList).toHaveBeenCalledWith('k-scats', [{ id: 'sc1' }], 500);
  });
});

describe('user scoping and dedup', () => {
  it('drops results when the offline user changed mid-flight', async () => {
    getMyProfile.mockImplementation(async () => {
      currentOfflineUserId = 'u2';
      return { data: { data: { id: 'sel-1' } } };
    });
    const mod = await fresh();
    await mod.warmSelfDataForOffline(makeQueryClient(), 'u1');
    expect(saveOfflineJson).not.toHaveBeenCalledWith('k-seller', expect.anything(), expect.anything());
  });

  it('concurrent calls for the same user share one run', async () => {
    let resolveSeller!: (v: { data: { data: unknown } }) => void;
    getMyProfile.mockImplementation(() => new Promise((r) => { resolveSeller = r; }));
    const mod = await fresh();
    const qc = makeQueryClient();
    const a = mod.warmSelfDataForOffline(qc, 'u1');
    const b = mod.warmSelfDataForOffline(qc, 'u1');
    resolveSeller({ data: { data: { id: 'sel-1' } } });
    await Promise.all([a, b]);
    expect(getMyProfile).toHaveBeenCalledTimes(1);
  });

  it('different users each get their own run', async () => {
    const mod = await fresh();
    await mod.warmSelfDataForOffline(makeQueryClient(), 'u1');
    currentOfflineUserId = 'u2';
    await mod.warmSelfDataForOffline(makeQueryClient(), 'u2');
    expect(getMyProfile).toHaveBeenCalledTimes(2);
  });
});
