import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const APP = join(__dirname, '..', '..', 'app');

function pageFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === 'api') continue;
      pageFiles(full, out);
    } else if (name === 'page.tsx') {
      out.push(full);
    }
  }
  return out;
}

// Route groups (public)/(protected)/(auth) render the single <main> in their layout.
const grouped = pageFiles(APP).filter((f) => /[\\/]\((public|protected|auth)\)[\\/]/.test(f));

describe('single main landmark per page', () => {
  it('finds grouped pages to check', () => {
    expect(grouped.length).toBeGreaterThan(30);
  });

  it.each(grouped.map((f) => [f.slice(APP.length + 1), f] as const))('%s has no nested <main>', (_name, file) => {
    expect(readFileSync(file, 'utf8')).not.toMatch(/<main[\s>]/);
  });
});
