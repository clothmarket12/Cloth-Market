import { NextResponse } from 'next/server';
import { apiRequest, parseSessionToken } from '@/lib/session';

export async function GET(request: Request) {
  const token = parseSessionToken(request);
  if (!token) return NextResponse.json({ message: 'Not signed in' }, { status: 401 });
  const res = await apiRequest(
    '/storefront/me',
    { headers: { 'Content-Type': 'application/json' } },
    { token, incoming: request }
  );
  const json = await res.json().catch(() => ({}));
  return NextResponse.json(json, { status: res.status });
}
