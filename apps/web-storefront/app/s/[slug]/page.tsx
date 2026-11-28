// Server-rendered shop page (SSR + ISR): the first paint contains the shop's
// real name, description, and first catalog page — crawlable and shareable.
// Interactive parts hydrate via ShopBrowser with the same data as props.
//
// Data is fetched with revalidate=60 so price/stock changes appear within a
// minute without a rebuild. If the API is unreachable at render time, the
// page still serves the app shell and the client fetches on mount.
import type { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import ShopBrowser from './ShopBrowser';
import { Product } from '@/lib/api';
import { serverFetchProducts, serverFetchProduct, serverFetchShop } from '@/lib/server-catalog';

export const revalidate = 60;

const FALLBACK_DESCRIPTION = 'Browse and order with cash on delivery, live tracking, and 7-day shop-verified returns.';

type ShopPageProps = {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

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

  // cms-007: legacy deep links (?product=<id>) permanently redirect to the
  // dedicated product page so every product has exactly one canonical URL.
  if (focusProduct) {
    permanentRedirect('/s/' + encodeURIComponent(slug) + '/p/' + encodeURIComponent(focusProduct));
  }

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
        if (single.status === 'ok') initialProducts = [single.product, ...initialProducts];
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






