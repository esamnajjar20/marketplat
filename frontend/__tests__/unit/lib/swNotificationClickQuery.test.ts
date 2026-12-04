/**
 * Source-level guard (sw.js is a classic script — see swPushPresence.test.ts).
 * Admin sections are tabs of one path (/admin?tab=reports): a push click must
 * only just-focus a window whose pathname AND target query params match;
 * otherwise the window has to be navigated to the target.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';

const sw = readFileSync(path.resolve(__dirname, '../../../public/sw.js'), 'utf-8');
const start = sw.indexOf("self.addEventListener('notificationclick'");
const clickHandler = sw.slice(start, start + 3500);

describe('sw.js notificationclick query-aware window matching', () => {
  it('locates the click handler', () => {
    expect(start).toBeGreaterThan(-1);
  });

  it('compares every target query param before reusing a window as-is', () => {
    expect(clickHandler).toMatch(/targetUrl\.searchParams/);
    expect(clickHandler).toMatch(/parsed\.pathname === targetPath && targetQueryMatches\(parsed\)/);
  });

  it('still navigates a same-origin window that does not match', () => {
    expect(clickHandler).toMatch(/sameOriginFallback\.navigate\(rawUrl\)/);
  });
});
