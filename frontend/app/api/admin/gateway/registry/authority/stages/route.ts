import type { NextRequest } from 'next/server';
import { proxyGatewayRegistry } from '../../proxy';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

// Deep read-only stage diagnostic (correlated samples with stage timings).
// Admin session enforced by the shared proxy; the public 450 ms budget is unchanged.
export async function GET(request: NextRequest) {
  return proxyGatewayRegistry(request, 'GET', 'stages');
}
