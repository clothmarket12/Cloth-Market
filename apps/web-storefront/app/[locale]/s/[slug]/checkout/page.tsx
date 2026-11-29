import type { Metadata } from 'next';
import CheckoutClient from './CheckoutClient';
import type { Lang } from '@/lib/i18n';
import { NOINDEX, t } from '@/lib/seo';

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

export default function CheckoutPage() {
  // The client reads slug via useParams (now under the [locale] prefix).
  return <CheckoutClient />;
}
