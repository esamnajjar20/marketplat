import { describe, expect, it } from 'vitest';
import { installmentRemaining } from '../installments';

describe('installmentRemaining', () => {
  it('rounds float drift so the prefilled amount never shows 0.19999999999999998', () => {
    expect(installmentRemaining(0.4, 0.2)).toBe(0.2);
    expect(installmentRemaining(1.1, 0.9)).toBe(0.2);
    expect(installmentRemaining(300.2, 100.03)).toBe(200.17);
  });

  it('returns the plain difference when it is already exact', () => {
    expect(installmentRemaining(500, 200)).toBe(300);
    expect(installmentRemaining(99.5, 0)).toBe(99.5);
  });

  it('never goes below zero when the sale was overpaid', () => {
    expect(installmentRemaining(100, 150)).toBe(0);
    expect(installmentRemaining(0, 0)).toBe(0);
  });

  it('tolerates non-numeric input like the screen does', () => {
    expect(installmentRemaining('250', '50')).toBe(200);
    expect(installmentRemaining(undefined, null)).toBe(0);
  });
});
