// cms-008 (4.25): server-rendered homepage — the directory is fetched
// server-side with revalidate=300 (fetch-level) so every HTML response
// contains real shop links without JavaScript. ?city= is resolved here and
// passed down so the city-filtered list is part of the first paint;
// ?q= / ?max_price= stay client-side inside MarketplaceSearch (its Suspense
// skeleton is unchanged). The page awaits searchParams, so the route is
// dynamic SSR — the 300s cache is the fetch-level revalidate in
// serverFetchShops, not a page-level ISR export.
import HomeClient from './components/HomeClient';
import { serverFetchShops } from '@/lib/server-catalog';

type HomePageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function Home({ searchParams }: HomePageProps) {
  const sp = await searchParams;
  const city = typeof sp.city === 'string' ? sp.city : '';
  const shops = await serverFetchShops();
  return <HomeClient shops={shops} city={city} />;
}
