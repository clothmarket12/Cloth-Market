import { NextResponse } from 'next/server';
import { apiRequest, parseSessionToken, sameOrigin } from '@/lib/session';

export async function POST(request: Request) {
  if (!sameOrigin(request)) return new NextResponse(null, { status: 403 });
  const token = parseSessionToken(request);
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ message: 'Bad request' }, { status: 400 });
  }
  const payload: Record<string, string> = {
    order_number: String(body.order_number ?? '').trim(),
    reason: String(body.reason ?? '').trim()
  };
  if (typeof body.slug === 'string' && body.slug.trim()) payload.slug = body.slug.trim();
  // Guest (track-page) disputes identify by phone; an authenticated session
  // prefers the cookie token. The API requires one of auth or phone.
  if (typeof body.phone === 'string' && body.phone.trim()) payload.phone = body.phone.trim();
  const res = await apiRequest(
    '/storefront/disputes',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    { token: token ?? undefined, incoming: request }
  );
  const json = await res.json().catch(() => ({}));
  return NextResponse.json(json, { status: res.status });
}
