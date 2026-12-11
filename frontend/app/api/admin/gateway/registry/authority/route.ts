import type { NextRequest } from 'next/server';
import { proxyGatewayRegistry } from '../proxy';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

// A separate path keeps older versions from falling through to registry refresh.
export async function GET(request: NextRequest) {
  return proxyGatewayRegistry(request, 'GET', true);
}
