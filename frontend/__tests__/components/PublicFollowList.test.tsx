/**
 * Unit tests for the public follow lists and pagination.
 * Place under: frontend/__tests__/components/PublicFollowList.test.tsx
 * Run: npx vitest run __tests__/components/PublicFollowList.test.tsx
 */

import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('@/components/navigation/IntentPrefetchLink', () => ({
  default: ({ children, href, ...rest }: any) => <a href={href} {...rest}>{children}</a>,
}));
vi.mock('@/components/shared/ui/SafeImage', () => ({
  SafeImage: ({ alt }: any) => <span data-testid="avatar" aria-label={alt} />,
}));
vi.mock('@/components/follows/FollowActionButton', () => ({
  FollowActionButton: ({ targetType, targetId }: any) => (
    <button data-testid={`follow-${targetType}-${targetId}`}>متابعة</button>
  ),
}));

import { PublicFollowersList, PublicFollowingList, PublicFollowPagination } from '@/components/follows/PublicFollowList';

describe('PublicFollowersList', () => {
  it('renders the empty state', () => {
    render(<PublicFollowersList items={[]} empty="لا يوجد متابعون بعد" />);
    expect(screen.getByText('لا يوجد متابعون بعد')).toBeInTheDocument();
  });

  it('links each follower to their profile with name and city', () => {
    render(
      <PublicFollowersList
        items={[
          { id: 'u1', name: 'أحمد', city: 'غزة', avatarUrl: null } as any,
          { id: 'u2', name: 'سارة', city: '', avatarUrl: null } as any,
        ]}
        empty="فارغ"
      />,
    );
    expect(screen.getByRole('link', { name: /أحمد/ })).toHaveAttribute('href', '/profile/u1');
    expect(screen.getByText('غزة')).toBeInTheDocument();
    expect(screen.getByText('مستخدم في Marketplat')).toBeInTheDocument();
    expect(screen.getByTestId('follow-USER-u1')).toBeInTheDocument();
  });
});

describe('PublicFollowingList', () => {
  it('renders the empty state', () => {
    render(<PublicFollowingList items={[]} empty="لا يتابع أحدًا" />);
    expect(screen.getByText('لا يتابع أحدًا')).toBeInTheDocument();
  });

  it('renders a USER target with a profile link', () => {
    render(
      <PublicFollowingList
        items={[{ id: 'f1', targetType: 'USER', target: { id: 'u9', name: 'محمد', city: null, avatarUrl: null } as any }]}
        empty="فارغ"
      />,
    );
    expect(screen.getByRole('link', { name: /محمد/ })).toHaveAttribute('href', '/profile/u9');
    expect(screen.getByText('حساب مستخدم')).toBeInTheDocument();
  });

  it('renders a STORE target with a store link and logo', () => {
    render(
      <PublicFollowingList
        items={[{ id: 'f2', targetType: 'STORE', target: { id: 's1', name: 'متجر النور', city: 'رفح', logoUrl: 'logo.png' } as any }]}
        empty="فارغ"
      />,
    );
    expect(screen.getByRole('link', { name: /متجر النور/ })).toHaveAttribute('href', '/stores/s1');
    expect(screen.getByTestId('follow-STORE-s1')).toBeInTheDocument();
  });

  it('renders an AD category target linking to /categories/<slug>', () => {
    render(
      <PublicFollowingList
        items={[{ id: 'f3', targetType: 'CATEGORY', target: { id: 'c1', categoryType: 'AD', slug: 'cars', name: 'Cars', nameAr: 'سيارات' } as any }]}
        empty="فارغ"
      />,
    );
    expect(screen.getByRole('link', { name: /سيارات/ })).toHaveAttribute('href', '/categories/cars');
    expect(screen.getByText('فئة الإعلانات')).toBeInTheDocument();
    expect(screen.getByTestId('follow-CATEGORY-AD:c1')).toBeInTheDocument();
  });

  it('renders PRODUCT/SERVICE category targets as search links', () => {
    render(
      <PublicFollowingList
        items={[
          { id: 'f4', targetType: 'CATEGORY', target: { id: 'p1', categoryType: 'PRODUCT', slug: 'x', name: 'Tools', nameAr: '' } as any },
          { id: 'f5', targetType: 'CATEGORY', target: { id: 'v1', categoryType: 'SERVICE', slug: 'y', name: 'Fix', nameAr: '' } as any },
        ]}
        empty="فارغ"
      />,
    );
    expect(screen.getByRole('link', { name: /Tools/ })).toHaveAttribute('href', '/search?type=products&categoryId=p1');
    expect(screen.getByRole('link', { name: /Fix/ })).toHaveAttribute('href', '/search?type=services&categoryId=v1');
  });

  it('skips items whose target is missing', () => {
    render(
      <PublicFollowingList
        items={[{ id: 'f6', targetType: 'USER', target: null }]}
        empty="فارغ"
      />,
    );
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
});

describe('PublicFollowPagination', () => {
  const meta = (over: object) => ({ totalPages: 5, hasNextPage: true, ...over } as any);

  it('renders nothing for a single page', () => {
    const { container } = render(<PublicFollowPagination meta={meta({ totalPages: 1 })} page={1} basePath="/u/1/followers" />);
    expect(container).toBeEmptyDOMElement();
  });

  it('disables السابق on the first page and links التالي', () => {
    render(<PublicFollowPagination meta={meta({})} page={1} basePath="/u/1/followers" />);
    expect(screen.getByText('صفحة 1 من 5')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /السابق/ })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /التالي/ })).toHaveAttribute('href', '/u/1/followers?page=2');
  });

  it('links both directions on a middle page', () => {
    render(<PublicFollowPagination meta={meta({})} page={3} basePath="/u/1/followers" />);
    expect(screen.getByRole('link', { name: /السابق/ })).toHaveAttribute('href', '/u/1/followers?page=2');
    expect(screen.getByRole('link', { name: /التالي/ })).toHaveAttribute('href', '/u/1/followers?page=4');
  });

  it('disables التالي when there is no next page', () => {
    render(<PublicFollowPagination meta={meta({ hasNextPage: false })} page={5} basePath="/u/1/followers" />);
    expect(screen.queryByRole('link', { name: /التالي/ })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /السابق/ })).toHaveAttribute('href', '/u/1/followers?page=4');
  });
});
