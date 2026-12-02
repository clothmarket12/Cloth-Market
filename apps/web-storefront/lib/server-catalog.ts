// Server-side catalog fetch helpers shared by the shop page and product pages.
// Server Components only (imported by page.tsx files); the client-side
// equivalents live in lib/api.ts (getShop, getShopProducts, getShopProduct).
import { API_BASE, Product, ShopInfo } from '@/lib/api';

export type ShopFetchResult =
  | { status: 'ok'; shop: ShopInfo }
  | { status: 'not_found' }
  | { status: 'failed' };

export type ProductFetchResult =
  | { status: 'ok'; product: Product }
  | { status: 'not_found' }
  | { status: 'failed' };

export async function serverFetchShop(slug: string): Promise<ShopFetchResult> {
  try {
    const res = await fetch(API_BASE + '/s/' + encodeURIComponent(slug), {
      next: { revalidate: 60 },
      // cms-005: cap TTFB — a hung API must surface as 'failed' (noindex +
      // client retry) instead of stalling the render. Same 5s budget as
      // serverFetchShops (cms-008 review fix).
      signal: AbortSignal.timeout(5000)
    });
    if (res.status === 404) return { status: 'not_found' };
    if (!res.ok) return { status: 'failed' };
    return { status: 'ok', shop: (await res.json()) as ShopInfo };
  } catch {
    return { status: 'failed' };
  }
}

export async function serverFetchProducts(
  slug: string,
  search: string,
  pageSize = 24
): Promise<{ products: Product[]; total: number } | null> {
  try {
    const qs = new URLSearchParams({ page: '1', page_size: String(pageSize) });
    if (search.trim()) qs.set('q', search.trim());
    const res = await fetch(API_BASE + '/s/' + encodeURIComponent(slug) + '/products?' + qs.toString(), {
      next: { revalidate: 60 },
      // cms-005: same 5s TTFB budget — a hung products fetch must not stall
      // the shop render (page.tsx awaits it after a successful shop fetch).
      signal: AbortSignal.timeout(5000)
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { data?: Product[]; meta?: { total?: number } };
    const products = Array.isArray(body?.data) ? body.data : [];
    const total = Number(body?.meta?.total ?? products.length);
    return { products, total };
  } catch {
    return null;
  }
}

// cms-007: 404 (PRODUCT_NOT_FOUND from the API) is distinguished from
// transient failures so the product page can notFound() while still serving
// a client-hydrated shell when the API is unreachable.
export async function serverFetchProduct(slug: string, productId: string): Promise<ProductFetchResult> {
  try {
    const res = await fetch(
      API_BASE + '/s/' + encodeURIComponent(slug) + '/products/' + encodeURIComponent(productId),
      { next: { revalidate: 60 }, signal: AbortSignal.timeout(5000) }
    );
    if (res.status === 404) return { status: 'not_found' };
    if (!res.ok) return { status: 'failed' };
    return { status: 'ok', product: (await res.json()) as Product };
  } catch {
    return { status: 'failed' };
  }
}

// cms-004: approved shop slugs for generateStaticParams. Same source as
// sitemap.ts — marketplace_shops() returns only status='approved' and
// deleted_at IS NULL tenants (migrations/008_marketplace.sql:29-40).
// ARCH-001 fail closed: [] when unreachable -> pages still generate
// statically on first visit instead of going fully dynamic.
export async function serverFetchShopSlugs(): Promise<{ slug: string }[]> {
  try {
    const res = await fetch(API_BASE + '/marketplace/shops', {
      next: { revalidate: 300 },
      // AUD-C2-016: same 5s TTFB budget as the other server catalog fetches —
      // a stalled API must fail closed to [] during generateStaticParams
      // instead of stalling `next build` for undici's ~300s default.
      signal: AbortSignal.timeout(5000)
    });
    if (!res.ok) return [];
    const body: unknown = await res.json();
    if (!Array.isArray(body)) return [];
    const slugs: { slug: string }[] = [];
    for (const row of body) {
      const slug = (row as { slug?: unknown } | null)?.slug;
      if (typeof slug === 'string' && slug.length > 0) slugs.push({ slug });
    }
    return slugs;
  } catch {
    return [];
  }
}

// cms-008 (4.25): marketplace directory type shared by the server fetch and
// the client ShopDirectory (matches the marketplace_shops() SQL projection).
export type ShopDirectoryShop = {
  slug: string;
  shop_name: string;
  city: string | null;
  product_count: string;
};

// cms-008 (4.25): server-side directory fetch for the homepage (ISR: 300s).
// Returns null on any failure so the page can serve the app shell and let
// the client refetch. The timeout hardens the new public surface against an
// API that accepts the connection but never responds (review fix).
export async function serverFetchShops(): Promise<ShopDirectoryShop[] | null> {
  // cms-008: retry ONCE on a failed attempt — under CI/peak load the first
  // 5s TTFB window can elapse even though the API is healthy, and giving up
  // after one window serves the permanent "Loading shops…" fallback to
  // no-JS visitors (the directory never re-renders without JavaScript).
  // The retry reuses the fetch-level revalidate window (the second request
  // carries the same cache tags and only runs when the first failed).
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(API_BASE + '/marketplace/shops', {
        next: { revalidate: 300 },
        signal: AbortSignal.timeout(5000)
      });
      if (!res.ok) return null;
      const data: unknown = await res.json();
      return Array.isArray(data) ? (data as ShopDirectoryShop[]) : null;
    } catch {
      if (attempt === 1) return null;
    }
  }
  return null;
}
