/**
 * AdminLayoutClient: gate states (resolving, stalled restore, unauthenticated,
 * non-admin, moderator out of scope) and the shell for allowed admins.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { AdminLayoutClient } from '@/components/admin/AdminLayoutClient';
import { ROUTES } from '@/lib/constants';

const h = vi.hoisted(() => ({
  s: {} as Record<string, unknown>, replace: vi.fn(), pathname: '/admin', toastError: vi.fn(), signal: vi.fn(),
  retry: vi.fn(), logout: vi.fn(), online: true, stalledArg: undefined as unknown,
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: h.replace }), usePathname: () => h.pathname }));
vi.mock('sonner', () => ({ toast: { error: (...a: unknown[]) => h.toastError(...a) } }));
vi.mock('@/store/auth.store', () => {
  const useAuthStore = Object.assign((sel: (s: unknown) => unknown) => sel(h.s), { getState: () => ({ logout: h.logout }) });
  return {
    useAuthStore,
    selectUser: (s: { user: unknown }) => s.user,
    selectIsAuthenticated: (s: { isAuthenticated: boolean }) => s.isAuthenticated,
    selectIsAdminTier: (s: { isAdminTier: boolean }) => s.isAdminTier,
    selectIsHydrated: (s: { isHydrated: boolean }) => s.isHydrated,
    selectIsAuthResolving: (s: { isAuthResolving: boolean }) => s.isAuthResolving,
  };
});
vi.mock('@/components/admin/AdminSidebar', () => ({ AdminSidebar: () => <nav>sidebar</nav> }));
vi.mock('@/components/admin/AdminHeader', () => ({ AdminHeader: () => <header>header</header> }));
vi.mock('@/components/shared/PageTransition', () => ({ PageTransition: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('@/components/shared/SessionRestorationStatus', () => ({
  SessionRestorationStatus: ({ message }: { message?: string }) => <div>restoring {message ?? ''}</div>,
}));
vi.mock('@/components/shared/SessionRestoreStalled', () => ({
  SessionRestoreStalled: ({ onRetry, onLogin, retrying }: { onRetry: () => void; onLogin: () => void; retrying: boolean }) => (
    <div>stalled {String(retrying)}<button onClick={onRetry}>retry</button><button onClick={onLogin}>login</button></div>
  ),
}));
vi.mock('@/hooks/useAuthRestoreRetry', () => ({
  useAuthRestoreRetry: (v: unknown) => { h.stalledArg = v; return { retry: h.retry, retrying: false }; },
}));
vi.mock('@/hooks/useOnlineStatus', () => ({ useOnlineStatus: () => h.online }));
vi.mock('@/components/shared/NavigationProgress', () => ({ signalNavigationStart: (...a: unknown[]) => h.signal(...a) }));

const state = (over: Record<string, unknown> = {}) => ({
  user: { role: 'ADMIN' }, isAuthenticated: true, isAdminTier: true, isHydrated: true, isAuthResolving: false, ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  h.s = state();
  h.pathname = ROUTES.admin.root;
  h.online = true;
});

const renderIt = () => render(<AdminLayoutClient><p>page body</p></AdminLayoutClient>);

describe('AdminLayoutClient', () => {
  it('shows the restoring screen until hydrated', () => {
    h.s = state({ isHydrated: false });
    renderIt();
    expect(screen.getByText(/restoring/)).toBeInTheDocument();
    expect(screen.queryByText('page body')).not.toBeInTheDocument();
    expect(h.replace).not.toHaveBeenCalled();
  });

  it('keeps waiting while auth is resolving', () => {
    h.s = state({ isAuthResolving: true });
    renderIt();
    expect(screen.getByText(/restoring/)).toBeInTheDocument();
    expect(h.replace).not.toHaveBeenCalled();
  });

  it('renders the shell and children for an admin', () => {
    renderIt();
    expect(screen.getByText('sidebar')).toBeInTheDocument();
    expect(screen.getByText('header')).toBeInTheDocument();
    expect(screen.getByText('page body')).toBeInTheDocument();
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main-content');
    expect(h.replace).not.toHaveBeenCalled();
  });

  it('redirects a signed-out user to login keeping the admin path', () => {
    h.s = state({ isAuthenticated: false, user: null, isAdminTier: false });
    renderIt();
    expect(h.replace).toHaveBeenCalledWith(`${ROUTES.login}?from=${encodeURIComponent(ROUTES.admin.root)}`);
    expect(h.signal).toHaveBeenCalled();
    expect(screen.getByText(/جارٍ توجيهك/)).toBeInTheDocument();
  });

  it('redirects a signed-in non-admin to the dashboard with a toast', () => {
    h.s = state({ isAdminTier: false, user: { role: 'USER' } });
    renderIt();
    expect(h.toastError).toHaveBeenCalledWith('هذه الصفحة مخصصة للمشرفين فقط', { id: 'admin-access-denied' });
    expect(h.replace).toHaveBeenCalledWith(ROUTES.dashboard);
    expect(screen.queryByText('page body')).not.toBeInTheDocument();
  });

  it('lets a moderator into the admin hub itself', () => {
    h.s = state({ user: { role: 'MODERATOR' } });
    renderIt();
    expect(screen.getByText('page body')).toBeInTheDocument();
    expect(h.replace).not.toHaveBeenCalled();
  });

  it('sends a moderator on another admin page to the ads section', () => {
    h.s = state({ user: { role: 'MODERATOR' } });
    h.pathname = '/admin/debug/warming';
    renderIt();
    expect(h.toastError).toHaveBeenCalledWith('هذا القسم غير متاح لدور المشرف المساعد');
    expect(h.replace).toHaveBeenCalledWith(ROUTES.admin.ads);
    expect(screen.queryByText('page body')).not.toBeInTheDocument();
  });

  it('lets a full admin open other admin pages', () => {
    h.pathname = '/admin/debug/warming';
    renderIt();
    expect(screen.getByText('page body')).toBeInTheDocument();
  });

  it('shows the stalled screen instead of logging out when the refresh got no answer', () => {
    h.s = state({ isAuthenticated: false });
    renderIt();
    expect(screen.getByText(/stalled/)).toBeInTheDocument();
    expect(h.replace).not.toHaveBeenCalled();
    expect(h.stalledArg).toBe(true);
  });

  it('retry and login actions on the stalled screen', () => {
    h.s = state({ isAuthenticated: false });
    renderIt();
    screen.getByText('retry').click();
    expect(h.retry).toHaveBeenCalled();
    screen.getByText('login').click();
    expect(h.logout).toHaveBeenCalled();
    expect(h.replace).toHaveBeenCalledWith(`${ROUTES.login}?from=${encodeURIComponent(ROUTES.admin.root)}`);
  });

  it('treats an offline signed-out user with a stored profile as a normal logout redirect', () => {
    h.online = false;
    h.s = state({ isAuthenticated: false });
    renderIt();
    expect(h.stalledArg).toBe(false);
    expect(h.replace).toHaveBeenCalled();
  });
});
