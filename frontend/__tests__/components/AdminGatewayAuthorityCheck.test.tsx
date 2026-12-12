import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET as GET_STAGES } from '@/app/api/admin/gateway/registry/authority/stages/route';
import { AdminGatewayAuthorityCheck } from '@/components/admin/AdminGatewayAuthorityCheck';

const { state, call, binding, net } = vi.hoisted(() => ({net:vi.fn(),binding:vi.fn(),state:{user:{role:'ADMIN'},accessToken:'test-admin-session'},call:vi.fn()}));
vi.mock('@/store/auth.store', () => ({useAuthStore:(pick:(s: typeof state)=>unknown)=>pick(state)}));
vi.mock('@/lib/csrf', () => ({getCsrfToken:()=> 'fixture-csrf'}));
vi.mock('@/lib/adminRouteFetch', () => ({adminRouteFetch:call}));
vi.mock('@opennextjs/cloudflare', () => ({ getCloudflareContext: () => ({
  env: { API_WORKER: { fetch: binding }, GATEWAY_ADMIN_TOKEN: 'test-worker-credential' },
}) }));

beforeEach(()=>{state.user.role='ADMIN';state.accessToken='test-admin-session';call.mockReset();net.mockReset();net.mockResolvedValue(new Response(null,{status:404}));vi.stubGlobal('fetch',net);});
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();});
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
    expect(screen.getAllByRole('button')).toHaveLength(2);
    for (const button of screen.getAllByRole('button')) expect(button).toBeDisabled();expect(call).not.toHaveBeenCalled();
  });
  it('calls the bounded stages endpoint once and preserves a late reply alongside a timeout',async()=>{
    const stages = Response.json({ok:false,status:'timeout',publicBudgetMs:450,budgetMs:2500,samples:[
      {diagId:'00000000-0000-4000-8000-000000000001',status:'timeout',elapsedMs:2500,dispatchMs:null,storageMs:null},
      {diagId:'00000000-0000-4000-8000-000000000002',status:'ok',elapsedMs:605,dispatchMs:603,storageMs:3},
    ]},{status:503});
    const paths: string[] = [];
    binding.mockImplementation(async (request: Request) => {
      const url = new URL(request.url);
      paths.push(url.pathname + url.search);
      if (url.pathname === '/api/v1/users/me') {
        expect(request.headers.get('authorization')).toBe('Bearer test-admin-session');
        return Response.json({success:true,data:{user:{id:'fixture-id',role:'ADMIN'}}});
      }
      expect(request.headers.get('authorization')).toBeNull();
      expect(request.headers.get('x-gateway-admin-token')).toBe('test-worker-credential');
      return stages;
    });
    call.mockImplementation((path, init) => GET_STAGES(new NextRequest(new URL(path,'https://admin.example'), init)));
    render(<AdminGatewayAuthorityCheck />);
    expect(call).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'فحص مراحل التوجيه'}));
    expect(call).toHaveBeenCalledExactlyOnceWith('/api/admin/gateway/registry/authority/stages?samples=3',{
      method:'GET',headers:{Authorization:'Bearer test-admin-session'},
    });
    expect(await screen.findByText(/دون قياسات للمراحل/)).toBeVisible();
    expect(screen.getByText(/بعد مهلة المسار العام/)).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('603');
    expect(paths).toEqual(['/api/v1/users/me','/__gateway/registry/authority/stages?samples=3']);
  });
  it('reports timeout without invoking a fallback or retry',async()=>{
    call.mockResolvedValue(Response.json({ok:false,status:'timeout'},{status:503}));
    render(<AdminGatewayAuthorityCheck />);fireEvent.click(screen.getByRole('button',{name:'فحص التوجيه'}));
    expect(await screen.findByText(/لم يردّ خلال مهلة/)).toBeVisible();
    expect(call).toHaveBeenCalledTimes(1);
  });
});

const probeName='فعّل قياس تجديد الجلسة لمرة واحدة';
describe('operator refresh readiness',()=>{
  it('defaults hidden and makes one authenticated no-store check without retry',async()=>{
    net.mockRejectedValue(new Error('offline'));
    render(<AdminGatewayAuthorityCheck/>);
    expect(screen.queryByRole('button',{name:probeName})).not.toBeInTheDocument();
    await waitFor(()=>expect(net).toHaveBeenCalledTimes(1));
    expect(net.mock.calls[0]?.[0]).toMatch(/refresh\/probe\/ready$/);
    expect(net.mock.calls[0]?.[1]).toMatchObject({method:'GET',cache:'no-store',headers:{Authorization:'Bearer test-admin-session'}});
    expect(screen.queryByRole('button',{name:probeName})).not.toBeInTheDocument();
  });
  it('shows only on readiness success and hides on changed role',async()=>{
    net.mockResolvedValue(new Response(null,{status:204}));
    const {rerender}=render(<AdminGatewayAuthorityCheck/>);
    expect(await screen.findByRole('button',{name:probeName})).toBeVisible();
    state.user.role='MODERATOR';rerender(<AdminGatewayAuthorityCheck/>);
    expect(screen.queryByRole('button',{name:probeName})).not.toBeInTheDocument();
    expect(net).toHaveBeenCalledTimes(1);
  });
  it('hides without polling after the 30-second readiness window',async()=>{
    vi.useFakeTimers();net.mockResolvedValue(new Response(null,{status:204}));
    render(<AdminGatewayAuthorityCheck/>);await act(async()=>{});
    expect(screen.getByRole('button',{name:probeName})).toBeVisible();
    act(()=>vi.advanceTimersByTime(30_001));
    expect(screen.queryByRole('button',{name:probeName})).not.toBeInTheDocument();
    expect(net).toHaveBeenCalledTimes(1);
  });
  it.each([204,404])('does not retry arming and honors the server result %s',async status=>{
    net.mockResolvedValueOnce(new Response(null,{status:204})).mockResolvedValueOnce(new Response(null,{status}));
    render(<AdminGatewayAuthorityCheck/>);
    fireEvent.click(await screen.findByRole('button',{name:probeName}));
    expect(await screen.findByText(status===204?/القياس جاهز/:/لم يتم تفعيل القياس/)).toBeVisible();
    expect(net.mock.calls[1]?.[0]).toMatch(/refresh\/probe\/arm$/);
    expect(net).toHaveBeenCalledTimes(2);
    if(status===404)expect(screen.queryByRole('button',{name:probeName})).not.toBeInTheDocument();
  });
});
