// Server-rendered shop page (SSR + ISR): the first paint contains the shop's
// real name, description, and first catalog page — crawlable and shareable.
// Interactive parts hydrate via ShopBrowser with the same data as props.
//
// Data is fetched with revalidate=60 so price/stock changes appear within a
// minute without a rebuild. If the API is unreachable at render time, the
// page still serves the app shell and the client fetches on mount.
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import ShopBrowser from './ShopBrowser';
import { API_BASE, Product, ShopInfo } from '@/lib/api';

export const revalidate = 60;

const PAGE_SIZE = 24;
const FALLBACK_DESCRIPTION = 'Browse and order with cash on delivery, live tracking, and 7-day shop-verified returns.';

type ShopPageProps = {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

type ShopFetchResult = { status: 'ok'; shop: ShopInfo } | { status: 'not_found' } | { status: 'failed' };

async function serverFetchShop(slug: string): Promise<ShopFetchResult> {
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

async function serverFetchProducts(
  slug: string,
  search: string
): Promise<{ products: Product[]; total: number } | null> {
  try {
    const qs = new URLSearchParams({ page: '1', page_size: String(PAGE_SIZE) });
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

async function serverFetchProduct(slug: string, productId: string): Promise<Product | null> {
  try {
    const res = await fetch(
      API_BASE + '/s/' + encodeURIComponent(slug) + '/products/' + encodeURIComponent(productId),
      { next: { revalidate: 60 } }
    );
    if (!res.ok) return null;
    return (await res.json()) as Product;
  } catch {
    return null;
  }
}

// Per-shop metadata: real shop name/description in <title> and OG tags so
// search engines and social scrapers get shop content without JavaScript.
export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug: raw } = await params;
  const slug = String(raw);
  const res = await serverFetchShop(slug);
  if (res.status === 'ok') {
    const shop = res.shop;
    const description = (shop.description || FALLBACK_DESCRIPTION).slice(0, 200);
    return {
      title: `${shop.name} — ClothMarket`,
      description,
      openGraph: {
        title: `${shop.name} — ClothMarket`,
        description,
        type: 'website'
      }
    };
  }
  return {
    title: 'Shop — ClothMarket',
    description: FALLBACK_DESCRIPTION
  };
}

export default async function ShopPage({ params, searchParams }: ShopPageProps) {
  const { slug: raw } = await params;
  const slug = String(raw);
  const sp = await searchParams;
  const initialQuery = typeof sp.q === 'string' ? sp.q : '';
  const focusProduct = typeof sp.product === 'string' ? sp.product : '';

  const shopRes = await serverFetchShop(slug);
  if (shopRes.status === 'not_found') notFound();

  let initialProducts: Product[] | null = null;
  let initialTotal = 0;
  if (shopRes.status === 'ok') {
    const catalog = await serverFetchProducts(slug, initialQuery);
    if (catalog) {
      initialProducts = catalog.products;
      initialTotal = catalog.total;
      // P4-M04: deep-linked product must appear even beyond page 1.
      if (
        focusProduct &&
        initialQuery === '' &&
        !initialProducts.some((p) => p.id === focusProduct)
      ) {
        const single = await serverFetchProduct(slug, focusProduct);
        if (single) initialProducts = [single, ...initialProducts];
      }
    }
  }

  return (
    <ShopBrowser
      slug={slug}
      initialShop={shopRes.status === 'ok' ? shopRes.shop : null}
      initialProducts={initialProducts}
      initialTotal={initialTotal}
      initialQuery={initialQuery}
      focusProduct={focusProduct}
    />
  );
}






