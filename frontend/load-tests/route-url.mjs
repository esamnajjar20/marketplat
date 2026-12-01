/**
 * Build a same-origin Frontend URL without relying on the WHATWG URL global.
 * k6 uses a restricted JavaScript runtime where `URL` is not globally available.
 */
export function buildFrontendRouteUrl(target, routePath) {
  const origin = String(target ?? '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^/]+$/i.test(origin)) {
    throw new Error(`TARGET must be an absolute HTTP(S) origin; received ${target}`);
  }

  if (typeof routePath !== 'string' || !routePath.startsWith('/') || routePath.startsWith('//')) {
    throw new Error(`Frontend route path must start with one slash; received ${routePath}`);
  }

  return `${origin}${routePath}`;
}
