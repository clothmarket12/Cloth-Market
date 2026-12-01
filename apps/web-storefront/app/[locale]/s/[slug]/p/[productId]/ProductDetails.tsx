'use client';

import LocaleLink from '@/app/components/LocaleLink';
import Notice, { LiveStatus } from '@/app/components/Notice';
import { useCallback, useEffect, useState } from 'react';
import LangToggle from '../../../../../components/LangToggle';
import CardImage from '../../../../../components/CardImage';
import { addToCart, loadCart } from '@/lib/cart';
import { formatPaisa, getShopProduct, Product } from '@/lib/api';
import { Ltr, useI18n } from '@/lib/i18n';

/**
 * Interactive product detail panel. The server page renders the first paint
 * (product data, per-product metadata, JSON-LD) and passes it here as props;
 * this component hydrates and owns variant selection and cart actions. When
 * the server could not reach the API, it fetches the product on mount.
 */
export default function ProductDetails(props: {
  slug: string;
  productId: string;
  initialProduct: Product | null;
  shopName: string | null;
}) {
  const { slug, productId, initialProduct, shopName } = props;
  const { t } = useI18n();
  const [product, setProduct] = useState<Product | null>(initialProduct);
  const [selectedVariantId, setSelectedVariantId] = useState(
    initialProduct?.variants[0]?.id ?? ''
  );
  const [cartCount, setCartCount] = useState(0);
  const [error, setError] = useState('');
  // AUD-C2-019: a 404 (deleted/hidden product) is a terminal not-found state,
  // distinct from the retryable outage state below.
  const [notFound, setNotFound] = useState(false);
  const [brokenImage, setBrokenImage] = useState(false);

  const fetchProduct = useCallback(async () => {
    setError('');
    setNotFound(false);
    try {
      const p = await getShopProduct(slug, productId);
      setProduct(p);
      setSelectedVariantId((current) => current || p.variants[0]?.id || '');
    } catch (err) {
      if (err instanceof Error && err.message === 'PRODUCT_NOT_FOUND') {
        setNotFound(true);
        setError(t('notFound.body'));
      } else {
        setError(t('shop.loadFailed'));
      }
    }
  }, [slug, productId, t]);

  useEffect(() => {
    setCartCount(loadCart(slug).length);
    // Skip the client fetch when the server already seeded the product (SSR).
    if (!initialProduct) void fetchProduct();
  }, [slug, initialProduct, fetchProduct]);

  const variant =
    product?.variants.find((v) => v.id === selectedVariantId) ?? product?.variants[0];

  const add = () => {
    if (!product || !variant) return;
    addToCart(
      {
        variantId: variant.id,
        sku: variant.sku,
        name: product.name,
        size: variant.size,
        color: variant.color,
        qty: 1,
        unitPricePaisa: variant.pricePaisa,
        taxClass: product.taxClass ?? 'std',
        maxStock: variant.stock
      },
      slug
    );
    setCartCount(loadCart(slug).length);
  };

  return (
    <main className="container">
      <header className="header">
        <span className="brand">
          <span className="mark">C</span>
          {shopName ?? ''}
        </span>
        <nav className="links">
          <LocaleLink href="/">{t('nav.shops')}</LocaleLink>
          <LocaleLink href={'/s/' + encodeURIComponent(slug)}>{t('checkout.backToShop')}</LocaleLink>
          <LocaleLink href={'/s/' + encodeURIComponent(slug) + '/checkout'}>
            {t('nav.cart', { count: cartCount })}
          </LocaleLink>
          {/* SYS-UX-001 / SYS2-SF-004: announce cart-count changes on
              add-to-cart via the shared off-screen live region. */}
          <LiveStatus>{t('nav.cart', { count: cartCount })}</LiveStatus>
          <LangToggle />
        </nav>
      </header>

      {error && !product && (
        <Notice kind="warn" role="alert" style={{ marginTop: 24, justifyContent: 'space-between' }}>
          <span>{error}</span>
          <div className="row">
            {/* A not-found product has nothing to retry; only outages do. */}
            {!notFound && (
              <button type="button" className="btn small" onClick={() => void fetchProduct()}>
                {t('common.retry')}
              </button>
            )}
            <LocaleLink className="btn small ghost" href={'/s/' + encodeURIComponent(slug)}>
              {t('checkout.backToShop')}
            </LocaleLink>
          </div>
        </Notice>
      )}

      {!product && !error && (
        <div className="grid" style={{ marginTop: 28 }}>
          <div className="sk-card">
            <div className="sk sk-img" />
            <div className="sk sk-line" />
            <div className="sk sk-line short" />
          </div>
        </div>
      )}

      {product && (
        <div className="card" style={{ marginTop: 28, maxWidth: 480 }}>
          {product.images?.[0] && !brokenImage ? (
            <div className="card-img-box">
              <CardImage
                src={product.images[0]}
                alt={product.name}
                onBroken={() => setBrokenImage(true)}
              />
            </div>
          ) : (
            <div className="ph">{variant?.sku ?? product.name}</div>
          )}
          {product.brand && (
            <span className="muted" style={{ fontSize: 12, fontWeight: 700 }}>
              {product.brand}
            </span>
          )}
          <h1>{product.name}</h1>
          {product.description && <p className="muted" style={{ margin: 0 }}>{product.description}</p>}
          <div className="row" style={{ gap: 8 }}>
            <span className="price">
              <Ltr>{variant ? formatPaisa(variant.pricePaisa) : ''}</Ltr>
            </span>
            {variant?.compareAtPaisa && variant.compareAtPaisa > variant.pricePaisa && (
              <span className="muted" style={{ textDecoration: 'line-through' }}>
                <Ltr>{formatPaisa(variant.compareAtPaisa)}</Ltr>
              </span>
            )}
          </div>
          {variant && (
            <select
              aria-label={t('shop.selectVariant', { name: product.name })}
              value={variant.id}
              onChange={(e) => setSelectedVariantId(e.target.value)}
            >
              {product.variants.map((v) => (
                <option key={v.id} value={v.id}>
                  {[v.size, v.color].filter(Boolean).join(' · ') || v.sku} —{' '}
                  <Ltr>{formatPaisa(v.pricePaisa)}</Ltr>
                </option>
              ))}
            </select>
          )}
          <span className="muted">
            {variant && variant.stock > 0
              ? t('shop.inStock', { count: variant.stock })
              : t('shop.outOfStock')}
          </span>
          <button
            type="button"
            className="btn"
            disabled={!variant || variant.stock <= 0}
            onClick={add}
          >
            {t('shop.addToCart')}
          </button>
        </div>
      )}
    </main>
  );
}
