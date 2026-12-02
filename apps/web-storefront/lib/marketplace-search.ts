// SYS4-WEB-001: the API's marketplace_search() SQL function declares
// price_paisa bigint, which node-postgres returns as a STRING. Coerce it to a
// Number here so formatPaisa's strict Number.isFinite guard renders the real
// price instead of collapsing every result to 'Rs 0.00'. The API now also
// coerces server-side (marketplace.controller.ts); this is the defensive
// client half so an unmapped/raw response can never zero the displayed price.

export interface MarketplaceResult {
  product_id: string;
  product_name: string;
  sku: string;
  price_paisa: number;
  shop_slug: string;
  shop_name: string;
  city: string | null;
  image: string | null;
}

export function normalizeMarketplaceResults(data: unknown): MarketplaceResult[] {
  if (!Array.isArray(data)) return [];
  return data.map((row) => {
    const r = (row ?? {}) as Record<string, unknown>;
    return {
      product_id: String(r.product_id ?? ''),
      product_name: String(r.product_name ?? ''),
      sku: String(r.sku ?? ''),
      price_paisa: Number(r.price_paisa),
      shop_slug: String(r.shop_slug ?? ''),
      shop_name: String(r.shop_name ?? ''),
      city: typeof r.city === 'string' ? r.city : null,
      image: typeof r.image === 'string' ? r.image : null
    };
  });
}
