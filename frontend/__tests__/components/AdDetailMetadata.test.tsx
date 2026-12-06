/**
 * __tests__/components/AdDetailMetadata.test.tsx
 *
 * Batch 27 — AdDetailMetadata: title/mobile price, meta row, favorite
 * button state, badge links (status/condition/category), analytics events
 * and the seller-message button gating (own ad / signed out).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderWithProviders as render } from '@/test-support/render';
import { screen, fireEvent, cleanup } from '@testing-library/react';
import { AdDetailMetadata } from '@/components/ads/AdDetailMetadata';
import { useCategories } from '@/hooks/queries/useCategories';
import { track } from '@/lib/analytics';
import { useAuthStore } from '@/store/auth.store';
import type { Ad } from '@/types/ad.types';

vi.mock('@/hooks/queries/useCategories', () => ({
  useCategories: vi.fn(),
}));

vi.mock('@/lib/analytics', () => ({
  track: vi.fn(),
}));

vi.mock('@/components/navigation/IntentPrefetchLink', () => ({
  default: ({ children, href, onClick, 'aria-label': ariaLabel }: {
    children: React.ReactNode; href: string; onClick?: () => void; 'aria-label'?: string;
  }) => <a href={href} onClick={onClick} aria-label={ariaLabel}>{children}</a>,
}));

vi.mock('@/components/shared/SaveOfflineButton', () => ({
  SaveOfflineButton: () => <span data-testid="save-offline" />,
}));

vi.mock('@/components/ads/ShareAdButton', () => ({
  ShareAdButton: () => <span data-testid="share-ad" />,
}));

const ad: Ad = {
  id: 'ad-1234567890',
  title: 'آيفون 13 بحالة ممتازة',
  description: 'وصف',
  price: '1500',
  isNegotiable: true,
  condition: 'USED',
  city: 'غزة',
  images: ['https://cdn.example.com/a.jpg'],
  status: 'ACTIVE',
  views: 42,
  isFeatured: false,
  isPinned: false,
  userId: 'seller-1',
  sellerProfileId: 'sp-1',
  categoryId: 'cat-1',
  createdAt: new Date().toISOString(),
  category: { id: 'cat-1', name: 'Phones', nameAr: 'هواتف' },
} as unknown as Ad;

const base = {
  favorited: false,
  onFavorite: vi.fn(),
  toggleFavoritePending: false,
  now: Date.now(),
  isOwnAd: false,
  onStartConversation: vi.fn(),
  startConversationPending: false,
};

describe('AdDetailMetadata', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (useCategories as ReturnType<typeof vi.fn>).mockReturnValue({
      data: [{ id: 'cat-1', slug: 'phones' }],
    });
    useAuthStore.setState({ isAuthenticated: true });
  });
  afterEach(() => {
    cleanup();
    useAuthStore.setState({ isAuthenticated: false });
  });

  it('renders title, mobile price with the negotiable hint, city and views', () => {
    render(<AdDetailMetadata ad={ad} {...base} />);
    expect(screen.getByRole('heading', { name: 'آيفون 13 بحالة ممتازة' })).toBeInTheDocument();
    expect(screen.getByTestId('ad-mobile-price')).toHaveTextContent('قابل للتفاوض');
    expect(screen.getByText('غزة')).toBeInTheDocument();
    expect(screen.getByText(/42 مشاهدة/)).toBeInTheDocument();
  });

  it('shows the favorite button state and fires onFavorite', () => {
    const onFavorite = vi.fn();
    render(<AdDetailMetadata ad={ad} {...base} onFavorite={onFavorite} />);
    const btn = screen.getByRole('button', { name: 'إضافة إلى المفضلة' });
    expect(btn).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(btn);
    expect(onFavorite).toHaveBeenCalledTimes(1);
  });

  it('reflects the favorited state', () => {
    render(<AdDetailMetadata ad={ad} {...base} favorited />);
    expect(screen.getByRole('button', { name: 'إزالة من المفضلة' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('links the category badge by slug and tracks CATEGORY_BROWSE', () => {
    render(<AdDetailMetadata ad={ad} {...base} />);
    const catLink = screen.getByRole('link', { name: /عرض إعلانات التصنيف هواتف/ });
    expect(catLink).toHaveAttribute('href', expect.stringContaining('phones'));
    fireEvent.click(catLink);
    expect(track).toHaveBeenCalledWith('CATEGORY_BROWSE', { adId: ad.id, categoryId: 'cat-1' });
  });

  it('falls back to a search URL when the category slug is unknown', () => {
    (useCategories as ReturnType<typeof vi.fn>).mockReturnValue({ data: [] });
    render(<AdDetailMetadata ad={ad} {...base} />);
    expect(screen.getByRole('link', { name: /عرض إعلانات التصنيف/ }))
      .toHaveAttribute('href', '/search?categoryId=cat-1');
  });

  it('renders status and condition badges with tracking', () => {
    render(<AdDetailMetadata ad={ad} {...base} />);
    fireEvent.click(screen.getByRole('link', { name: /عرض الإعلانات بحالة/ }));
    expect(track).toHaveBeenCalledWith('AD_VIEW', { adId: ad.id, status: 'ACTIVE' });
    fireEvent.click(screen.getByRole('link', { name: /عرض الإعلانات حسب الحالة/ }));
    expect(track).toHaveBeenCalledWith('AD_VIEW', { adId: ad.id, condition: 'USED' });
  });

  it('shows the seller-message button for signed-in non-owners', () => {
    const onStartConversation = vi.fn();
    render(<AdDetailMetadata ad={ad} {...base} onStartConversation={onStartConversation} />);
    fireEvent.click(screen.getByRole('button', { name: 'مراسلة البائع' }));
    expect(onStartConversation).toHaveBeenCalledTimes(1);
  });

  it('hides the seller-message button for the owner', () => {
    render(<AdDetailMetadata ad={ad} {...base} isOwnAd />);
    expect(screen.queryByRole('button', { name: 'مراسلة البائع' })).not.toBeInTheDocument();
  });

  it('hides the seller-message button when signed out', () => {
    useAuthStore.setState({ isAuthenticated: false });
    render(<AdDetailMetadata ad={ad} {...base} />);
    expect(screen.queryByRole('button', { name: 'مراسلة البائع' })).not.toBeInTheDocument();
  });
});
