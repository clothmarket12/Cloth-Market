import type { MetadataRoute } from 'next';

export default function robots(): MetadataRoute.Robots {
  const base = process.env.NEXT_PUBLIC_SITE_URL ?? 'https://clothmarket.pk';
  return {
    rules: {
      userAgent: '*',
      allow: '/',
      disallow: ['/account', '/s/*/checkout']
    },
    sitemap: `${base}/sitemap.xml`
  };
}
