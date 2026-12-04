/**
 * __tests__/components/search/SearchNearbyToggle.test.tsx
 *
 * Covers components/search/SearchNearbyToggle.tsx:
 *   - idle state renders the locate button; active state (lat+lng on
 *     URL) renders the clear button instead.
 *   - a successful geolocation call sets lat/lng/radius/sort=distance
 *     and drops page.
 *   - permission denial shows an inline error, without navigating.
 *   - missing `navigator.geolocation` shows the unsupported message.
 *   - clearing removes lat/lng/radius, and only drops sort if it was
 *     'distance' (leaves any other sort value untouched).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderWithProviders as render } from '@/test-support/render';
import { screen, waitFor } from '@testing-library/react';
import { setupUser } from '@/test-support/user-event';
import { SearchNearbyToggle } from '@/components/search/SearchNearbyToggle';

// These tests exercise the GPS interaction path; production keeps the feature flag off by default.
vi.mock('@/lib/featureFlags', () => ({ FEATURES: { GPS_LOCATION: true } }));

const mockPush = vi.fn();
let mockSearchParams = new URLSearchParams();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush, replace: mockPush, prefetch: vi.fn(), back: vi.fn() }),
  useSearchParams: () => mockSearchParams,
}));

// useUnifiedFilters navigates via writeClientUrl (window.history.replaceState)
// and reads the live window.location.search between updates — the spy must
// pass through to the real history so both stay consistent.
const realReplaceState = window.history.replaceState.bind(window.history);
const historyReplace = vi.spyOn(window.history, 'replaceState');
function setUrl(url: string) {
  realReplaceState(null, '', url);
  mockSearchParams = new URLSearchParams(url.split('?')[1] ?? '');
}

function paramsFromPush(callIndex = 0) {
  const url = historyReplace.mock.calls[callIndex][2] as string;
  return new URLSearchParams(url.split('?')[1]);
}

describe('SearchNearbyToggle', () => {
  const originalGeolocation = global.navigator.geolocation;

  beforeEach(() => {
    vi.clearAllMocks();
    historyReplace.mockImplementation(realReplaceState);
    setUrl('/search');
  });

  afterEach(() => {
    // Restores the property itself (not just its value) in case a test
    // deleted it outright (see the "unsupported" test below).
    Object.defineProperty(global.navigator, 'geolocation', {
      value: originalGeolocation,
      configurable: true,
      writable: true,
    });
  });

  it('renders the locate button when no lat/lng are on the URL', () => {
    render(<SearchNearbyToggle />);
    expect(screen.getByRole('button', { name: /البحث ضمن \d+ كم مني/ })).toBeInTheDocument();
  });

  it('renders the clear button when lat/lng are already on the URL', () => {
    setUrl('/search?lat=31.9&lng=35.2');
    render(<SearchNearbyToggle />);
    expect(screen.getByRole('button', { name: 'إلغاء البحث القريب' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /البحث ضمن/ })).not.toBeInTheDocument();
  });

  it('sets lat/lng/radius/sort=distance and drops page on a successful locate', async () => {
    Object.defineProperty(global.navigator, 'geolocation', {
      value: {
        getCurrentPosition: (success: PositionCallback) =>
          // Must be inside lib/geo.ts's isUsableNearbyCoord Gaza-box
          // range (lng 34.0–35.0) or the component's own validity
          // check silently routes this into the 'denied' branch
          // instead of navigating — 35.2 (used elsewhere in this file
          // for the denied/clear scenarios, where the coordinate
          // itself is never validated) is outside that box.
          success({ coords: { latitude: 31.5, longitude: 34.45 } } as GeolocationPosition),
      },
      configurable: true,
    });
    setUrl('/search?page=3');
    const user = setupUser();
    render(<SearchNearbyToggle />);

    await user.click(screen.getByRole('button', { name: /البحث ضمن 7 كم مني/ }));

    await waitFor(() => expect(historyReplace).toHaveBeenCalled());
    const params = paramsFromPush();
    expect(params.get('lat')).toBe('31.5');
    expect(params.get('lng')).toBe('34.45');
    expect(params.get('radius')).toBe('7');
    expect(params.get('sort')).toBe('distance');
    expect(params.has('page')).toBe(false);
  });

  it('shows a denial message and does not navigate when permission is denied', async () => {
    Object.defineProperty(global.navigator, 'geolocation', {
      value: {
        getCurrentPosition: (_success: PositionCallback, error: PositionErrorCallback) =>
          error({ code: 1 } as GeolocationPositionError),
      },
      configurable: true,
    });
    const user = setupUser();
    render(<SearchNearbyToggle />);

    await user.click(screen.getByRole('button', { name: /البحث ضمن 7 كم مني/ }));

    expect(await screen.findByText(/تعذّر الوصول إلى موقعك/)).toBeInTheDocument();
    expect(historyReplace).not.toHaveBeenCalled();
  });

  it('shows an unsupported message when geolocation is unavailable', async () => {
    // The component gates on `'geolocation' in navigator` — setting the
    // property to `undefined` still leaves it present on the object, so
    // the `in` check stays true and getCurrentPosition() is called on
    // undefined. Actually delete the property to simulate an unsupported browser.
    // @ts-expect-error - intentionally deleting a normally-required property for this test
    delete global.navigator.geolocation;
    const user = setupUser();
    render(<SearchNearbyToggle />);

    await user.click(screen.getByRole('button', { name: /البحث ضمن 7 كم مني/ }));

    expect(await screen.findByText('المتصفح لا يدعم تحديد الموقع.')).toBeInTheDocument();
    expect(historyReplace).not.toHaveBeenCalled();
  });

  it('clears lat/lng/radius and the distance sort together, dropping page', async () => {
    setUrl('/search?lat=31.9&lng=35.2&radius=7&sort=distance&page=2');
    const user = setupUser();
    render(<SearchNearbyToggle />);

    await user.click(screen.getByRole('button', { name: 'إلغاء البحث القريب' }));

    const params = paramsFromPush();
    expect(params.has('lat')).toBe(false);
    expect(params.has('lng')).toBe(false);
    expect(params.has('radius')).toBe(false);
    expect(params.has('sort')).toBe(false);
    expect(params.has('page')).toBe(false);
  });

  it('leaves a non-distance sort untouched when clearing', async () => {
    setUrl('/search?lat=31.9&lng=35.2&sort=newest');
    const user = setupUser();
    render(<SearchNearbyToggle />);

    await user.click(screen.getByRole('button', { name: 'إلغاء البحث القريب' }));

    const params = paramsFromPush();
    expect(params.get('sort')).toBe('newest');
  });
});
