/**
 * __tests__/components/StoreAbout.test.tsx
 *
 * Batch 26 — StoreAbout: conditional sections (description, contact, map
 * link, working hours, open-now badge) and the empty-details fallback.
 */
import { describe, it, expect } from 'vitest';
import { renderWithProviders as render } from '@/test-support/render';
import { screen, cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';
import { StoreAbout } from '@/components/stores/StoreAbout';
import type { StoreWithSellerAndCounts } from '@/types/store.types';

const presentation = { page: { location: 'عرض الموقع على الخريطة' } } as never;

const store = {
  description: 'متجر إلكترونيات وأجهزة منزلية',
  phone: '0599123456',
  city: 'غزة',
  address: 'شارع الوحدة',
  latitude: 31.5,
  longitude: 34.47,
  workingHours: {
    sat: { open: '09:00', close: '21:00' },
    sun: { open: '09:00', close: '21:00' },
    mon: null,
    tue: null,
    wed: null,
    thu: null,
    fri: null,
  },
  isOpen: true,
} as unknown as StoreWithSellerAndCounts;

describe('StoreAbout', () => {
  afterEach(() => cleanup());

  it('renders nothing without a store', () => {
    const { container } = render(<StoreAbout store={undefined} presentation={presentation} />);
    expect(container.firstChild).toBeNull();
  });

  it('renders the description section', () => {
    render(<StoreAbout store={store} presentation={presentation} />);
    expect(screen.getByText('نبذة عن المتجر')).toBeInTheDocument();
    expect(screen.getByText('متجر إلكترونيات وأجهزة منزلية')).toBeInTheDocument();
  });

  it('renders a tappable phone link and the city/address line', () => {
    render(<StoreAbout store={store} presentation={presentation} />);
    expect(screen.getByRole('link', { name: /059/ })).toHaveAttribute('href', 'tel:0599123456');
    expect(screen.getByText(/شارع الوحدة/)).toBeInTheDocument();
  });

  it('links to OpenStreetMap when coordinates exist', () => {
    render(<StoreAbout store={store} presentation={presentation} />);
    const mapLink = screen.getByRole('link', { name: /عرض الموقع على الخريطة/ });
    expect(mapLink).toHaveAttribute('href', expect.stringContaining('openstreetmap.org/?mlat=31.5&mlon=34.47'));
    expect(mapLink).toHaveAttribute('target', '_blank');
  });

  it('omits the map link without coordinates', () => {
    render(<StoreAbout store={{ ...store, latitude: null, longitude: null } as never} presentation={presentation} />);
    expect(screen.queryByRole('link', { name: /عرض الموقع على الخريطة/ })).not.toBeInTheDocument();
  });

  it('shows working hours with an open-now badge and closed days', () => {
    render(<StoreAbout store={store} presentation={presentation} />);
    expect(screen.getByText('ساعات العمل')).toBeInTheDocument();
    expect(screen.getByText('مفتوح الآن')).toBeInTheDocument();
    expect(screen.getAllByText('09:00 – 21:00').length).toBe(2);
    expect(screen.getAllByText('مغلق').length).toBe(5);
  });

  it('shows the closed badge when the store is not open', () => {
    render(<StoreAbout store={{ ...store, isOpen: false } as never} presentation={presentation} />);
    expect(screen.getByText('مغلق الآن')).toBeInTheDocument();
  });

  it('hides the working-hours section entirely without hours', () => {
    render(<StoreAbout store={{ ...store, workingHours: null } as never} presentation={presentation} />);
    expect(screen.queryByText('ساعات العمل')).not.toBeInTheDocument();
  });

  it('falls back to an empty-state note when there are no details at all', () => {
    const bare = { ...store, description: null, workingHours: null, address: null } as never;
    render(<StoreAbout store={bare} presentation={presentation} />);
    expect(screen.getByText('لا توجد تفاصيل إضافية لهذا المتجر بعد.')).toBeInTheDocument();
  });
});
