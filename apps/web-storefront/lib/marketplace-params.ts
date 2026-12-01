// AUD-C4-018: the marketplace search form treats the URL as authoritative
// (F-027 chips/bento links). This parser is shared by the searchParams-sync
// effect so the "params present" and "params absent" branches agree on what
// the URL asks for; absent params resolve to an empty query, not stale state.

export interface MarketplaceParams {
  q: string;
  city: string;
  /** Positive paisa cap, or null when max_price is absent/0/invalid. */
  maxPricePaisa: number | null;
  /** True when at least one of q/city/max_price is set on the URL. */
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
  return { q, city, maxPricePaisa, present: Boolean(q || city || maxPricePaisa) };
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
