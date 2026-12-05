import { NextResponse, type NextRequest } from 'next/server';
import { callApiWorker, jsonError, NO_STORE_HEADERS, readLimitedText, roleFromPayload, runtimeBindings, type WorkerBinding } from '@/lib/server/gatewayRoute';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

type RuntimeBindings = {
  API_WORKER?: WorkerBinding;
  GATEWAY_ADMIN_TOKEN?: string;
};

const ADMIN_ROLES = new Set(['ADMIN', 'SUPER_ADMIN']);

async function verifyAdminSession(request: NextRequest, bindings: RuntimeBindings): Promise<boolean> {
  const cookie = request.headers.get('cookie');
  const authorization = request.headers.get('authorization');
  if (!cookie && !authorization) return false;

  const headers = new Headers({ accept: 'application/json' });
  if (cookie) headers.set('cookie', cookie);
  if (authorization) headers.set('authorization', authorization);

  try {
    const response = await callApiWorker('/api/v1/users/me', {
      method: 'GET',
      headers,
      cache: 'no-store',
      signal: AbortSignal.timeout(5_000),
    }, bindings);
    if (!response.ok) return false;
    const responseText = await readLimitedText(response, 16_384);
    const payload: unknown = JSON.parse(responseText);
    const role = roleFromPayload(payload);
    return role !== null && ADMIN_ROLES.has(role);
  } catch {
    return false;
  }
}

async function proxyHealthHistory(request: NextRequest) {
  const bindings = runtimeBindings<RuntimeBindings>();
  if (!(await verifyAdminSession(request, bindings))) return jsonError('FORBIDDEN', 403);

  const adminToken = bindings.GATEWAY_ADMIN_TOKEN || process.env.GATEWAY_ADMIN_TOKEN;
  if (!adminToken) return jsonError('GATEWAY_ADMIN_TOKEN_NOT_CONFIGURED_ON_FRONTEND', 503);

  try {
    const upstream = await callApiWorker('/__gateway/health-history', {
      method: 'GET',
      headers: new Headers({
        accept: 'application/json',
        'x-gateway-admin-token': adminToken,
      }),
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
    }, bindings);
    // The report is bounded by the Worker (GATEWAY_HEALTH_REPORT_MAX_ROWS), but
    // cap the payload here too so a misbehaving upstream cannot buffer forever.
    const responseText = await readLimitedText(upstream, 524_288);
    return new NextResponse(responseText, {
      status: upstream.status,
      headers: {
        ...NO_STORE_HEADERS,
        'content-type': upstream.headers.get('content-type') || 'application/json',
      },
    });
  } catch {
    return jsonError('GATEWAY_WORKER_UNAVAILABLE', 502);
  }
}

export async function GET(request: NextRequest) {
  return proxyHealthHistory(request);
}
