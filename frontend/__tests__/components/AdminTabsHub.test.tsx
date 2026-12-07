import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ADMIN_TABS } from '@/lib/adminHubTabs';

const m = vi.hoisted(() => ({
  search: '',
  role: 'SUPER_ADMIN' as string | null | undefined,
  toast: { error: vi.fn() },
  writeUrl: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: m.toast }));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(m.search) }));
vi.mock('next/dynamic', () => ({
  default: () => {
    const Stub = () => <div data-testid="dyn" />;
    return Stub;
  },
}));
vi.mock('@/store/auth.store', () => ({
  useAuthStore: (sel: (s: unknown) => unknown) => sel({ user: m.role === undefined ? null : { role: m.role } }),
  selectUser: (s: { user: unknown }) => s.user,
}));
vi.mock('@/lib/urlWithParams', () => ({ writeClientUrl: m.writeUrl }));
vi.mock('@/components/admin/AdminPageShell', () => ({
  AdminPageShell: ({ title, children }: { title: string; children?: React.ReactNode }) => (
    <section><h1>{title}</h1>{children}</section>
  ),
}));
vi.mock('@/components/shared/feedback/PageLoadingState', () => ({ PageLoadingState: () => <div>loading</div> }));

import { AdminTabsHub } from '@/components/admin/AdminTabsHub';

describe('AdminTabsHub', () => {
  beforeEach(() => { vi.clearAllMocks(); m.search = ''; m.role = 'SUPER_ADMIN'; });

  it('renders the overview by default', () => {
    render(<AdminTabsHub />);
    expect(screen.getByRole('heading', { name: 'نظرة عامة' })).toBeInTheDocument();
  });

  it('renders a body for every tab a super admin can open', () => {
    const titles = new Set<string>();
    for (const tab of ADMIN_TABS) {
      m.search = `tab=${tab}`;
      const { container, unmount } = render(<AdminTabsHub />);
      expect(container.firstChild, tab).not.toBeNull();
      const h1 = container.querySelector('h1');
      if (h1) titles.add(h1.textContent ?? '');
      unmount();
    }
    expect(titles.size).toBeGreaterThanOrEqual(15);
  });

  it('shows the moderator default tab', () => {
    m.role = 'MODERATOR';
    render(<AdminTabsHub />);
    expect(screen.getByRole('heading', { name: 'إدارة الإعلانات' })).toBeInTheDocument();
  });

  it('blocks a moderator from a restricted tab with a toast and redirect', () => {
    m.role = 'MODERATOR';
    m.search = 'tab=users';
    const { container } = render(<AdminTabsHub />);
    expect(container).toBeEmptyDOMElement();
    expect(m.toast.error).toHaveBeenCalled();
    expect(m.writeUrl).toHaveBeenCalledWith(expect.stringContaining('tab=ads'), 'replace');
  });

  it('tells an admin that feature flags are for super admins only', () => {
    m.role = 'ADMIN';
    m.search = 'tab=feature-flags';
    render(<AdminTabsHub />);
    expect(m.toast.error).toHaveBeenCalledWith('إدارة مفاتيح الخصائص متاحة للمدير الأعلى فقط.', { id: 'admin-tab-blocked' });
    expect(m.writeUrl).toHaveBeenCalled();
  });

  it('does not redirect when the role is not known yet', () => {
    m.role = undefined;
    m.search = 'tab=users';
    render(<AdminTabsHub />);
    expect(m.toast.error).not.toHaveBeenCalled();
  });
});
