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
import type { Lang } from '@/lib/i18n';
import { alternatesFor, NOINDEX, t } from '@/lib/seo';
import { serverFetchProducts, serverFetchShop, serverFetchShopSlugs } from '@/lib/server-catalog';

// cms-004: the page never awaits searchParams (a Request-time API that forces
// dynamic rendering), so the route can be prerendered and ISR-revalidated.
// ?q= is seeded client-side in ShopBrowser from window.location; the legacy
// ?product= deep link is 308-redirected in proxy.ts (cms-007).
export const revalidate = 60;

type ShopPageProps = {
  params: Promise<{ locale: string; slug: string }>;
};

// cms-004 + cms-020: prerender every approved shop in both locales at build
// time. Slugs not listed render statically on first visit (dynamicParams
// default) under the same 60s revalidation. Fails closed: API unreachable at
// build -> [] -> on-demand static generation instead of fully dynamic.
export async function generateStaticParams(): Promise<{ locale: string; slug: string }[]> {
  const locales: Lang[] = ['en', 'ur'];
  const slugs = await serverFetchShopSlugs();
  return locales.flatMap((locale) => slugs.map(({ slug }) => ({ locale, slug })));
}

// Per-shop metadata: real shop name/description in <title> and OG tags so
// search engines and social scrapers get shop content without JavaScript.
export async function generateMetadata({
  params
}: {
  params: Promise<{ locale: string; slug: string }>;
}): Promise<Metadata> {
  const { locale, slug: raw } = await params;
  const lang = locale as Lang;
  const slug = String(raw);
  const res = await serverFetchShop(slug);
  if (res.status === 'ok') {
    const shop = res.shop;
    const description = (shop.description || t(lang, 'meta.shopFallbackDesc')).slice(0, 200);
    return {
      // Short form — the layout template appends ' — ClothMarket'.
      title: shop.name,
      description,
      alternates: alternatesFor(lang, `/s/${slug}`),
      openGraph: {
        title: `${shop.name} — ClothMarket`,
        description,
        type: 'website'
      },
      twitter: { card: 'summary_large_image' }
    };
  }
  // cms-005: when the API is unreachable the page still serves the app shell
  // at HTTP 200, so mark it noindex — outages must not mint indexable
  // soft-empty shop pages. (Next 16 has no page-level 503, so robots is the
  // supported crawler signal; not_found renders are 404s and get automatic
  // noindex anyway.) Fetch failures are not cached, so the metadata pass and
  // the page render both observe the same outage; a mid-request recovery can
  // only produce real content under a conservative noindex.
  return {
    title: t(lang, 'meta.shopFallbackTitle'),
    description: t(lang, 'meta.shopFallbackDesc'),
    robots: NOINDEX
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
