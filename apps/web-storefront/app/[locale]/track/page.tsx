import type { Metadata } from 'next';
import TrackClient from './TrackClient';
import type { Lang } from '@/lib/i18n';
import { alternatesFor, NOINDEX, t } from '@/lib/seo';

// cms-009: the tracking page is non-indexable (order lookups are private).
export async function generateMetadata({
  params
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const lang = locale as Lang;
  return {
    title: t(lang, 'meta.trackTitle'),
    description: t(lang, 'meta.trackDesc'),
    robots: NOINDEX,
    alternates: alternatesFor(lang, '/track')
  };
}

export default function TrackPage() {
  return <TrackClient />;
}
