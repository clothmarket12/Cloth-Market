import type { MetadataRoute } from 'next';
import { SITE_URL } from '@/lib/seo';

// AUD-C1-025: reuse the single validated, trailing-slash-normalized resolver
// from lib/seo.ts so robots/sitemap URLs match the canonical/hreflang output.
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      allow: '/'
      // cms-009: /account and /s/*/checkout now carry page-level noindex, so
      // there is no disallow — a disallow would stop crawlers from ever
      // reading the noindex directive.
    },
    sitemap: `${SITE_URL}/sitemap.xml`
  };
}
