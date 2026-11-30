import { NextResponse } from 'next/server';
import { apiRequest, parseSessionToken, sameOrigin } from '@/lib/session';

// AUD-C1-017: BFF for public content reports (shop / product), mirroring
// app/[locale]/account/disputes/route.ts. The customer JWT lives only in the
// httpOnly `cm_session` cookie, so the browser must proxy through this route
// instead of reading a legacy localStorage token.
//
// The API accepts anonymous content reports but rejects an invalid/stale
// Bearer token with 401 rather than downgrading it. The client therefore
// retries with { anonymous: true } after a 401/403, which makes this route
// forward the request WITHOUT the cookie token so a signed-in customer's
// stale session still lands the report.
export async function POST(request: Request) {
  if (!sameOrigin(request)) return new NextResponse(null, { status: 403 });
  const token = parseSessionToken(request);
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ message: 'Bad request' }, { status: 400 });
  }
  const payload = {
    target_type: String(body.target_type ?? '').trim(),
    target_id: String(body.target_id ?? '').trim(),
    reason: String(body.reason ?? '').trim()
  };
  const anonymous = body.anonymous === true;
  const res = await apiRequest(
    '/storefront/reports',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    { token: anonymous ? undefined : token ?? undefined, incoming: request }
  );
  const json = await res.json().catch(() => ({}));
  return NextResponse.json(json, { status: res.status });
}
