import { NextResponse } from 'next/server';
import { apiRequest, parseSessionToken, sameOrigin } from '@/lib/session';

export async function PATCH(request: Request) {
  if (!sameOrigin(request)) return new NextResponse(null, { status: 403 });
  const token = parseSessionToken(request);
  if (!token) return NextResponse.json({ message: 'Not signed in' }, { status: 401 });
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ message: 'Bad request' }, { status: 400 });
  }
  const res = await apiRequest(
    '/storefront/me/profile',
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: typeof body.email === 'string' && body.email.trim() ? body.email.trim() : null,
        city: typeof body.city === 'string' && body.city.trim() ? body.city.trim() : null
      })
    },
    { token, incoming: request }
  );
  const json = await res.json().catch(() => ({}));
  return NextResponse.json(json, { status: res.status });
}
