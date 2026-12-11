import type { NextRequest } from 'next/server';
import { proxyGatewayRegistry } from './proxy';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET(request: NextRequest) {
  return proxyGatewayRegistry(request, 'GET');
}

export async function PUT(request: NextRequest) {
  return proxyGatewayRegistry(request, 'PUT');
}

export async function POST(request: NextRequest) {
  return proxyGatewayRegistry(request, 'POST');
}
