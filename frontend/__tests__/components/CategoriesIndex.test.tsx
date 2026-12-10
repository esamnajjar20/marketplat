/**
 * __tests__/components/CategoriesIndex.test.tsx
 *
 * Covers CATEGORIES-A11Y-01: the per-category follow button used to be
 * a <button> nested inside the category <a> (invalid nested
 * interactive). It must now be a sibling of the link, not a child.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { CategoriesIndex } from '@/components/categories/CategoriesIndex';
import { useCategoryItems } from '@/hooks/queries/useCategoryItems';
import { useAuthStore } from '@/store/auth.store';
import { useFollowStatus } from '@/hooks/queries/useFollows';
import { useToggleFollow } from '@/hooks/mutations/useFollowMutations';

vi.mock('@/hooks/queries/useCategoryItems', () => ({
  useCategoryItems: vi.fn(),
}));

vi.mock('@/store/auth.store', () => ({
  useAuthStore: vi.fn(),
}));

vi.mock('@/hooks/queries/useFollows', () => ({
  useFollowStatus: vi.fn(() => ({ data: false })),
}));

vi.mock('@/hooks/mutations/useFollowMutations', () => ({
  useToggleFollow: vi.fn(() => ({ mutate: vi.fn(), isPending: false })),
}));

const ITEM = {
  id: 'cat-1',
  slug: 'phones',
  nameAr: 'جوالات',
  type: 'ad' as const,
  href: '/categories/phones',
};

describe('CategoriesIndex', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useCategoryItems).mockReturnValue({
      items: [ITEM],
      byType: { ad: [ITEM], product: [], service: [] },
      isLoading: false,
    } as never);
    // Authenticated so CategoryFollowButton renders.
    vi.mocked(useAuthStore).mockImplementation((selector: (s: unknown) => unknown) =>
      selector({ isAuthenticated: true }) as never,
    );
  });

  it('renders the follow button as a sibling of the category link, not nested inside it', () => {
    render(<CategoriesIndex />);
    const link = screen.getByRole('link', { name: /جوالات/ });
    const follow = screen.getByRole('button', { name: /متابعة الفئة جوالات/ });
    expect(link.contains(follow)).toBe(false);
  });
});
