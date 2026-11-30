import type { MetadataRoute } from 'next';
import { API_BASE } from '@/lib/api';
import { SITE_URL } from '@/lib/seo';

// PERF-010: crawlers regenerate this route at most once per hour instead of
// forcing a fresh projection (previously a full-table aggregate) per crawl.
// The fail-closed try/catch below (ARCH-001) is unchanged.
export const revalidate = 3600;

// AUD-C1-025: single validated resolver shared with canonical/hreflang.
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const base = SITE_URL;
  const entries: MetadataRoute.Sitemap = [
    {
      url: `${base}/en`,
      lastModified: new Date(),
      changeFrequency: 'daily',
      priority: 1.0,
      alternates: { languages: { en: `${base}/en`, ur: `${base}/ur` } }
    }
  ];
  // ARCH-001: fail closed. The shop list comes from marketplace_shops(),
  // which only returns approved, non-deleted tenants. When it cannot be
  // fetched or is empty, emit only the static pages — never a hardcoded shop
  // URL (the old /s/demo-shop entry reached search engines even after
  // production migrations suspend demo-shop).
  try {
    // AUD-C2-016: 5s budget — a hung API must abort into the fail-closed
    // catch below instead of stalling sitemap regeneration for ~300s.
    const res = await fetch(API_BASE + '/marketplace/shops', {
      signal: AbortSignal.timeout(5000)
    });
    if (!res.ok) return entries;
    const shops: unknown = await res.json();
    if (!Array.isArray(shops)) return entries;
    for (const s of shops as { slug?: string }[]) {
      if (s.slug) {
        const slug = encodeURIComponent(s.slug);
        entries.push({
          url: `${base}/en/s/${slug}`,
          lastModified: new Date(),
          changeFrequency: 'daily',
          priority: 0.9,
          alternates: {
            languages: { en: `${base}/en/s/${slug}`, ur: `${base}/ur/s/${slug}` }
          }
        });
      }
    }
  } catch {
    // API unreachable during build: static pages only (fail closed).
  }
  return entries;
}
