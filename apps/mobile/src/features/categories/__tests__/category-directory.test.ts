import { describe, expect, it } from 'vitest';
import type { PublicCategory } from '@/features/categories/categories.api';
import {
  buildDirectory,
  categoryName,
  categoryTargets,
  findAdCategory,
  hasCategoryQuery,
  selectCategories,
  unavailableCategories,
} from '@/components/categories/category-directory';

const child = { id: 'child', slug: 'used', name: 'Used devices', nameAr: 'أَجْهِزَة مستعملة' };
const ads: PublicCategory[] = [
  {
    id: 'parent',
    slug: 'electronics',
    name: 'Electronics',
    nameAr: 'إلكترونيات',
    children: [child],
  },
];

const directory = buildDirectory(
  ads,
  [
    { id: 'item', name: 'أجهزة لوحية' },
    { id: 'inactive', name: 'أجهزة', isActive: false },
  ],
  [{ id: 'service', name: 'Repair', nameAr: 'صيانة أجهزة' }],
);

const ids = (items: { id: string }[]) => items.map((item) => item.id);

describe('category directory', () => {
  it('keeps the browse grid at root level, marks branch counts and omits inactive items', () => {
    expect(ids(selectCategories(directory.ads, '  '))).toEqual(['parent']);
    expect(directory.ads[0].childCount).toBe(1);
    expect(ids(directory.products)).toEqual(['item']);
    expect(hasCategoryQuery('ـ  ْ')).toBe(false);
  });

  it('matches Arabic across diacritics, alef, taa marbuta and word order without hiding parent context', () => {
    const matches = selectCategories(directory.ads, 'مستعمله  اجهزه');
    expect(ids(matches)).toEqual(['child']);
    expect(matches[0]).toMatchObject({ parentName: 'إلكترونيات', slug: 'electronics' });
    expect(ids(selectCategories(directory.products, 'اجهزة'))).toEqual(['item']);
    expect(ids(selectCategories(directory.services, 'اجهزة'))).toEqual(['service']);
    expect(selectCategories(directory.ads, 'أجهزة فضائية')).toEqual([]);
  });

  it('supports data names without Arabic labels and normalizes case', () => {
    expect(ids(selectCategories(directory.services, 'REPAIR'))).toEqual(['service']);
    expect(categoryName({ id: 'x', name: '', nameAr: '  ' })).toBe('تصنيف بدون اسم');
  });

  it('keeps scopes in market order and isolates each domain', () => {
    expect(categoryTargets('all')).toEqual(['ads', 'products', 'services']);
    expect(categoryTargets('products')).toEqual(['products']);
  });

  it('reports failures only for domains in the current scope', () => {
    expect(unavailableCategories('all', ['ads', 'services'])).toEqual(['ads', 'services']);
    expect(unavailableCategories('products', ['ads', 'services'])).toEqual([]);
    expect(unavailableCategories('services', ['ads', 'services'])).toEqual(['services']);
  });

  it('looks up roots and children by id or slug, using tree structure if parentId is absent', () => {
    expect(findAdCategory(ads, 'electronics')).toMatchObject({
      category: { id: 'parent' },
      parent: null,
      children: [child],
    });
    expect(findAdCategory(ads, 'child')).toMatchObject({
      category: child,
      parent: { id: 'parent' },
      children: [],
    });
    expect(findAdCategory(ads, 'used')?.parent?.id).toBe('parent');
    expect(findAdCategory(ads, 'missing')).toBeNull();
  });

  it('prefers exact ids to a different category with the same slug', () => {
    expect(
      findAdCategory(
        [...ads, { id: 'electronics', slug: 'other', name: 'Other', nameAr: 'أخرى' }],
        'electronics',
      )?.category.slug,
    ).toBe('other');
  });
});
