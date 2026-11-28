// Server-rendered product page (cms-007): each product gets its own crawlable
// URL with per-product <title>/description/OG metadata and Product/Offer
// JSON-LD (price in PKR, availability from variant stock). Interactive parts
// (variant picker, add-to-cart) hydrate via ProductDetails with the same data
// as props, mirroring the shop page's SSR + client pattern.
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import ProductDetails from './ProductDetails';
import { Product } from '@/lib/api';
import { serverFetchProduct, serverFetchShop } from '@/lib/server-catalog';

export const revalidate = 60;

// Review fix: tolerate an unset or invalid NEXT_PUBLIC_SITE_URL without 500ing.
function resolveSiteUrl(): string {
  const raw = process.env.NEXT_PUBLIC_SITE_URL ?? '';
  try {
    const u = new URL(raw || 'https://clothmarket.pk');
    return u.toString().replace(/\/$/, '');
  } catch {
    return 'https://clothmarket.pk';
  }
}

const SITE_URL = resolveSiteUrl();

type ProductPageProps = {
  params: Promise<{ slug: string; productId: string }>;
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
  const { slug: raw, productId: rawId } = await params;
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
    return {
      metadataBase: new URL(SITE_URL),
      title: `${product.name} — ${shopRes.shop.name}`,
      description,
      openGraph: {
        title: `${product.name} — ${shopRes.shop.name}`,
        description,
        type: 'website',
        ...(product.images[0] ? { images: [product.images[0]] } : {})
      }
    };
  }
  return { title: 'Product — ClothMarket' };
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
