// Server-rendered product page (cms-007): each product gets its own crawlable
// URL with per-product <title>/description/OG metadata and Product/Offer
// JSON-LD (price in PKR, availability from variant stock). Interactive parts
// (variant picker, add-to-cart) hydrate via ProductDetails with the same data
// as props, mirroring the shop page's SSR + client pattern.
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import ProductDetails from './ProductDetails';
import { Product } from '@/lib/api';
import { isAbsoluteHttpUrl } from '@/lib/image-host';
import type { Lang } from '@/lib/i18n';
import { alternatesFor, NOINDEX, SITE_URL, t } from '@/lib/seo';
import { serverFetchProduct, serverFetchShop } from '@/lib/server-catalog';

export const revalidate = 60;

type ProductPageProps = {
  params: Promise<{ locale: string; slug: string; productId: string }>;
};

// cms-007: Product + Offer structured data for rich results. One Offer per
// variant; price is pricePaisa/100 in PKR; availability follows variant stock.
function buildProductJsonLd(product: Product): Record<string, unknown> {
  const offers = product.variants.map((v) => ({
    '@type': 'Offer',
    sku: v.sku,
    price: Number((v.pricePaisa / 100).toFixed(2)),
    priceCurrency: 'PKR',
    availability:
      v.stock > 0 ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
    itemCondition: 'https://schema.org/NewCondition'
  }));
  return {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: product.name,
    description: product.description,
    image: product.images,
    ...(product.brand ? { brand: { '@type': 'Brand', name: product.brand } } : {}),
    ...(product.variants[0] ? { sku: product.variants[0].sku } : {}),
    offers
  };
}

export async function generateMetadata({ params }: ProductPageProps): Promise<Metadata> {
  const { locale, slug: raw, productId: rawId } = await params;
  const lang = locale as Lang;
  const slug = String(raw);
  const productId = String(rawId);
  const [shopRes, productRes] = await Promise.all([
    serverFetchShop(slug),
    serverFetchProduct(slug, productId)
  ]);
  if (shopRes.status === 'ok' && productRes.status === 'ok') {
    const product = productRes.product;
    const description = (
      product.description ||
      `${product.name} from ${shopRes.shop.name} — order online with cash on delivery.`
    ).slice(0, 200);
    // AUD-C1-026: only emit an absolute http(s) image. Social crawlers do not
    // resolve metadataBase-relative merchant paths, so a relative entry would
    // 404; fall back to the shop's file-based OG card, which always exists.
    const ogImage = product.images.find(isAbsoluteHttpUrl);
    const shopOgImage = `${SITE_URL}/${lang}/s/${encodeURIComponent(slug)}/opengraph-image`;
    return {
      // absolute opts out of the layout template so the exact-title
      // assertion stays `${product.name} — ${shop.name}` (no brand suffix).
      title: { absolute: `${product.name} — ${shopRes.shop.name}` },
      description,
      alternates: alternatesFor(lang, `/s/${slug}/p/${productId}`),
      openGraph: {
        title: `${product.name} — ${shopRes.shop.name}`,
        description,
        type: 'website',
        images: [ogImage ?? shopOgImage]
      },
      twitter: { card: 'summary_large_image' }
    };
  }
  // cms-005: soft-empty shell (API down) must not be indexed; not_found
  // renders 404 anyway.
  return {
    title: t(lang, 'meta.productFallbackTitle'),
    robots: NOINDEX
  };
}

export default async function ProductPage({ params }: ProductPageProps) {
  const { slug: raw, productId: rawId } = await params;
  const slug = String(raw);
  const productId = String(rawId);

  const shopRes = await serverFetchShop(slug);
  if (shopRes.status === 'not_found') notFound();

  const productRes = await serverFetchProduct(slug, productId);
  if (productRes.status === 'not_found') notFound();

  // On transient failure the shell still renders and ProductDetails fetches
  // on mount — same fallback philosophy as the shop page.
  const product = productRes.status === 'ok' ? productRes.product : null;

  return (
    <>
      {product && (
        <script
          type="application/ld+json"
          // Escape "<" so product text cannot break out of the script tag.
          dangerouslySetInnerHTML={{
            __html: JSON.stringify(buildProductJsonLd(product)).replace(/</g, '\\u003c')
          }}
        />
      )}
      <ProductDetails
        slug={slug}
        productId={productId}
        initialProduct={product}
        shopName={shopRes.status === 'ok' ? shopRes.shop.name : null}
      />
    </>
  );
}
