import type { MetadataRoute } from 'next';
import { toPktDateKey } from '@clothmarket/shared';
import { API_BASE } from '@/lib/api';
import { SITE_URL } from '@/lib/seo';

// PERF-010: crawlers regenerate this route at most once per hour instead of
// forcing a fresh projection (previously a full-table aggregate) per crawl.
// The fail-closed try/catch below (ARCH-001) is unchanged.
export const revalidate = 3600;

// SYS-SF-004 / SYS-UX-018: product URLs are now in the sitemap. Bounded:
// page 1 of each shop's catalog, page_size 100, and a global ceiling so a huge
// marketplace cannot produce an unbounded sitemap or unbounded API fan-out.
const PRODUCT_PAGE_SIZE = 100;
const MAX_PRODUCTS = 2000;
// Bound API fan-out per sitemap regeneration as well (shops beyond this still
// get their own URL; only their product enumeration is skipped).
const MAX_PRODUCT_FETCHES = 250;

// AUD-C1-025: single validated resolver shared with canonical/hreflang.
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const base = SITE_URL;
  // SYS-SF-004: lastmod is the Pakistan business day (stable within the PKT
  // day) rather than a per-request timestamp that tells crawlers every URL
  // changed on every crawl. The sitemap spec accepts a W3C date string.
  const lastModified = toPktDateKey(new Date());
  const entries: MetadataRoute.Sitemap = [
    {
      url: `${base}/en`,
      lastModified,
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
    let productCount = 0;
    let productFetches = 0;
    for (const s of shops as { slug?: string }[]) {
      if (!s.slug) continue;
      const slug = encodeURIComponent(s.slug);
      entries.push({
        url: `${base}/en/s/${slug}`,
        lastModified,
        changeFrequency: 'daily',
        priority: 0.9,
        alternates: {
          languages: { en: `${base}/en/s/${slug}`, ur: `${base}/ur/s/${slug}` }
        }
      });
      // SYS-SF-004: one bounded catalog page per shop. A failed catalog fetch
      // skips only this shop's products (never fails the whole sitemap).
      if (productCount >= MAX_PRODUCTS || productFetches >= MAX_PRODUCT_FETCHES) continue;
      productFetches += 1;
      try {
        const productRes = await fetch(
          API_BASE +
            '/s/' +
            slug +
            '/products?page=1&page_size=' +
            PRODUCT_PAGE_SIZE,
          { signal: AbortSignal.timeout(5000) }
        );
        if (!productRes.ok) continue;
        const body: unknown = await productRes.json();
        const products = Array.isArray((body as { data?: unknown })?.data)
          ? ((body as { data: unknown[] }).data as { id?: unknown }[])
          : [];
        for (const p of products) {
          if (productCount >= MAX_PRODUCTS) break;
          if (!p || typeof p.id !== 'string' || !p.id) continue;
          const productId = encodeURIComponent(p.id);
          const en = `${base}/en/s/${slug}/p/${productId}`;
          const ur = `${base}/ur/s/${slug}/p/${productId}`;
          entries.push({
            url: en,
            lastModified,
            changeFrequency: 'weekly',
            priority: 0.8,
            alternates: { languages: { en, ur } }
          });
          productCount += 1;
        }
      } catch {
        // Catalog unreachable for this shop: keep the shop URL, skip products.
      }
    }
  } catch {
    // API unreachable during build: static pages only (fail closed).
  }
  return entries;
}
