import { selectWarmupCities } from '../../src/bootstrap/cacheWarmupConfig';

describe('selectWarmupCities', () => {
  const allowed = ['غزة', 'خان يونس', 'رفح'] as const;

  it('keeps all supported cities when no override is configured', () => {
    expect(selectWarmupCities(undefined, allowed)).toEqual([...allowed]);
  });

  it('selects only allow-listed cities in canonical order and removes duplicates', () => {
    expect(selectWarmupCities('رفح, unknown, غزة, رفح', allowed)).toEqual(['غزة', 'رفح']);
  });

  it('allows an explicit empty override to disable city variants', () => {
    expect(selectWarmupCities('', allowed)).toEqual([]);
  });
});
