import { NextResponse } from 'next/server';
import {
  apiRequest,
  clearSessionCookieValue,
  sameOrigin,
  sessionCookieValue
} from '@/lib/session';

const isProd = process.env.NODE_ENV === 'production';

export async function POST(request: Request) {
  if (!sameOrigin(request)) return new NextResponse(null, { status: 403 });
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ message: 'Bad request' }, { status: 400 });
  }
  const res = await apiRequest(
    '/storefront/otp/verify',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: String(body.slug ?? '').trim(),
        phone: String(body.phone ?? ''),
        code: String(body.code ?? '').trim()
      })
    },
    { incoming: request }
  );
  const json = await res.json().catch(() => ({}));
  if (!res.ok) return NextResponse.json(json, { status: res.status });
  const token = typeof json?.access_token === 'string' ? json.access_token : '';
  if (!token) return NextResponse.json({ message: 'No session token' }, { status: 502 });
  const response = NextResponse.json({ ok: true });
  response.headers.set('Set-Cookie', sessionCookieValue(token, isProd));
  return response;
}

// Logout CSRF is only a nuisance and SameSite=Lax covers it, so this route
// deliberately skips the Origin check.
export async function DELETE() {
  const response = NextResponse.json({ ok: true });
  response.headers.set('Set-Cookie', clearSessionCookieValue(isProd));
  return response;
}
