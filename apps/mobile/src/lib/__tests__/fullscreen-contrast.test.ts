import { describe, expect, it } from 'vitest';
import { colors, darkColors } from '../../theme/tokens';

/**
 * عارض القصص يعرض النصوص فوق fullscreenBackdrop (شبه أسود) في كلا المظهرين،
 * لذا يجب أن تبقى ألوان النصوص المستخدمة هناك مقروءة عليه دائمًا (WCAG AA 4.5:1).
 */

function channel(c: number): number {
  const v = c / 255;
  return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function luminance(hex: string): number {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** يركّب لونًا بشفافية فوق خلفية سوداء ويعيد ست عشريات. */
function overBlack(rgba: string): string {
  const m = rgba.match(/rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)/);
  if (!m) throw new Error(`صيغة لون غير متوقعة: ${rgba}`);
  const a = Number(m[4]);
  const blend = (c: number) => Math.round(a * c);
  const hex = (n: number) => n.toString(16).padStart(2, '0');
  return `#${hex(blend(Number(m[1])))}${hex(blend(Number(m[2])))}${hex(blend(Number(m[3])))}`;
}

function contrastRatio(fg: string, bg: string): number {
  const l1 = luminance(fg);
  const l2 = luminance(bg);
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

describe('تباين نصوص عارض القصص فوق الخلفية الداكنة الثابتة', () => {
  it.each([
    ['فاتح', colors],
    ['داكن', darkColors],
  ] as const)('%s: نص الخطأ ونصوص الإجراءات مقروءة (≥ 4.5:1)', (_label, palette) => {
    const backdrop = overBlack(palette.fullscreenBackdrop);
    expect(contrastRatio(palette.fullscreenDangerText, backdrop)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(palette.white, backdrop)).toBeGreaterThanOrEqual(4.5);
  });
});
