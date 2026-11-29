import { NextRequest, NextResponse } from 'next/server';

// cms-007 + cms-004: the legacy shop deep link /s/<slug>?product=<id> is
// 308-redirected to the canonical product page BEFORE render, so the shop
// page never reads searchParams and stays statically generated / ISR-cached.
// (Next 16 renamed middleware to proxy; a client-side JS redirect would
// break the no-JS crawler contract from cms-007.)
export function proxy(request: NextRequest) {
  const { pathname, searchParams } = request.nextUrl;
  const m = /^\/s\/([^/]+)\/?$/.exec(pathname);
  if (m) {
    const product = searchParams.get('product');
    if (product) {
      return NextResponse.redirect(
        new URL(`/s/${m[1]}/p/${encodeURIComponent(product)}`, request.url),
        308
      );
    }
  }
  return NextResponse.next();
}

export const config = {
  matcher: '/s/:slug'
};
