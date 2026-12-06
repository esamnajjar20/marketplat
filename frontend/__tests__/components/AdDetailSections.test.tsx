/**
 * __tests__/components/AdDetailSections.test.tsx
 *
 * Batch 26 — ad detail page sections:
 *  - AdDetailDescription: description fallback text, mobile-only lazy
 *    SellerCard, report action
 *  - AdDetailStickyCta: hidden for own ads, SOLD state, messaging loading
 *  - PublishedSuccessBanner: appears only with ?published=1 and cleans the
 *    query param so it does not reappear on back navigation
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderWithProviders as render } from '@/test-support/render';
import { screen, fireEvent, cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';
import { AdDetailDescription } from '@/components/ads/AdDetailDescription';
import { AdDetailStickyCta } from '@/components/ads/AdDetailStickyCta';
import { PublishedSuccessBanner } from '@/components/ads/PublishedSuccessBanner';
import { writeClientUrl } from '@/lib/urlWithParams';
import type { Ad } from '@/types/ad.types';

vi.mock('@/components/ads/SellerCard', () => ({
  SellerCard: ({ adId }: { adId: string }) => <div data-testid="seller-card">{adId}</div>,
}));

vi.mock('@/components/ads/ReportAdButton', () => ({
  ReportAdButton: ({ adId }: { adId: string }) => <button data-testid="report-ad">{adId}</button>,
}));

vi.mock('@/components/navigation/IntentPrefetchLink', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a>,
}));

vi.mock('@/components/shared/feedback/SuccessCard', () => ({
  SuccessCard: ({ title, description, primaryAction, secondaryAction }: {
    title: string; description: string; primaryAction: React.ReactNode; secondaryAction: React.ReactNode;
  }) => (
    <div data-testid="success-card">
      <h2>{title}</h2>
      <p>{description}</p>
      {primaryAction}
      {secondaryAction}
    </div>
  ),
}));

vi.mock('@/lib/urlWithParams', () => ({
  writeClientUrl: vi.fn(),
}));

let mockSearchParams = new URLSearchParams();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/my-ads',
  useSearchParams: () => mockSearchParams,
}));

const ad: Ad = {
  id: 'ad-1',
  title: 'دراجة للبيع',
  description: '  دراجة بحالة ممتازة  ',
  price: '300',
  isNegotiable: false,
  condition: 'USED',
  city: 'غزة',
  images: [],
  status: 'ACTIVE',
  views: 5,
  isFeatured: false,
  isPinned: false,
  userId: 'seller-1',
  sellerProfileId: 'sp-1',
  categoryId: 'cat-1',
  createdAt: new Date().toISOString(),
  user: { id: 'seller-1', name: 'أبو أحمد' },
} as unknown as Ad;

describe('AdDetailDescription', () => {
  afterEach(() => cleanup());

  it('renders the trimmed description', () => {
    render(<AdDetailDescription ad={ad} />);
    expect(screen.getByText('دراجة بحالة ممتازة')).toBeInTheDocument();
  });

  it('falls back to placeholder text when the description is empty', () => {
    render(<AdDetailDescription ad={{ ...ad, description: '   ' }} />);
    expect(screen.getByText('لا توجد تفاصيل إضافية لهذا الإعلان.')).toBeInTheDocument();
  });

  it('renders the mobile seller card and the report action', async () => {
    render(<AdDetailDescription ad={ad} />);
    expect(await screen.findByTestId('seller-card')).toHaveTextContent('ad-1');
    expect(screen.getByTestId('report-ad')).toHaveTextContent('ad-1');
  });
});

describe('AdDetailStickyCta', () => {
  afterEach(() => cleanup());

  const base = {
    transitionClass: 't',
    hiddenClass: '',
    onMessageClick: vi.fn(),
    isMessaging: false,
  };

  it('renders nothing for the owner', () => {
    const { container } = render(<AdDetailStickyCta ad={ad} isOwnAd {...base} />);
    expect(container.firstChild).toBeNull();
  });

  it('shows the message button and fires the handler', () => {
    const onMessageClick = vi.fn();
    render(<AdDetailStickyCta ad={ad} isOwnAd={false} {...base} onMessageClick={onMessageClick} />);
    fireEvent.click(screen.getByRole('button', { name: 'مراسلة' }));
    expect(onMessageClick).toHaveBeenCalledTimes(1);
  });

  it('disables the button and shows "غير متاح" when the ad is SOLD', () => {
    render(<AdDetailStickyCta ad={{ ...ad, status: 'SOLD' }} isOwnAd={false} {...base} />);
    expect(screen.getByRole('button', { name: 'غير متاح' })).toBeDisabled();
  });
});

describe('PublishedSuccessBanner', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSearchParams = new URLSearchParams();
  });
  afterEach(() => cleanup());

  it('stays hidden without ?published=1', () => {
    render(<PublishedSuccessBanner />);
    expect(screen.queryByTestId('success-card')).not.toBeInTheDocument();
    expect(writeClientUrl).not.toHaveBeenCalled();
  });

  it('appears with ?published=1 and strips the param from the URL', async () => {
    mockSearchParams = new URLSearchParams('published=1&page=2');
    render(<PublishedSuccessBanner />);
    expect(await screen.findByTestId('success-card')).toBeInTheDocument();
    expect(screen.getByText('تم نشر إعلانك')).toBeInTheDocument();
    // The param is removed (other params kept) so the banner does not
    // reappear when the user navigates back.
    expect(writeClientUrl).toHaveBeenCalledWith('/my-ads?page=2', 'replace');
    expect(screen.getByRole('link', { name: 'عرض الإعلان' })).toHaveAttribute('href', '/my-ads');
    expect(screen.getByRole('link', { name: 'إعلاناتي' })).toBeInTheDocument();
  });
});
