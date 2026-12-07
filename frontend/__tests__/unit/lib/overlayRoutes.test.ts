import { describe, expect, it } from 'vitest';
import { isOverlayFreeRoute } from '@/lib/overlayRoutes';

describe('isOverlayFreeRoute', () => {
  it('hides promo layers on auth and onboarding routes', () => {
    for (const p of ['/login', '/register', '/forgot-password', '/reset-password', '/verify-email', '/complete-profile']) {
      expect(isOverlayFreeRoute(p)).toBe(true);
    }
  });
  it('keeps them on normal pages', () => {
    for (const p of ['/', '/search', '/ads/abc', '/login-help', null, undefined]) {
      expect(isOverlayFreeRoute(p as string | null | undefined)).toBe(false);
    }
  });
});
