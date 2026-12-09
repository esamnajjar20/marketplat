import { describe, expect, it } from 'vitest';
import { buildHomeListRows, homeRowKey, HOME_GRID_COLUMNS, type HomeListRow } from '../homeListRows';
import type { AdListItem } from '@/features/ads/ads.api';

function ad(id: string): AdListItem {
  return { id } as unknown as AdListItem;
}

function types(rows: HomeListRow[]): string[] {
  return rows.map((row) => row.type);
}

describe('buildHomeListRows', () => {
  it('keeps static rows and drops recentlyViewed when there is no history', () => {
    expect(types(buildHomeListRows([], false))).toEqual(['header', 'adsHeader', 'footer', 'sections']);
    expect(types(buildHomeListRows([], true))).toEqual(['header', 'recentlyViewed', 'adsHeader', 'footer', 'sections']);
  });

  it('replaces the adsCarousel marker with grid rows of two ads in order', () => {
    const ads = [ad('a'), ad('b'), ad('c'), ad('d'), ad('e')];
    const rows = buildHomeListRows(ads, false);
    expect(types(rows)).toEqual(['header', 'adsHeader', 'adsRow', 'adsRow', 'adsRow', 'footer', 'sections']);
    const gridRows = rows.filter((row) => row.type === 'adsRow');
    expect(gridRows.map((row) => (row.type === 'adsRow' ? row.pair.map((item) => item.id) : []))).toEqual([
      ['a', 'b'],
      ['c', 'd'],
      ['e'],
    ]);
    expect(gridRows.every((row) => row.type === 'adsRow' && row.pair.length <= HOME_GRID_COLUMNS)).toBe(true);
  });

  it('keeps footer and sections after the grid rows', () => {
    const rows = buildHomeListRows([ad('a')], true);
    expect(rows[rows.length - 2]?.type).toBe('footer');
    expect(rows[rows.length - 1]?.type).toBe('sections');
  });
});

describe('homeRowKey', () => {
  it('keys grid rows by their first ad and static rows by type', () => {
    expect(homeRowKey({ type: 'adsRow', pair: [ad('x'), ad('y')] })).toBe('adsRow-x');
    expect(homeRowKey({ type: 'footer' })).toBe('footer');
    const rows = buildHomeListRows([ad('a'), ad('b'), ad('c')], false);
    expect(new Set(rows.map(homeRowKey)).size).toBe(rows.length);
  });
});
