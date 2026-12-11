import { beforeEach, describe, expect, it, vi } from 'vitest';

const getSetting = vi.hoisted(() => vi.fn());
vi.mock('@/api/admin.api', () => ({
  adminApi: { getDeveloperToolsSetting: getSetting },
}));

import {
  __resetAdminDeveloperToolsSettingForTests,
  loadAdminDeveloperToolsSetting,
  publishAdminDeveloperToolsSetting,
} from '@/lib/adminDeveloperToolsSetting';
import { useAuthStore } from '@/store/auth.store';

const setting = { enabled: true, updatedAt: null, backendDevelopmentMode: false };

function setAdminSession(role: string | null) {
  useAuthStore.setState({
    isHydrated: true,
    isAuthResolving: false,
    isAuthenticated: role !== null,
    user: role ? ({ id: 'u1', role } as never) : null,
  });
}

beforeEach(() => {
  __resetAdminDeveloperToolsSettingForTests();
  getSetting.mockReset();
  getSetting.mockResolvedValue({ data: { data: setting } });
  setAdminSession('ADMIN');
});

describe('admin developer-tools setting cache', () => {
  it('coalesces simultaneous readers and reuses the cached snapshot', async () => {
    const [first, second] = await Promise.all([
      loadAdminDeveloperToolsSetting(),
      loadAdminDeveloperToolsSetting(),
    ]);
    const third = await loadAdminDeveloperToolsSetting();

    expect(first.value.enabled).toBe(true);
    expect(second.value.enabled).toBe(true);
    expect(third.stale).toBe(false);
    expect(getSetting).toHaveBeenCalledTimes(1);
  });

  it('keeps the last known value if a later refresh fails', async () => {
    await loadAdminDeveloperToolsSetting();
    getSetting.mockRejectedValueOnce(new Error('temporary server error'));
    vi.setSystemTime(Date.now() + 15 * 60_000 + 1);
    const refreshed = await loadAdminDeveloperToolsSetting();

    expect(refreshed.value.enabled).toBe(true);
    expect(refreshed.stale).toBe(true);
    expect(getSetting).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it('never calls the admin endpoint for non-admin sessions', async () => {
    setAdminSession('USER');
    const result = await loadAdminDeveloperToolsSetting();
    expect(result.value.enabled).toBe(false);
    expect(getSetting).not.toHaveBeenCalled();

    setAdminSession(null);
    const signedOut = await loadAdminDeveloperToolsSetting();
    expect(signedOut.value.enabled).toBe(false);
    expect(getSetting).not.toHaveBeenCalled();
  });

  it('serves the sessionStorage snapshot without a network call', async () => {
    await loadAdminDeveloperToolsSetting();
    expect(getSetting).toHaveBeenCalledTimes(1);
    // Simulate a fresh chunk mount (in-memory cache gone, tab session alive).
    __resetAdminDeveloperToolsSettingForTests();
    // Re-seed storage the way a successful load would have left it.
    sessionStorage.setItem(
      'marketplat:admin-developer-tools-setting:v1',
      JSON.stringify({ value: setting, fetchedAt: Date.now() }),
    );
    const result = await loadAdminDeveloperToolsSetting();
    expect(result.value.enabled).toBe(true);
    expect(result.stale).toBe(false);
    expect(getSetting).toHaveBeenCalledTimes(1);
  });

  it('publishes a successful setting change to other consumers', () => {
    const changed = vi.fn();
    window.addEventListener('developer-tools-setting-changed', changed);

    publishAdminDeveloperToolsSetting({ ...setting, enabled: false });

    expect(changed).toHaveBeenCalledTimes(1);
    expect((changed.mock.calls[0]?.[0] as CustomEvent).detail).toEqual({ enabled: false });
    window.removeEventListener('developer-tools-setting-changed', changed);
  });
});
