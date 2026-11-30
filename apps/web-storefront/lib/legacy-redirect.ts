// AUD-C4-019: the legacy shop deep link /s/<slug>?product=<id> is 308-redirected
// to the canonical product page. The target must carry every OTHER query param
// the incoming URL had (utm_* / ref attribution, filter context) — only the
// consumed `product` selector is consumed by the redirect.

const LEGACY_SHOP_PATH = /^\/(en|ur)?\/?s\/([^/]+)\/?$/;

/**
 * Build the canonical product URL for a legacy deep link, or null when the
 * path is not a legacy shop path or carries no `product` param.
 * `baseUrl` is the incoming absolute request URL (used to resolve the target).
 */
export function legacyProductRedirectUrl(
  baseUrl: string,
  pathname: string,
  params: URLSearchParams
): URL | null {
  const legacy = LEGACY_SHOP_PATH.exec(pathname);
  if (!legacy) return null;
  const product = params.get('product');
  if (!product) return null;

  const target = new URL(
    `/${legacy[1] ?? 'en'}/s/${legacy[2]}/p/${encodeURIComponent(product)}`,
    baseUrl
  );
  params.forEach((value, key) => {
    if (key !== 'product') target.searchParams.append(key, value);
  });
  return target;
}
