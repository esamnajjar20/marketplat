import assert from 'node:assert/strict';
import test from 'node:test';
import { buildTargetUrl } from '../url.mjs';

test('buildTargetUrl joins an HTTPS origin and root-relative route without URL global', () => {
  assert.equal(buildTargetUrl('https://marketplat.example/', '/ads/123'), 'https://marketplat.example/ads/123');
  assert.equal(buildTargetUrl('https://marketplat.example', '/search?q=phone'), 'https://marketplat.example/search?q=phone');
});

test('buildTargetUrl rejects non-HTTPS targets and unsafe/non-root-relative paths', () => {
  assert.throws(() => buildTargetUrl('http://marketplat.example', '/'), /HTTPS origin/);
  assert.throws(() => buildTargetUrl('', '/'), /HTTPS origin/);
  assert.throws(() => buildTargetUrl('https://marketplat.example', 'ads/123'), /origin-relative path/);
  assert.throws(() => buildTargetUrl('https://marketplat.example', '//evil.example/path'), /origin-relative path/);
});
