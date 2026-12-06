/**
 * __tests__/components/CategoryChips.test.tsx
 *
 * Batch 27 — AdCategoryChips / ProductCategoryChips: root-level categories
 * only (no parents, no inactive), active selection from the URL filter,
 * and selection written back through useUnifiedFilters.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderWithProviders as render } from '@/test-support/render';
import { screen, fireEvent, cleanup } from '@testing-library/react';
import { AdCategoryChips } from '@/components/ads/AdCategoryChips';
import { ProductCategoryChips } from '@/components/stores/ProductCategoryChips';
import { categoriesApi } from '@/api/categories.api';
import { productCategoriesApi } from '@/api/product-categories.api';

const mockGet = vi.fn(() => '');
const mockUpdate = vi.fn();
vi.mock('@/hooks/useUnifiedFilters', () => ({
  useUnifiedFilters: () => ({ get: mockGet, update: mockUpdate }),
}));

vi.mock('@/api/categories.api', () => ({
  categoriesApi: { getAll: vi.fn() },
}));

vi.mock('@/api/product-categories.api', () => ({
  productCategoriesApi: { getAll: vi.fn() },
}));

// Keep the chips host simple: one button per category, forwarding onSelect.
vi.mock('@/components/shared/filters/CategoryFilterChips', () => ({
  CategoryFilterChips: ({ categories, activeId, onSelect, ariaLabel }: {
    categories: Array<{ id: string; name: string; nameAr?: string }>;
    activeId: string;
    onSelect: (id: string) => void;
    ariaLabel: string;
  }) => (
    <div aria-label={ariaLabel} data-active={activeId}>
      {categories.map((c) => (
        <button key={c.id} onClick={() => onSelect(c.id)}>{c.nameAr ?? c.name}</button>
      ))}
    </div>
  ),
}));

const adCategories = [
  { id: 'cat-1', name: 'Phones', nameAr: 'هواتف', parentId: null, isActive: true },
  { id: 'cat-2', name: 'Cars', nameAr: 'سيارات', parentId: null, isActive: true },
  { id: 'cat-3', name: 'Child', nameAr: 'فرعي', parentId: 'cat-1', isActive: true },
  { id: 'cat-4', name: 'Hidden', nameAr: 'مخفي', parentId: null, isActive: false },
];

describe('AdCategoryChips', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGet.mockReturnValue('');
    (categoriesApi.getAll as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: { data: adCategories },
    });
  });
  afterEach(() => cleanup());

  it('shows only active root categories', async () => {
    render(<AdCategoryChips />);
    expect(await screen.findByText('هواتف')).toBeInTheDocument();
    expect(screen.getByText('سيارات')).toBeInTheDocument();
    expect(screen.queryByText('فرعي')).not.toBeInTheDocument();
    expect(screen.queryByText('مخفي')).not.toBeInTheDocument();
  });

  it('writes the selection to the URL filter with replace mode', async () => {
    render(<AdCategoryChips />);
    fireEvent.click(await screen.findByText('سيارات'));
    expect(mockUpdate).toHaveBeenCalledWith('categoryId', 'cat-2', { mode: 'replace' });
  });

  it('reflects the active filter from the URL', async () => {
    mockGet.mockReturnValue('cat-1');
    render(<AdCategoryChips />);
    const region = await screen.findByLabelText('تصنيفات الإعلانات');
    expect(region).toHaveAttribute('data-active', 'cat-1');
  });
});

describe('ProductCategoryChips', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGet.mockReturnValue('');
    (productCategoriesApi.getAll as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: { data: adCategories },
    });
  });
  afterEach(() => cleanup());

  it('shows only active root categories and selects via the filter', async () => {
    render(<ProductCategoryChips />);
    expect(await screen.findByText('هواتف')).toBeInTheDocument();
    expect(screen.queryByText('فرعي')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('هواتف'));
    expect(mockUpdate).toHaveBeenCalledWith('categoryId', 'cat-1', { mode: 'replace' });
  });
});
