// cms-008 (4.25): server-rendered homepage — the directory is fetched
// server-side with revalidate=300 (fetch-level) so every HTML response
// contains real shop links without JavaScript. ?city= is resolved here and
// passed down so the city-filtered list is part of the first paint;
// ?q= / ?max_price= stay client-side inside MarketplaceSearch (its Suspense
// skeleton is unchanged). SYS4-WEB-002: ?city= has a single owner — this
// directory filter. A city-only URL (e.g. the /?city=Lahore#shops bento link)
// must NOT also fire a marketplace product search; parseMarketplaceParams
// therefore only reports `present` for q/max_price, and city merely rides
// along as a search modifier when q is present. The page awaits searchParams,
// so the route is dynamic SSR — the 300s cache is the fetch-level revalidate
// in serverFetchShops, not a page-level ISR export.
import type { Metadata } from 'next';
import HomeClient from '../components/HomeClient';
import type { Lang } from '@/lib/i18n';
import { alternatesFor, t } from '@/lib/seo';
import { serverFetchShops } from '@/lib/server-catalog';

type HomePageProps = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

// cms-006 + cms-020: canonical consolidates the /?q= /?city= /?max_price=
// variants onto /<locale>. No title here — the layout's default (homeTitle)
// renders without the '%s — ClothMarket' template (review fix: a page title
// would double the brand suffix).
export async function generateMetadata({
  params
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const lang = locale as Lang;
  return {
    description: t(lang, 'meta.homeDesc'),
    alternates: alternatesFor(lang, '')
  };
}

export default async function Home({ searchParams }: HomePageProps) {
  const sp = await searchParams;
  const city = typeof sp.city === 'string' ? sp.city : '';
  const shops = await serverFetchShops();
  return <HomeClient shops={shops} city={city} />;
}
