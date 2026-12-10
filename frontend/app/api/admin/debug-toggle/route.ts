import { NextResponse, type NextRequest } from 'next/server';
import { callApiWorker, isSameOriginMutation, NO_STORE_HEADERS, readLimitedText, roleFromPayload, runtimeBindings, type WorkerBinding } from '@/lib/server/gatewayRoute';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const COOKIE_NAME = 'mp_debug_console';

type RuntimeBindings = { API_WORKER?: WorkerBinding };

/**
 * Verifies the caller's admin session through the API service binding. The
 * previous version fetched `/api/v1/auth/me`, which the API does not expose
 * (the current-user endpoint is `/api/v1/users/me`), so every real admin got 403.
 */
async function verifyAdmin(request: NextRequest): Promise<boolean> {
  const cookieHeader = request.headers.get('cookie');
  if (!cookieHeader) return false;

  try {
    const response = await callApiWorker('/api/v1/users/me', {
      method: 'GET',
      headers: { cookie: cookieHeader, accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(5_000),
    }, runtimeBindings<RuntimeBindings>());
    if (!response.ok) return false;
    const payload: unknown = JSON.parse(await readLimitedText(response, 16_384));
    const role = roleFromPayload(payload);
    return role === 'ADMIN' || role === 'SUPER_ADMIN';
  } catch {
    return false;
  }
}

export async function GET(request: NextRequest) {
  const enabled = request.cookies.get(COOKIE_NAME)?.value === '1';
  return NextResponse.json({ enabled }, { headers: NO_STORE_HEADERS });
}

export async function POST(request: NextRequest) {
  if (!isSameOriginMutation(request)) {
    return NextResponse.json({ error: 'CSRF_REJECTED' }, { status: 403, headers: NO_STORE_HEADERS });
  }
  if (!(await verifyAdmin(request))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403, headers: NO_STORE_HEADERS });
  }
  const response = NextResponse.json({ ok: true, enabled: true }, { headers: NO_STORE_HEADERS });
  response.cookies.set(COOKIE_NAME, '1', {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/',
    maxAge: 60 * 60 * 24,
  });
  return response;
}

export async function DELETE(request: NextRequest) {
  if (!isSameOriginMutation(request)) {
    return NextResponse.json({ error: 'CSRF_REJECTED' }, { status: 403, headers: NO_STORE_HEADERS });
  }
  if (!(await verifyAdmin(request))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403, headers: NO_STORE_HEADERS });
  }
  const response = NextResponse.json({ ok: true, enabled: false }, { headers: NO_STORE_HEADERS });
  response.cookies.set(COOKIE_NAME, '', {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/',
    maxAge: 0,
  });
  return response;
}
