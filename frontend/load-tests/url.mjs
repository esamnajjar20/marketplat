/**
 * Build a URL for k6 without relying on the browser/Node URL global.
 * The workflow accepts an HTTPS origin only; route inventory entries must
 * therefore be origin-relative paths.
 */
export function buildTargetUrl(target, routePath) {
  if (typeof target !== 'string' || !/^https:\/\//i.test(target.trim())) {
    throw new TypeError('TARGET must be an absolute HTTPS origin.');
  }
  if (typeof routePath !== 'string' || !routePath.startsWith('/') || routePath.startsWith('//')) {
    throw new TypeError(`Route path must be an origin-relative path beginning with one slash: ${routePath}`);
  }

  const normalizedTarget = target.trim().replace(/\/+$/, '');
  if (!normalizedTarget) throw new TypeError('TARGET must not be empty.');
  return `${normalizedTarget}${routePath}`;
}
