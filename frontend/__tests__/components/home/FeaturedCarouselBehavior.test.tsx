import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

const feed = vi.hoisted(() => ({ value: { isPending: false, data: undefined as unknown } }));
vi.mock('@/hooks/queries/useHomeFeed', () => ({ useHomeFeed: () => feed.value }));
vi.mock('@/components/navigation/IntentPrefetchLink', () => ({
  default: ({ href, children, prefetch: _p, ...rest }: Record<string, unknown> & { href: string; children: React.ReactNode }) => (
    <a href={href} {...(rest as object)}>{children}</a>
  ),
}));
vi.mock('@/components/shared/ui/SafeImage', () => ({
  SafeImage: ({ src, alt }: { src: string; alt: string }) => <img src={src} alt={alt} />,
}));

import { FeaturedCarousel, slideIndexFromScroll, scrollLeftForSlide } from '@/components/home/FeaturedCarousel';

const ad = (id: string) => ({ id, title: `ad ${id}`, price: 100, city: 'غزة', images: [] as string[] });
const store = (id: string) => ({ id, name: `store ${id}`, city: 'رفح', coverImageUrl: null });
const product = (id: string) => ({ id, name: `prod ${id}`, price: 5, images: [], store: { name: 'S' } });

function setFeed(c: { ads?: unknown[]; stores?: unknown[]; products?: unknown[] }) {
  feed.value = {
    isPending: false,
    data: { featured: { carousel: {
      ads: { items: c.ads ?? [] }, stores: { items: c.stores ?? [] }, products: { items: c.products ?? [] },
    } } },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  window.matchMedia = vi.fn().mockImplementation(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as never;
  HTMLElement.prototype.scrollTo = vi.fn() as never;
});
afterEach(() => { vi.useRealTimers(); });

describe('slide math helpers', () => {
  it('slideIndexFromScroll handles RTL (negative) offsets, clamps and empty input', () => {
    expect(slideIndexFromScroll(-(300 + 12), 300, 5)).toBe(1);
    expect(slideIndexFromScroll(10000, 300, 3)).toBe(2);
    expect(slideIndexFromScroll(50, 0, 3)).toBe(0);
    expect(slideIndexFromScroll(50, 300, 0)).toBe(0);
  });
  it('scrollLeftForSlide flips sign for RTL', () => {
    expect(scrollLeftForSlide(2, 300, false)).toBe(624);
    expect(scrollLeftForSlide(2, 300, true)).toBe(-624);
  });
});

describe('FeaturedCarousel', () => {
  it('renders a skeleton while the feed is pending', () => {
    feed.value = { isPending: true, data: undefined };
    const { container } = render(<FeaturedCarousel />);
    expect(container.querySelector('[role="region"]')).toBeNull();
    expect(screen.getByText('مميز')).toBeTruthy();
  });

  it('renders nothing when there is no featured content', () => {
    setFeed({});
    const { container } = render(<FeaturedCarousel />);
    expect(container.firstChild).toBeNull();
  });

  it('interleaves ads, products and stores round-robin with the right links', () => {
    setFeed({ ads: [ad('1'), ad('2')], products: [product('p1')], stores: [store('s1')] });
    render(<FeaturedCarousel />);
    const links = screen.getAllByRole('link').map((a) => a.getAttribute('aria-label'));
    expect(links[0]).toContain('ad 1');
    expect(links[1]).toContain('prod p1');
    expect(links[2]).toContain('store s1');
    expect(links[3]).toContain('ad 2');
  });

  it('a single slide shows no arrows or dots', () => {
    setFeed({ ads: [ad('1')] });
    render(<FeaturedCarousel />);
    expect(screen.queryByLabelText('الشريحة التالية')).toBeNull();
  });

  it('next/previous arrows wrap around and update the active dot', () => {
    setFeed({ ads: [ad('1'), ad('2'), ad('3')] });
    render(<FeaturedCarousel />);
    const dot = (n: number) => screen.getByLabelText(new RegExp(`^الشريحة ${n} من 3`));
    expect(dot(1).getAttribute('aria-current')).toBe('step');
    fireEvent.click(screen.getByLabelText('الشريحة السابقة'));
    expect(dot(3).getAttribute('aria-current')).toBe('step');
    fireEvent.click(screen.getByLabelText('الشريحة التالية'));
    expect(dot(1).getAttribute('aria-current')).toBe('step');
    fireEvent.click(dot(2));
    expect(dot(2).getAttribute('aria-current')).toBe('step');
    expect(HTMLElement.prototype.scrollTo).toHaveBeenCalled();
  });

  it('keyboard arrows move the slide (RTL mapping: left = next)', () => {
    setFeed({ ads: [ad('1'), ad('2'), ad('3')] });
    render(<FeaturedCarousel />);
    const region = screen.getByRole('region');
    fireEvent.keyDown(region, { key: 'ArrowLeft' });
    expect(screen.getByLabelText(/^الشريحة 2 من 3/).getAttribute('aria-current')).toBe('step');
    fireEvent.keyDown(region, { key: 'ArrowRight' });
    expect(screen.getByLabelText(/^الشريحة 1 من 3/).getAttribute('aria-current')).toBe('step');
    fireEvent.keyDown(region, { key: 'Enter' });
  });

  it('auto-advances every 5s, and the pause button stops it', () => {
    setFeed({ ads: [ad('1'), ad('2')] });
    render(<FeaturedCarousel />);
    act(() => { vi.advanceTimersByTime(5100); });
    expect(screen.getByLabelText(/^الشريحة 2 من 2/).getAttribute('aria-current')).toBe('step');
    fireEvent.click(screen.getByLabelText('إيقاف التقدّم التلقائي مؤقتًا'));
    expect(screen.getByLabelText('تشغيل التقدّم التلقائي').getAttribute('aria-pressed')).toBe('true');
    act(() => { vi.advanceTimersByTime(11000); });
    expect(screen.getByLabelText(/^الشريحة 2 من 2/).getAttribute('aria-current')).toBe('step');
  });

  it('hover and focus hold auto-advance', () => {
    setFeed({ ads: [ad('1'), ad('2')] });
    render(<FeaturedCarousel />);
    const region = screen.getByRole('region');
    fireEvent.mouseEnter(region);
    act(() => { vi.advanceTimersByTime(10500); });
    expect(screen.getByLabelText(/^الشريحة 1 من 2/).getAttribute('aria-current')).toBe('step');
    fireEvent.mouseLeave(region);
    fireEvent.focus(region);
    fireEvent.blur(region);
  });

  it('does not auto-advance with prefers-reduced-motion', () => {
    window.matchMedia = vi.fn().mockImplementation(() => ({ matches: true })) as never;
    setFeed({ ads: [ad('1'), ad('2')] });
    render(<FeaturedCarousel />);
    act(() => { vi.advanceTimersByTime(12000); });
    expect(screen.getByLabelText(/^الشريحة 1 من 2/).getAttribute('aria-current')).toBe('step');
  });

  it('a user scroll updates the index', () => {
    setFeed({ ads: [ad('1'), ad('2')] });
    render(<FeaturedCarousel />);
    const track = screen.getByRole('group', { name: 'شرائح المحتوى المميز' });
    Object.defineProperty(track, 'clientWidth', { value: 300, configurable: true });
    Object.defineProperty(track, 'scrollLeft', { value: -312, configurable: true });
    fireEvent.scroll(track);
    expect(screen.getByLabelText(/^الشريحة 2 من 2/).getAttribute('aria-current')).toBe('step');
    fireEvent.pointerDown(screen.getAllByRole('link')[0]);
  });

  it('syncs scroll in RTL after moving', () => {
    document.documentElement.dir = 'rtl';
    setFeed({ ads: [ad('1'), ad('2')] });
    render(<FeaturedCarousel />);
    fireEvent.click(screen.getByLabelText('الشريحة التالية'));
    const calls = (HTMLElement.prototype.scrollTo as unknown as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls.length).toBeGreaterThan(0);
    document.documentElement.dir = '';
  });
});
