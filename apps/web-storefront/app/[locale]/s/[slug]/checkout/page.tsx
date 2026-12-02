import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import CheckoutClient from './CheckoutClient';
import type { Lang } from '@/lib/i18n';
import { NOINDEX, t } from '@/lib/seo';
import { serverFetchShop } from '@/lib/server-catalog';

// cms-009: checkout is a private, non-indexable page.
export async function generateMetadata({
  params
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const lang = locale as Lang;
  return {
    title: t(lang, 'meta.checkoutTitle'),
    description: t(lang, 'meta.checkoutDesc'),
    robots: NOINDEX
  };
}

export default async function CheckoutPage({
  params
}: {
  params: Promise<{ locale: string; slug: string }>;
}) {
  // SYS4-WEB-003: a typo'd/stale shop slug must 404 (mirroring the shop page's
  // notFound()) rather than render a permanently-retryable checkout error.
  // `failed` (API unreachable) still renders the client shell so a transient
  // outage stays retryable there. The client reads slug via useParams and
  // re-fetches the shop for tax/loyalty details, so this is a lightweight
  // existence check only.
  const { slug: raw } = await params;
  const slug = String(raw);
  const shopRes = await serverFetchShop(slug);
  if (shopRes.status === 'not_found') notFound();
  return <CheckoutClient />;
}
