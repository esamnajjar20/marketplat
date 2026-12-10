/**
 * __tests__/components/ActivityTabsHub.test.tsx
 *
 * Pins the per-tab section headings: every tab body carries its own h2 +
 * description (the timeline tab previously had none, and the requests tab
 * title/subtitle pair was unwrapped, giving it a different visual rhythm
 * from the ads/reports tabs).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import type { ComponentType } from 'react';
import { setupUser } from '@/test-support/user-event';

// Resolve dynamic imports eagerly inside the test so tabs render synchronously.
vi.mock('next/dynamic', async () => {
  const React = await vi.importActual<typeof import('react')>('react');
  return {
    __esModule: true,
    default: (loader: () => Promise<Record<string, ComponentType<any>>>) => {
      return function DynamicStub(props: any) {
        const [Comp, setComp] = React.useState<ComponentType<any> | null>(null);
        React.useEffect(() => {
          let live = true;
          void loader().then((mod) => { if (live) setComp(() => mod as unknown as ComponentType<any>); });
          return () => { live = false; };
        }, []);
        return Comp ? <Comp {...props} /> : null;
      };
    },
  };
});

// Stub the heavy tab bodies; the hub's own headings are what is under test.
vi.mock('@/components/profile/Timeline', () => ({ Timeline: () => <div data-testid="timeline" /> }));
vi.mock('@/components/profile/MyAdsList', () => ({ MyAdsList: () => <div data-testid="my-ads" /> }));
vi.mock('@/components/profile/MyReportsList', () => ({ MyReportsList: () => <div data-testid="my-reports" /> }));
vi.mock('@/components/services/MyServiceRequestsList', () => ({ MyServiceRequestsList: () => <div data-testid="my-requests" /> }));

let mockSearch = '';
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(mockSearch),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn(), back: vi.fn() }),
  usePathname: () => '/activity',
}));

vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ invalidateQueries: vi.fn() }) }));
vi.mock('@/components/navigation/IntentPrefetchLink', () => ({
  __esModule: true,
  default: ({ href, children }: any) => <a href={href}>{children}</a>,
}));

import { ActivityTabsHub } from '@/components/profile/ActivityTabsHub';

describe('ActivityTabsHub section headings', () => {
  beforeEach(() => {
    mockSearch = '';
  });

  it('shows the سجل النشاط heading on the default timeline tab', async () => {
    render(<ActivityTabsHub />);
    expect(await screen.findByRole('heading', { name: 'سجل النشاط' })).toBeInTheDocument();
  });

  it('shows a heading on every tab', async () => {
    const user = setupUser();
    render(<ActivityTabsHub />);
    for (const label of ['إعلاناتي', 'طلباتي', 'بلاغاتي'] as const) {
      await user.click(screen.getByRole('tab', { name: new RegExp(label) }));
      await waitFor(() => {
        expect(screen.getByRole('heading', { name: label })).toBeInTheDocument();
      });
    }
  });
});
