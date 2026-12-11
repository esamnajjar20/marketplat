import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminGatewayAuthorityCheck } from '@/components/admin/AdminGatewayAuthorityCheck';

const { state, call } = vi.hoisted(() => ({state:{user:{role:'ADMIN'},accessToken:'test-admin-session'},call:vi.fn()}));
vi.mock('@/store/auth.store', () => ({useAuthStore:(pick:(s: typeof state)=>unknown)=>pick(state)}));
vi.mock('@/lib/adminRouteFetch', () => ({adminRouteFetch:call}));

beforeEach(()=>{state.user.role='ADMIN';state.accessToken='test-admin-session';call.mockReset();});
describe('read-only Gateway authority check',()=>{
  it('makes no request until clicked, then GETs only the authority endpoint through the admin client',async()=>{
    call.mockResolvedValue(Response.json({ok:true,source:'durable-object',version:16,elapsedMs:23}));
    render(<AdminGatewayAuthorityCheck />);
    expect(call).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'فحص التوجيه'}));
    expect(call).toHaveBeenCalledExactlyOnceWith('/api/admin/gateway/registry/authority',{
      method:'GET',headers:{Authorization:'Bearer test-admin-session'},
    });
    expect(await screen.findByText('Durable Object')).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('16');
    expect(screen.getByRole('status')).toHaveTextContent('23');
  });
  it('hides the control from moderators and disables it without a session',()=>{
    state.user.role='MODERATOR';const {rerender}=render(<AdminGatewayAuthorityCheck />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    state.user.role='SUPER_ADMIN';state.accessToken='';rerender(<AdminGatewayAuthorityCheck />);
    expect(screen.getByRole('button')).toBeDisabled();expect(call).not.toHaveBeenCalled();
  });
  it('reports timeout without invoking a fallback or retry',async()=>{
    call.mockResolvedValue(Response.json({ok:false,status:'timeout'},{status:503}));
    render(<AdminGatewayAuthorityCheck />);fireEvent.click(screen.getByRole('button'));
    expect(await screen.findByText(/لم يردّ خلال مهلة/)).toBeVisible();
    expect(call).toHaveBeenCalledTimes(1);
  });
});
