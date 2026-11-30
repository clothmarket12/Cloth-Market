import { NextRequest, NextResponse } from 'next/server';

const LOCALES = ['en', 'ur'] as const;

// cms-007 + cms-004 + cms-020:
// - the legacy shop deep link /s/<slug>?product=<id> is 308-redirected to the
//   canonical product page BEFORE render, so the shop page never reads
//   searchParams and stays statically generated / ISR-cached. The redirect is
//   handled first so its Location keeps/gains the locale prefix.
// - /en and /ur pass through; every other path is rewritten (not redirected)
//   to /en. AUD-C3-016: in-app navigation now always carries the locale prefix
//   (LocaleLink + lib/locale-href), so this rewrite is a legacy fallback for
//   external/crawler URLs and old bookmarks only; the tier4 URL assertions keep
//   working without a visible redirect.
// (Next 16 renamed middleware to proxy; a client-side JS redirect would break
// the no-JS crawler contract from cms-007.)
export function proxy(request: NextRequest) {
  const { pathname, searchParams } = request.nextUrl;

  // Legacy ?product= redirect BEFORE the locale rewrite: /s/x?product=1 ->
  // /en/s/x/p/1. The tier4 assertion toContain('/s/x/p/1') still matches the
  // prefixed Location.
  const legacy = /^\/(en|ur)?\/?s\/([^/]+)\/?$/.exec(pathname);
  if (legacy) {
    const product = searchParams.get('product');
    if (product) {
      return NextResponse.redirect(
        new URL(`/${legacy[1] ?? 'en'}/s/${legacy[2]}/p/${encodeURIComponent(product)}`, request.url),
        308
      );
    }
  }

  // cms-020: locale URLs are authoritative — pass them through untouched.
  const hasLocale = LOCALES.some((l) => pathname === `/${l}` || pathname.startsWith(`/${l}/`));
  if (hasLocale) return NextResponse.next();

  // Invisible rewrite (legacy fallback): any unprefixed external/crawler URL
  // keeps working, but resolves under /en. In-app Links are LocaleLink-prefixed.
  const url = request.nextUrl.clone();
  url.pathname = pathname === '/' ? '/en' : `/en${pathname}`;
  return NextResponse.rewrite(url);
}

// Dot-files (sitemap.xml, robots.txt, favicon.ico), _next/ and api/ pass
// through untouched; every other request runs the proxy. (Generated shop slugs
// never contain a dot, so the dot exclusion cannot hide a real shop route.)
export const config = {
  matcher: ['/((?!_next/|api/|.*\\..*).*)']
};
