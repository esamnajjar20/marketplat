/**
 * every API file in this project is a thin wrapper
 * around apiClient with effectively no branching logic, but their own
 * code comments document REAL historical bugs of exactly the class
 * this file guards against:
 *
 *   - getMyAds called '/ads/my' instead of '/ads/me' ()
 *   - getBySlug called '/categories/:slug' instead of
 *     '/categories/slug/:slug' ()
 *   - updateReportStatus called PATCH /admin/reports/:id instead of
 *     PATCH /reports/:id/status ()
 *   - ReportStatus used 'REVIEWED' instead of the real enum 'RESOLVED'
 *     ()
 *
 * None of these would be caught by a type checker (string literals and
 * URL paths are both just strings) — only a test that asserts the
 * actual call shape catches a typo like this before it reaches
 * production. This file is intentionally broad rather than deep: one
 * assertion per endpoint, covering every exported method across the
 * thin-wrapper API files not already covered by client.test.ts
 * (auth/refresh) or ads.api.test.ts (the FormData-heavy methods).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { apiClient } from '@/api/client';
import { authApi } from '@/api/auth.api';
import { usersApi } from '@/api/users.api';
import { favoritesApi } from '@/api/favorites.api';
import { reportsApi } from '@/api/reports.api';
import { categoriesApi } from '@/api/categories.api';
import { adminApi } from '@/api/admin.api';

vi.mock('@/api/client', () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

beforeEach(() => {
  vi.clearAllMocks();
  for (const method of ['get', 'post', 'patch', 'delete'] as const) {
    (apiClient[method] as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { success: true, data: null } });
  }
});

describe('authApi', () => {
  it('login → POST /auth/login', async () => {
    await authApi.login({ email: 'a@b.com', password: 'pw' });
    expect(apiClient.post).toHaveBeenCalledWith('/auth/login', { email: 'a@b.com', password: 'pw' });
  });

  it('register → POST /auth/register', async () => {
    const payload = { name: 'A', email: 'a@b.com', password: 'pw' };
    await authApi.register(payload as any);
    expect(apiClient.post).toHaveBeenCalledWith('/auth/register', payload);
  });

  it('logout → POST /auth/logout', async () => {
    await authApi.logout();
    expect(apiClient.post).toHaveBeenCalledWith('/auth/logout');
  });

  it('logoutAll → POST /auth/logout-all (not /auth/logoutAll)', async () => {
    await authApi.logoutAll();
    expect(apiClient.post).toHaveBeenCalledWith('/auth/logout-all');
  });

  it('getSessions → GET /auth/sessions', async () => {
    await authApi.getSessions();
    expect(apiClient.get).toHaveBeenCalledWith('/auth/sessions');
  });

  it('revokeSession → DELETE /auth/sessions/:id', async () => {
    await authApi.revokeSession('session-1');
    expect(apiClient.delete).toHaveBeenCalledWith('/auth/sessions/session-1');
  });

  it('forgotPassword → POST /auth/forgot-password', async () => {
    await authApi.forgotPassword({ email: 'a@b.com' });
    expect(apiClient.post).toHaveBeenCalledWith('/auth/forgot-password', { email: 'a@b.com' });
  });

  it('resetPassword → POST /auth/reset-password', async () => {
    await authApi.resetPassword({ token: 't', newPassword: 'pw' });
    expect(apiClient.post).toHaveBeenCalledWith('/auth/reset-password', { token: 't', newPassword: 'pw' });
  });
});

describe('usersApi', () => {
  it('getMe → GET /users/me', async () => {
    await usersApi.getMe();
    expect(apiClient.get).toHaveBeenCalledWith('/users/me');
  });

  it('updateMe → PATCH /users/me', async () => {
    await usersApi.updateMe({ name: 'New Name' });
    expect(apiClient.patch).toHaveBeenCalledWith('/users/me', { name: 'New Name' });
  });

  it('deleteMe → POST /users/me/delete-confirmed with password re-auth', async () => {
    await usersApi.deleteMe('current-password');
    expect(apiClient.post).toHaveBeenCalledWith('/users/me/delete-confirmed', { currentPassword: 'current-password' });
  });

  it('changePassword → POST /users/me/password', async () => {
    await usersApi.changePassword({ currentPassword: 'old', newPassword: 'new' });
    expect(apiClient.post).toHaveBeenCalledWith('/users/me/password', { currentPassword: 'old', newPassword: 'new' });
  });

  it('updateNotificationPreferences → PATCH /users/me/notifications', async () => {
    await usersApi.updateNotificationPreferences({ promotions: true });
    expect(apiClient.patch).toHaveBeenCalledWith('/users/me/notifications', { promotions: true });
  });

  it('getById → GET /users/:id', async () => {
    await usersApi.getById('user-1');
    expect(apiClient.get).toHaveBeenCalledWith('/users/user-1', undefined);
  });

  it('getUserAds → GET /users/:id/ads', async () => {
    await usersApi.getUserAds('user-1', { page: 2 });
    expect((apiClient.get as ReturnType<typeof vi.fn>).mock.calls[0][1].params.toString()).toBe('page=2');
  });

  it('uploadAvatar → POST /users/me/avatar with field name "image" (singular — matches backend multer config)', async () => {
    const file = new File(['bytes'], 'avatar.jpg', { type: 'image/jpeg' });
    await usersApi.uploadAvatar(file);

    // Let Axios set the multipart boundary; manually forcing Content-Type
    // omits the boundary and breaks multipart parsing on the backend.
    expect(apiClient.post).toHaveBeenCalledWith('/users/me/avatar', expect.any(FormData));
    const form = (apiClient.post as ReturnType<typeof vi.fn>).mock.calls[0][1] as FormData;
    expect(form.get('image')).toBeInstanceOf(File);
    expect(form.has('images')).toBe(false);
  });
});

describe('favoritesApi', () => {
  it('getAll → GET /favorites', async () => {
    await favoritesApi.getAll({ page: 1 });
    expect((apiClient.get as ReturnType<typeof vi.fn>).mock.calls[0][1].params.toString()).toBe('page=1');
  });

  it('toggle → POST /favorites/:adId', async () => {
    await favoritesApi.toggle('ad-1');
    expect(apiClient.post).toHaveBeenCalledWith('/favorites/ad-1');
  });

  // UX-FIX (frontend audit P2-03): guards the same class of URL-typo
  // bug this file exists to catch — GET /favorites/:adId/check, not
  // /favorites/:adId or /favorites/check/:adId.
  it('check → GET /favorites/:adId/check', async () => {
    await favoritesApi.check('ad-1');
    expect(apiClient.get).toHaveBeenCalledWith('/favorites/ad-1/check');
  });

  // FEAT-FAVORITE-POLYMORPHIC PR3: the generic entity routes actually
  // implemented by PR2 — plural lowercase URL segment
  // (products/stores/services), singular lowercase `type` query value
  // (product/store/service). Guards against the segment/query-value
  // casing being swapped or a route being typo'd for one entity type
  // but not the others.
  it.each([
    ['PRODUCT', 'products', 'product'],
    ['STORE', 'stores', 'store'],
    ['SERVICE_LISTING', 'services', 'service'],
  ] as const)('%s → segment /favorites/%s, query type=%s', async (kind, segment, queryType) => {
    vi.clearAllMocks();
    (apiClient.post as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { success: true, data: null } });
    (apiClient.get as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { success: true, data: null } });

    await favoritesApi.toggleEntity(kind, 'entity-1');
    expect(apiClient.post).toHaveBeenCalledWith(`/favorites/${segment}/entity-1`);

    await favoritesApi.checkEntity(kind, 'entity-1');
    expect(apiClient.get).toHaveBeenCalledWith(`/favorites/${segment}/entity-1/check`);

    await favoritesApi.getAllByType(kind, { page: 1 });
    // getAllByType hits the single GET /favorites endpoint with
    // buildFilterParams (URLSearchParams) carrying page + type.
    const getCalls = (apiClient.get as ReturnType<typeof vi.fn>).mock.calls;
    const [listUrl, listConfig] = getCalls[getCalls.length - 1] as [string, { params: URLSearchParams }];
    expect(listUrl).toBe('/favorites');
    expect(listConfig.params.toString()).toBe(`page=1&type=${queryType}`);
  });
});

describe('reportsApi', () => {
  it('reportAd → POST /reports/ads/:adId', async () => {
    await reportsApi.reportAd('ad-1', { reason: 'SCAM' as any });
    expect(apiClient.post).toHaveBeenCalledWith('/reports/ads/ad-1', { reason: 'SCAM' });
  });
});

describe('categoriesApi', () => {
  it('getAll → GET /categories', async () => {
    await categoriesApi.getAll();
    expect(apiClient.get).toHaveBeenCalledWith('/categories', undefined);
  });

  it('getBySlug → GET /categories/slug/:slug (NOT /categories/:slug — historical bug FIX C-07)', async () => {
    await categoriesApi.getBySlug('electronics');
    expect(apiClient.get).toHaveBeenCalledWith('/categories/slug/electronics', undefined);
  });

  // L-7 (audit fix): 'getById → GET /categories/:id' test removed along
  // with categoriesApi.getById itself — see categories.api.ts's comment.
  // Zero callers anywhere in the app; the backend route stays, this was
  // just the unused frontend wrapper and its test.

  it('create → POST /categories', async () => {
    const payload = { name: 'Electronics', nameAr: 'إلكترونيات', slug: 'electronics' };
    await categoriesApi.create(payload);
    expect(apiClient.post).toHaveBeenCalledWith('/categories', payload);
  });

  it('update → PATCH /categories/:id', async () => {
    await categoriesApi.update('cat-1', { name: 'New Name' });
    expect(apiClient.patch).toHaveBeenCalledWith('/categories/cat-1', { name: 'New Name' });
  });

  it('delete → DELETE /categories/:id', async () => {
    await categoriesApi.delete('cat-1');
    expect(apiClient.delete).toHaveBeenCalledWith('/categories/cat-1');
  });
});

describe('adminApi', () => {
  it('getStats → GET /admin/stats', async () => {
    await adminApi.getStats();
    expect(apiClient.get).toHaveBeenCalledWith('/admin/stats', undefined);
  });

  it('getAds → GET /admin/ads', async () => {
    await adminApi.getAds({ page: 1 } as any);
    expect((apiClient.get as ReturnType<typeof vi.fn>).mock.calls[0][1].params.toString()).toBe('page=1');
  });

  it('setFeatured → PATCH /admin/ads/:id/featured', async () => {
    await adminApi.setFeatured('ad-1', { isFeatured: true });
    expect(apiClient.patch).toHaveBeenCalledWith('/admin/ads/ad-1/featured', { isFeatured: true });
  });

  it('setPinned → PATCH /admin/ads/:id/pinned', async () => {
    await adminApi.setPinned('ad-1', { isPinned: true });
    expect(apiClient.patch).toHaveBeenCalledWith('/admin/ads/ad-1/pinned', { isPinned: true });
  });

  it('forceDeleteAd → DELETE /admin/ads/:id', async () => {
    await adminApi.forceDeleteAd('ad-1');
    expect(apiClient.delete).toHaveBeenCalledWith('/admin/ads/ad-1');
  });

  it('getUsers → GET /admin/users', async () => {
    await adminApi.getUsers({ page: 1 } as any);
    expect((apiClient.get as ReturnType<typeof vi.fn>).mock.calls[0][1].params.toString()).toBe('page=1');
  });

  it('toggleUserActive → PATCH /admin/users/:id/active', async () => {
    await adminApi.toggleUserActive('user-1', { isActive: false });
    expect(apiClient.patch).toHaveBeenCalledWith('/admin/users/user-1/active', { isActive: false });
  });

  it('changeRole → PATCH /admin/users/:id/role', async () => {
    await adminApi.changeRole('user-1', 'ADMIN');
    expect(apiClient.patch).toHaveBeenCalledWith('/admin/users/user-1/role', { role: 'ADMIN' });
  });

  // Gap #20 (admin permission tiers): MODERATOR added as a valid
  // AssignableRole alongside USER/ADMIN.
  it('changeRole accepts MODERATOR as a valid role (Gap #20)', async () => {
    await adminApi.changeRole('user-1', 'MODERATOR');
    expect(apiClient.patch).toHaveBeenCalledWith('/admin/users/user-1/role', { role: 'MODERATOR' });
  });

  it('getReports → GET /reports (NOT /admin/reports)', async () => {
    await adminApi.getReports({ status: 'PENDING' as any });
    // Params go through buildFilterParams → URLSearchParams.
    expect(apiClient.get).toHaveBeenCalledWith('/reports', { params: expect.any(URLSearchParams) });
    const config = vi.mocked(apiClient.get).mock.calls[0][1] as { params: URLSearchParams };
    expect(config.params.get('status')).toBe('PENDING');
  });

  it('getReportById → GET /reports/:id', async () => {
    await adminApi.getReportById('report-1');
    expect(apiClient.get).toHaveBeenCalledWith('/reports/report-1', undefined);
  });

  it('updateReportStatus → PATCH /reports/:id/status (NOT PATCH /admin/reports/:id — historical bug FIX C-08)', async () => {
    await adminApi.updateReportStatus('report-1', 'RESOLVED');
    expect(apiClient.patch).toHaveBeenCalledWith('/reports/report-1/status', { status: 'RESOLVED' });
  });

  it('updateReportStatus accepts the real backend enum value "RESOLVED" (NOT "REVIEWED" — historical bug FIX T-03)', async () => {
    await adminApi.updateReportStatus('report-1', 'DISMISSED');
    expect(apiClient.patch).toHaveBeenCalledWith('/reports/report-1/status', { status: 'DISMISSED' });
  });
});
