import type { MetadataRoute } from 'next';
import { API_BASE } from '@/lib/api';

export const dynamic = 'force-dynamic';

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const base = process.env.NEXT_PUBLIC_SITE_URL ?? 'https://clothmarket.pk';
  const entries: MetadataRoute.Sitemap = [
    { url: base, lastModified: new Date(), changeFrequency: 'daily', priority: 1.0 },
    { url: `${base}/track`, lastModified: new Date(), changeFrequency: 'monthly', priority: 0.5 }
  ];
  try {
    const res = await fetch(API_BASE + '/marketplace/shops', { cache: 'no-store' });
    if (res.ok) {
      const shops: unknown = await res.json();
      if (Array.isArray(shops) && shops.length > 0) {
        for (const s of shops as { slug?: string }[]) {
          if (s.slug) {
            entries.push({
              url: `${base}/s/${encodeURIComponent(s.slug)}`,
              lastModified: new Date(),
              changeFrequency: 'daily',
              priority: 0.9
            });
          }
        }
        return entries;
      }
    }
  } catch {
    // Fallback when API is unreachable during build
  }
  entries.push({
    url: `${base}/s/demo-shop`,
    lastModified: new Date(),
    changeFrequency: 'daily',
    priority: 0.9
  });
  return entries;
}
