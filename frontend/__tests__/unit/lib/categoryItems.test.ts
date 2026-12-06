/**
 * __tests__/unit/lib/categoryItems.test.ts
 */
import { describe, it, expect } from 'vitest';
import {
  iconFor,
  interleave,
  toCategoryItems,
  TYPE_LABEL,
  type Item,
} from '@/lib/categoryItems';
import {
  Car, Home, Smartphone, Sofa, Briefcase, Shirt,
  Baby, Dumbbell, Wrench, PawPrint, BookOpen,
} from 'lucide-react';

describe('categoryItems TYPE_LABEL', () => {
  it('labels all three source types in Arabic', () => {
    expect(TYPE_LABEL.ad).toBe('إعلانات');
    expect(TYPE_LABEL.product).toBe('منتجات');
    expect(TYPE_LABEL.service).toBe('خدمات');
  });
});

describe('iconFor', () => {
  it('matches whole latin tokens, not substrings', () => {
    // "car" is a rule token, but "healthcare" must NOT match it.
    expect(iconFor('healthcare', 'رعاية صحية')).toBe(Wrench);
    expect(iconFor('car', 'سيارات')).toBe(Car);
    expect(iconFor('cars', '')).toBe(Car);
  });

  it('matches compound slugs like home-goods', () => {
    expect(iconFor('home-goods', '')).toBe(Sofa);
  });

  it('matches Arabic words from the start of a word, not by containment', () => {
    // "معارض" contains "ارض" (land) but must not take the real-estate icon.
    expect(iconFor('exhibitions', 'معارض')).toBe(Wrench);
    expect(iconFor('lands', 'اراضي')).toBe(Home);
  });

  it('strips the Arabic definite article but keeps words that genuinely start with ال', () => {
    // "الكترونيات" starts with a genuine ال and must still match الكترون.
    expect(iconFor('electronics', 'الكترونيات')).toBe(Smartphone);
    // "السيارات" -> also matches after stripping ال.
    expect(iconFor('vehicles-x', 'السيارات المستعملة')).toBe(Car);
  });

  it('normalizes hamza variants and diacritics before matching', () => {
    expect(iconFor('misc', 'أثاث')).toBe(Sofa);
    expect(iconFor('misc2', 'أَثَاثٌ')).toBe(Sofa);
  });

  it.each([
    ['real-estate', 'عقارات', Home],
    ['jobs', 'وظائف', Briefcase],
    ['fashion', 'ملابس', Shirt],
    ['baby', 'اطفال', Baby],
    ['sports', 'رياضة', Dumbbell],
    ['repair', 'صيانة', Wrench],
    ['pets', 'حيوانات', PawPrint],
    ['books', 'كتب', BookOpen],
  ] as const)('maps %s to its rule icon', (slug, nameAr, icon) => {
    expect(iconFor(slug, nameAr)).toBe(icon);
  });

  it('falls back to Wrench for unmatched categories', () => {
    expect(iconFor('xyz-unknown', 'شيء آخر')).toBe(Wrench);
  });
});

describe('interleave', () => {
  const mk = (type: Item['type'], n: number, prefix = type): Item[] =>
    Array.from({ length: n }, (_, i) => ({
      id: `${prefix}-${i}`,
      nameAr: `${prefix} ${i}`,
      slug: `${prefix}-${i}`,
      type,
      href: `/${prefix}/${i}`,
    }));

  it('follows the ad-heavy pattern when all queues are full', () => {
    const out = interleave(mk('ad', 4), mk('product', 2), mk('service', 2));
    expect(out.map((i) => i.type)).toEqual([
      'ad', 'ad', 'product', 'ad', 'service', 'ad', 'product', 'service',
    ]);
  });

  it('skips empty queues and keeps cycling the pattern', () => {
    const out = interleave(mk('ad', 3), [], mk('service', 1));
    expect(out.map((i) => i.id)).toEqual(['ad-0', 'ad-1', 'ad-2', 'service-0']);
  });

  it('dedupes within a type by normalized Arabic name', () => {
    const ads = mk('ad', 2);
    ads[1]!.nameAr = '  ad 0  '; // same after trim/collapse/lowercase
    const out = interleave(ads, [], []);
    expect(out).toHaveLength(1);
  });

  it('returns an empty list when everything is empty', () => {
    expect(interleave([], [], [])).toEqual([]);
  });
});

describe('toCategoryItems', () => {
  const cats = [
    { id: '1', nameAr: 'سيارات', slug: 'cars', parentId: null, isActive: true },
    { id: '2', nameAr: 'مخفي', slug: 'hidden', parentId: null, isActive: false },
    { id: '3', nameAr: 'فرعي', slug: 'child', parentId: '1', isActive: true },
  ];

  it('keeps only root active categories', () => {
    const out = toCategoryItems('ad', cats);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ id: '1', slug: 'cars', type: 'ad' });
  });

  it('treats missing isActive as active and null/undefined input as empty', () => {
    const out = toCategoryItems('ad', [{ id: '9', nameAr: 'س', slug: 's' }]);
    expect(out).toHaveLength(1);
    expect(toCategoryItems('ad', null)).toEqual([]);
    expect(toCategoryItems('ad', undefined)).toEqual([]);
  });

  it('builds the category href for ads and the search href for products/services', () => {
    const [ad] = toCategoryItems('ad', cats);
    const [product] = toCategoryItems('product', cats);
    const [service] = toCategoryItems('service', cats);
    expect(ad!.href).toContain('cars');
    expect(product!.href).toContain('type=products');
    expect(product!.href).toContain('categoryId=1');
    expect(service!.href).toContain('type=services');
  });
});
