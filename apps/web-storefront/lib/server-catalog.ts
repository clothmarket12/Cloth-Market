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
      next: { revalidate: 60 }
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
      next: { revalidate: 60 }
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
      { next: { revalidate: 60 } }
    );
    if (res.status === 404) return { status: 'not_found' };
    if (!res.ok) return { status: 'failed' };
    return { status: 'ok', product: (await res.json()) as Product };
  } catch {
    return { status: 'failed' };
  }
}
