import type { MetadataRoute } from 'next';
import { API_BASE } from '@/lib/api';

// PERF-010: crawlers regenerate this route at most once per hour instead of
// forcing a fresh projection (previously a full-table aggregate) per crawl.
// The fail-closed try/catch below (ARCH-001) is unchanged.
export const revalidate = 3600;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const base = process.env.NEXT_PUBLIC_SITE_URL ?? 'https://clothmarket.pk';
  const entries: MetadataRoute.Sitemap = [
    { url: base, lastModified: new Date(), changeFrequency: 'daily', priority: 1.0 },
    { url: `${base}/track`, lastModified: new Date(), changeFrequency: 'monthly', priority: 0.5 }
  ];
  // ARCH-001: fail closed. The shop list comes from marketplace_shops(),
  // which only returns approved, non-deleted tenants. When it cannot be
  // fetched or is empty, emit only the static pages — never a hardcoded shop
  // URL (the old /s/demo-shop entry reached search engines even after
  // production migrations suspend demo-shop).
  try {
    const res = await fetch(API_BASE + '/marketplace/shops');
    if (!res.ok) return entries;
    const shops: unknown = await res.json();
    if (!Array.isArray(shops)) return entries;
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
  } catch {
    // API unreachable during build: static pages only (fail closed).
  }
  return entries;
}
