import type { MetadataRoute } from 'next';

export default function robots(): MetadataRoute.Robots {
  const base = process.env.NEXT_PUBLIC_SITE_URL ?? 'https://clothmarket.pk';
  return {
    rules: {
      userAgent: '*',
      allow: '/'
      // cms-009: /account and /s/*/checkout now carry page-level noindex, so
      // there is no disallow — a disallow would stop crawlers from ever
      // reading the noindex directive.
    },
    sitemap: `${base}/sitemap.xml`
  };
}
