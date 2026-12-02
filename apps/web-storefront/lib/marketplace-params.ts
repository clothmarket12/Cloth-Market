// AUD-C4-018: the marketplace search form treats the URL as authoritative
// (F-027 chips/bento links). This parser is shared by the searchParams-sync
// effect so the "params present" and "params absent" branches agree on what
// the URL asks for; absent params resolve to an empty query, not stale state.

export interface MarketplaceParams {
  q: string;
  city: string;
  /** Positive paisa cap, or null when max_price is absent/0/invalid. */
  maxPricePaisa: number | null;
  /**
   * True when a marketplace product search should run: q or max_price is set.
   * A city-only URL (`?city=Lahore#shops`) is a SHOP-DIRECTORY filter (cms-008
   * resolves `city` server-side in page.tsx and passes it to ShopDirectory
   * only), so `city` alone must NOT trigger the product-search fan-out.
   * SYS4-WEB-002: `?city=` has a single owner — the directory. `city` still
   * rides along as a search modifier when a search is otherwise active
   * (e.g. the `?q=Khadi&city=Karachi` bento link).
   */
  present: boolean;
}

/** Minimal read-only shape shared by URLSearchParams and Next's ReadonlyURLSearchParams. */
export interface SearchParamSource {
  get(key: string): string | null;
}

export function parseMarketplaceParams(params: SearchParamSource): MarketplaceParams {
  const q = params.get('q') ?? '';
  const city = params.get('city') ?? '';
  const maxPricePaisa = Number(params.get('max_price') ?? 0) || null;
  return { q, city, maxPricePaisa, present: Boolean(q || maxPricePaisa) };
}

/**
 * SYS2-SF-002: serialize the executed search back into a canonical query
 * string so a manual submit can `router.replace` it into the address bar
 * (reload/back/share then reproduce exactly what the customer saw). Values are
 * trimmed and a non-positive cap is omitted, matching what the fetch sends and
 * what parseMarketplaceParams treats as "absent".
 */
export function marketplaceQueryString(input: {
  q: string;
  city: string;
  maxPricePaisa: number | null;
}): string {
  const params = new URLSearchParams();
  const q = input.q.trim();
  if (q) params.set('q', q);
  const city = input.city.trim();
  if (city) params.set('city', city);
  if (input.maxPricePaisa && input.maxPricePaisa > 0) {
    params.set('max_price', String(input.maxPricePaisa));
  }
  return params.toString();
}
