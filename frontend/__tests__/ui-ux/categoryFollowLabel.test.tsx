import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { CategoryFollowButton } from '@/components/categories/CategoryFollowButton';

vi.mock('@/hooks/queries/useFollows', () => ({ useFollowStatus: () => ({ data: false }) }));
vi.mock('@/hooks/mutations/useFollowMutations', () => ({ useToggleFollow: () => ({ isPending: false, mutate: vi.fn() }) }));
vi.mock('@/store/auth.store', () => ({ useAuthStore: (sel: (s: { isAuthenticated: boolean }) => unknown) => sel({ isAuthenticated: true }) }));

describe('CategoryFollowButton label', () => {
  it('includes the category name so buttons are distinguishable', () => {
    render(<CategoryFollowButton categoryId="1" categoryType="AD" name="كتب وتعليم" />);
    expect(screen.getByRole('button', { name: 'متابعة الفئة كتب وتعليم' })).toBeInTheDocument();
  });
});
