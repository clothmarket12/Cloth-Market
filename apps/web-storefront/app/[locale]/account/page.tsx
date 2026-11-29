import type { Metadata } from 'next';
import AccountClient from './AccountClient';
import type { Lang } from '@/lib/i18n';
import { alternatesFor, NOINDEX, t } from '@/lib/seo';

// cms-009: the account page is non-indexable (customer session data).
export async function generateMetadata({
  params
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const lang = locale as Lang;
  return {
    title: t(lang, 'meta.accountTitle'),
    description: t(lang, 'meta.accountDesc'),
    robots: NOINDEX,
    alternates: alternatesFor(lang, '/account')
  };
}

export default function AccountPage() {
  return <AccountClient />;
}
