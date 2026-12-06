import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(__dirname, '../../app/globals.css'), 'utf8');

function hsl(block: string, name: string): [number, number, number] {
  const m = block.match(new RegExp(`--${name}:\\s*([\\d.]+)\\s+([\\d.]+)%\\s+([\\d.]+)%`));
  if (!m) throw new Error(`missing --${name}`);
  return [Number(m[1]), Number(m[2]) / 100, Number(m[3]) / 100];
}
function lum([h, s, l]: [number, number, number]) {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const c = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(0) + 0.7152 * f(8) + 0.0722 * f(4);
}
const ratio = (a: [number, number, number], b: [number, number, number]) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
const light = css.slice(css.indexOf(':root'), css.indexOf('.dark {'));
const dark = css.slice(css.indexOf('.dark {'), css.indexOf('.dark {') + 6000);

describe('category badge and success text contrast (WCAG AA 4.5:1)', () => {
  for (const [mode, block] of [['light', light], ['dark', dark]] as const) {
    for (const bg of ['cat-product', 'cat-service']) {
      it(`${bg} vs cat-foreground in ${mode}`, () => {
        expect(ratio(hsl(block, bg), hsl(block, 'cat-foreground'))).toBeGreaterThanOrEqual(4.5);
      });
    }
  }
  it('success text on success-soft in dark mode', () => {
    expect(ratio(hsl(dark, 'success'), hsl(dark, 'success-soft'))).toBeGreaterThanOrEqual(4.5);
  });
  it('success text on success-soft in light mode', () => {
    expect(ratio(hsl(light, 'success'), hsl(light, 'success-soft'))).toBeGreaterThanOrEqual(4.5);
  });
});
