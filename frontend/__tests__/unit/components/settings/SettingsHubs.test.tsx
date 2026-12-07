import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';

const nav = vi.hoisted(() => ({ pathname: '/settings', search: '' }));
vi.mock('next/navigation', () => ({
  usePathname: () => nav.pathname,
  useSearchParams: () => new URLSearchParams(nav.search),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));
vi.mock('next/dynamic', () => ({
  default: (loader: () => Promise<unknown>) => {
    const src = String(loader);
    const name = /import\(['"]([^'"]+)['"]\)/.exec(src)?.[1]?.split('/').pop() ?? 'dyn';
    return () => <div data-testid={`dyn-${name}`} />;
  },
}));
vi.mock('@/components/navigation/IntentPrefetchLink', () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => <a href={href} {...rest}>{children}</a>,
}));
vi.mock('@/components/profile/ProfileSettingsForm', () => ({ ProfileSettingsForm: () => <div data-testid="profile-form" /> }));
vi.mock('@/components/shared/DataSaverToggle', () => ({ DataSaverToggle: () => <div data-testid="data-saver" /> }));
vi.mock('@/components/sellers/SellerSettingsSection', () => ({ SellerSettingsSection: () => <div data-testid="seller-section" /> }));
vi.mock('@/components/services/ServiceProviderSettingsSection', () => ({ ServiceProviderSettingsSection: () => <div data-testid="service-section" /> }));
vi.mock('@/components/shared/hub/TabsHub', () => ({
  TabsHub: (p: { tabs: string[]; meta: Record<string, { label: string }>; renderTab: (t: string) => ReactNode; sectionLabel: string }) => (
    <div>
      <h1>{p.sectionLabel}</h1>
      {p.tabs.map((t) => <section key={t} data-tab={t}><h3>{p.meta[t].label}</h3>{p.renderTab(t)}</section>)}
    </div>
  ),
}));

import { UnifiedProfileSettings } from '@/components/settings/UnifiedProfileSettings';
import { SettingsTabsHub } from '@/components/settings/SettingsTabsHub';

describe('UnifiedProfileSettings', () => {
  beforeEach(() => { nav.pathname = '/settings'; nav.search = ''; window.history.replaceState(null, '', '/settings'); });

  it('shows the personal section with its shortcuts by default', () => {
    render(<UnifiedProfileSettings />);
    expect(screen.getByTestId('profile-form')).toBeInTheDocument();
    expect(screen.getByTestId('data-saver')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /إعدادات الإشعارات/ })).toHaveAttribute('href');
    expect(screen.getByRole('link', { name: /الأمان/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /مركز المسودات/ })).toBeInTheDocument();
    expect(screen.queryByTestId('seller-section')).toBeNull();
  });

  it('switches to the seller and service sections and updates the URL without navigating', async () => {
    render(<UnifiedProfileSettings />);
    await userEvent.click(screen.getByRole('tab', { name: /البائع/ }));
    expect(await screen.findByTestId('seller-section')).toBeInTheDocument();
    expect(window.location.search).toContain('section=seller');
    await userEvent.click(screen.getByRole('tab', { name: /مقدم الخدمة/ }));
    expect(await screen.findByTestId('service-section')).toBeInTheDocument();
    expect(screen.queryByTestId('seller-section')).toBeNull();
    await userEvent.click(screen.getByRole('tab', { name: /الشخصي/ }));
    expect(screen.getByTestId('profile-form')).toBeInTheDocument();
  });

  it('opens the section named in the URL', () => {
    nav.search = '?tab=profile&section=seller';
    render(<UnifiedProfileSettings />);
    expect(screen.getByTestId('seller-section')).toBeInTheDocument();
  });

  it('keeps working when history.replaceState throws', async () => {
    const spy = vi.spyOn(window.history, 'replaceState').mockImplementation(() => { throw new Error('nope'); });
    render(<UnifiedProfileSettings />);
    await userEvent.click(screen.getByRole('tab', { name: /البائع/ }));
    expect(await screen.findByTestId('seller-section')).toBeInTheDocument();
    spy.mockRestore();
  });
});

describe('SettingsTabsHub', () => {
  it('renders every tab body with its heading and content', () => {
    render(<SettingsTabsHub />);
    expect(screen.getByRole('heading', { name: 'إعدادات الأمان' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'الجلسات النشطة' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'المستخدمون المحظورون' })).toBeInTheDocument();
    expect(screen.getByText(/جهازك، أنواع التنبيهات/)).toBeInTheDocument();
    expect(document.querySelectorAll('[data-testid^="dyn-"]')).toHaveLength(7);
    expect(screen.getByRole('link', { name: /مركز المسودات/ })).toBeInTheDocument();
  });

  it('has a single h1 and uses h2 for tab headings', () => {
    render(<SettingsTabsHub />);
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('heading', { name: 'الملف الشخصي', level: 2 })).toBeInTheDocument();
  });
});
