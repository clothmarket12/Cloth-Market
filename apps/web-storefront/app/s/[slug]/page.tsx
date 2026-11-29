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
import { Product } from '@/lib/api';
import { serverFetchProducts, serverFetchShop, serverFetchShopSlugs } from '@/lib/server-catalog';

// cms-004: the page never awaits searchParams (a Request-time API that forces
// dynamic rendering), so the route can be prerendered and ISR-revalidated.
// ?q= is seeded client-side in ShopBrowser from window.location; the legacy
// ?product= deep link is 308-redirected in proxy.ts (cms-007).
export const revalidate = 60;

const FALLBACK_DESCRIPTION = 'Browse and order with cash on delivery, live tracking, and 7-day shop-verified returns.';

type ShopPageProps = {
  params: Promise<{ slug: string }>;
};

// cms-004: prerender every approved shop at build time. Slugs not listed
// render statically on first visit (dynamicParams default) under the same
// 60s revalidation. Fails closed: API unreachable at build -> [] -> on-demand
// static generation instead of fully dynamic rendering.
export async function generateStaticParams(): Promise<{ slug: string }[]> {
  return serverFetchShopSlugs();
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

export default async function ShopPage({ params }: ShopPageProps) {
  const { slug: raw } = await params;
  const slug = String(raw);

  const shopRes = await serverFetchShop(slug);
  if (shopRes.status === 'not_found') notFound();

  let initialProducts: Product[] | null = null;
  let initialTotal = 0;
  if (shopRes.status === 'ok') {
    const catalog = await serverFetchProducts(slug, '');
    if (catalog) {
      initialProducts = catalog.products;
      initialTotal = catalog.total;
    }
  }

  return (
    <ShopBrowser
      slug={slug}
      initialShop={shopRes.status === 'ok' ? shopRes.shop : null}
      initialProducts={initialProducts}
      initialTotal={initialTotal}
    />
  );
}






