import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

/**
 * X1-UI: keep the <meta name="theme-color"> pair in app/layout.tsx in
 * sync with the --primary tokens in app/globals.css.
 *
 * layout.tsx's own comment states the invariant: the hex values are
 * "computed directly from the same HSL tokens in globals.css ... keep
 * these two in sync if the palette ever changes." The palette changed
 * (light: 145 38% 36%, dark: 145 42% 58%) but the meta hexes still
 * encode the previous tokens, so the browser chrome / PWA status bar
 * tints with a color that no longer exists anywhere in the app.
 */

const css = readFileSync(join(__dirname, '../../app/globals.css'), 'utf8');
const layout = readFileSync(join(__dirname, '../../app/layout.tsx'), 'utf8');

function hslToHex(h: number, s: number, l: number): string {
  s /= 100;
  l /= 100;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0, g = 0, b = 0;
  if (h < 60) { r = c; g = x; }
  else if (h < 120) { r = x; g = c; }
  else if (h < 180) { g = c; b = x; }
  else if (h < 240) { g = x; b = c; }
  else if (h < 300) { r = x; b = c; }
  else { r = c; b = x; }
  const to = (v: number) => Math.round((v + m) * 255).toString(16).padStart(2, '0');
  return `#${to(r)}${to(g)}${to(b)}`;
}

function primaryHex(block: string): string {
  const m = block.match(/--primary:\s*([\d.]+)\s+([\d.]+)%\s+([\d.]+)%/);
  if (!m) throw new Error('missing --primary token');
  return hslToHex(Number(m[1]), Number(m[2]), Number(m[3]));
}

const lightBlock = css.slice(css.indexOf(':root'), css.indexOf('.dark {'));
const darkBlock = css.slice(css.indexOf('.dark {'));

function metaThemeColor(media: 'light' | 'dark'): string | null {
  const m = layout.match(
    new RegExp(`media:\\s*'\\(prefers-color-scheme: ${media}\\)',\\s*color:\\s*'(#[0-9A-Fa-f]{6})'`),
  );
  return m ? m[1].toLowerCase() : null;
}

describe('viewport themeColor stays in sync with globals.css --primary', () => {
  it('light theme-color equals :root --primary', () => {
    expect(metaThemeColor('light')).toBe(primaryHex(lightBlock));
  });
  it('dark theme-color equals .dark --primary', () => {
    expect(metaThemeColor('dark')).toBe(primaryHex(darkBlock));
  });
});
