/**
 * Unit tests for the shared Pagination.
 * Place under: frontend/__tests__/components/shared/Pagination.test.tsx
 * Run: npx vitest run __tests__/components/shared/Pagination.test.tsx
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('@/components/navigation/IntentPrefetchLink', () => ({
  __esModule: true,
  default: ({ href, children, onClick, 'aria-label': ariaLabel }: any) => (
    <a href={href} onClick={onClick} aria-label={ariaLabel}>{children}</a>
  ),
}));
vi.mock('@/lib/urlWithParams', () => ({
  buildUrlWithParams: (base: string, params: URLSearchParams) => {
    const qs = params.toString();
    if (!qs) return base;
    return base.includes('?') ? `${base}&${qs}` : `${base}?${qs}`;
  },
  writeClientUrl: vi.fn(),
}));

import { Pagination } from '@/components/shared/ui/Pagination';
import { writeClientUrl } from '@/lib/urlWithParams';

describe('Pagination', () => {
  beforeEach(() => vi.clearAllMocks());
  it('renders nothing for a single page', () => {
    const { container } = render(<Pagination totalPages={1} currentPage={1} baseUrl="/x" />);
    expect(container).toBeEmptyDOMElement();
  });

  it('disables السابق on the first page as a non-focusable button', () => {
    render(<Pagination totalPages={5} currentPage={1} baseUrl="/x" />);
    expect(screen.getByText('السابق')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByRole('link', { name: 'الصفحة السابقة' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'الصفحة التالية' })).toHaveAttribute('href', '/x?page=2');
  });

  it('disables التالي on the last page', () => {
    render(<Pagination totalPages={5} currentPage={5} baseUrl="/x" />);
    expect(screen.getByText('التالي')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('link', { name: 'الصفحة السابقة' })).toHaveAttribute('href', '/x?page=4');
  });

  it('marks the current page and announces the counter', () => {
    render(<Pagination totalPages={5} currentPage={3} baseUrl="/x" />);
    expect(screen.getByText('3', { selector: '[aria-current="page"]' })).toBeInTheDocument();
    expect(screen.getByText('3 / 5')).toHaveAttribute('aria-live', 'polite');
  });

  it('truncates long runs with gap markers', () => {
    render(<Pagination totalPages={200} currentPage={100} baseUrl="/x" />);
    expect(screen.getAllByText('…').length).toBe(2);
    expect(screen.getByRole('link', { name: 'الصفحة 1' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'الصفحة 200' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'الصفحة 99' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'الصفحة 101' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'الصفحة 50' })).not.toBeInTheDocument();
  });

  it('keeps existing params and merges into a baseUrl that already has a query', () => {
    render(<Pagination totalPages={3} currentPage={1} baseUrl="/x?tab=ads" searchParams={{ city: 'غزة' }} />);
    expect(screen.getByRole('link', { name: 'الصفحة التالية' })).toHaveAttribute('href', '/x?tab=ads&city=%D8%BA%D8%B2%D8%A9&page=2');
  });

  it('uses a custom page param name', () => {
    render(<Pagination totalPages={3} currentPage={1} baseUrl="/x" pageParam="productsPage" />);
    expect(screen.getByRole('link', { name: 'الصفحة التالية' })).toHaveAttribute('href', '/x?productsPage=2');
  });

  it('writes client-side URLs without a full navigation when enabled', () => {
    render(<Pagination totalPages={3} currentPage={1} baseUrl="/x" clientSideNavigation />);
    const next = screen.getByRole('link', { name: 'الصفحة التالية' });
    fireEvent.click(next, { button: 0 });
    expect(writeClientUrl).toHaveBeenCalledWith('/x?page=2', 'push');
  });

  it('lets modified clicks fall through to the browser', () => {
    render(<Pagination totalPages={3} currentPage={1} baseUrl="/x" clientSideNavigation />);
    fireEvent.click(screen.getByRole('link', { name: 'الصفحة التالية' }), { button: 0, metaKey: true });
    expect(writeClientUrl).not.toHaveBeenCalled();
  });
});
