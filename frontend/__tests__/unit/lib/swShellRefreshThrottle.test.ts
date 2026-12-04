/**
 * Source-level guard for sw.js (classic script — see swPushPresence.test.ts).
 * Covers the throttled shell refresh and the eviction/check-vs-commit fixes.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';

const sw = readFileSync(path.resolve(__dirname, '../../../public/sw.js'), 'utf-8');
const checkStart = sw.indexOf('function shouldRefreshShellNow');
const markStart = sw.indexOf('function markShellRefreshed');
const markEnd = markStart === -1 ? -1 : sw.indexOf('\n}', markStart);

describe('sw.js shell refresh throttle', () => {
  it('locates both functions', () => {
    expect(checkStart).toBeGreaterThan(-1);
    expect(markStart).toBeGreaterThan(checkStart);
  });

  it('exposes 10-min window and 200-entry cap', () => {
    expect(sw).toMatch(/SHELL_REFRESH_MIN_GAP_MS\s*=\s*10\s*\*\s*60\s*\*\s*1000/);
    expect(sw).toMatch(/SHELL_REFRESH_MAX_TRACKED\s*=\s*200/);
  });

  it('shouldRefreshShellNow is a pure check (no .set side effect)', () => {
    const fn = sw.slice(checkStart, markStart);
    expect(fn).not.toMatch(/lastShellRefreshAt\.set/);
  });

  it('does not evict a key already present (eviction bug fix)', () => {
    expect(sw).toMatch(/if \(lastShellRefreshAt\.has\(key\)\) \{?\s*lastShellRefreshAt\.delete\(key\)/);
    expect(sw).toMatch(/else if \(lastShellRefreshAt\.size >= SHELL_REFRESH_MAX_TRACKED\)/);
  });

  it('markShellRefreshed writes the timestamp (LRU commit)', () => {
    const fn = sw.slice(markStart, markEnd);
    expect(fn).toMatch(/lastShellRefreshAt\.set\(key, Date\.now\(\)\)/);
  });

  it('bails out when throttled', () => {
    expect(sw).toMatch(/if \(!shouldRefreshShellNow\(cacheName, url\)\) return;/);
  });

  it('records the refresh only AFTER the cache write', () => {
    const navIdx = sw.indexOf('if (!shouldRefreshShellNow(cacheName, url)) return;');
    expect(navIdx).toBeGreaterThan(-1);
    // The write goes through the shared cacheVisitedDocumentShell helper;
    // the throttle mark must follow it, gated on its success result.
    const writeIdx = sw.indexOf('cacheVisitedDocumentShell(url, cache, response.clone(), cacheName)', navIdx);
    const markIdx = sw.indexOf('markShellRefreshed(cacheName, url)', navIdx);
    expect(writeIdx).toBeGreaterThan(navIdx);
    expect(markIdx).toBeGreaterThan(writeIdx);
  });
});
