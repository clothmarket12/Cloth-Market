'use client';

import LocaleLink from '@/app/components/LocaleLink';
import Notice, { LiveStatus } from '@/app/components/Notice';
import { useCallback, useEffect, useState } from 'react';
import LangToggle from '../../../components/LangToggle';
import CardImage from '../../../components/CardImage';
import { Ltr, useI18n } from '@/lib/i18n';
import { addToCart, loadCart } from '@/lib/cart';
import { formatPaisa, getShop, getShopProducts, Product, ShopInfo } from '@/lib/api';
import ReportForm from './ReportForm';

const PAGE_SIZE = 24;

/**
 * Interactive shop browser. The server page (page.tsx) renders the first paint
 * (shop header + first catalog page) and passes it here as props; this
 * component hydrates and owns search, filters, pagination, and cart actions.
 */
export default function ShopBrowser(props: {
  slug: string;
  initialShop: ShopInfo | null;
  initialProducts: Product[] | null;
  initialTotal: number;
}) {
  const { slug, initialShop, initialProducts, initialTotal } = props;
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(initialTotal);
  const [shop, setShop] = useState<ShopInfo | null>(initialShop);
  const [catalog, setCatalog] = useState<Product[]>(initialProducts ?? []);
  const [error, setError] = useState('');
  const [catalogError, setCatalogError] = useState('');
  const [notFound, setNotFound] = useState(false);
  const [loadingProducts, setLoadingProducts] = useState(false);
  // AUD-C1-020: bumped by the catalog retry button to re-run the fetch effect.
  const [productsReload, setProductsReload] = useState(0);
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [cartCount, setCartCount] = useState(0);
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});

  // Skip the first client-side products fetch when the server already seeded
  // the first page (SSR). Search/filter/pagination still fetch as before.
  const [skipInitialProducts] = useState(() => initialProducts != null);

  // cms-004: ?q= deep links seed the filter client-side (the server page no
  // longer reads searchParams, keeping the route static/ISR). One-shot read
  // of window.location per the Next docs (an event-handler/mount read avoids
  // useSearchParams, which suspends during prerendering); hydration-safe
  // (effect-only), the server HTML initializes the input to ''.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get('q');
    if (q) {
      setQuery(q);
      setDebouncedQuery(q);
    }
  }, []);

  // F-066: Debounce search input by 250ms so typing does not fire duplicate API calls per keystroke.
  useEffect(() => {
    const timer = setTimeout(() => {
      setPage(1);
      setDebouncedQuery(query);
    }, 250);
    return () => clearTimeout(timer);
  }, [query]);

  const loadShopDetails = useCallback(async (signal?: AbortSignal) => {
    if (!slug) return;
    setError('');
    setNotFound(false);
    try {
      const s = await getShop(slug, signal);
      setShop(s);
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return;
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'SHOP_NOT_FOUND') {
        setNotFound(true);
        setError(t('shop.notFound'));
      } else {
        setError(t('shop.loadFailed'));
      }
    }
  }, [slug, t]);

  // Fetch shop metadata once per slug change — unless the server already
  // seeded it (SSR first paint).
  useEffect(() => {
    setCartCount(loadCart(slug).length);
    if (initialShop) return;
    const ctrl = new AbortController();
    void loadShopDetails(ctrl.signal);
    return () => ctrl.abort();
  }, [slug, loadShopDetails, initialShop]);

  // Fetch paginated products when slug, debouncedQuery, categoryId, or page changes.
  useEffect(() => {
    if (!slug || notFound) return;
    const ctrl = new AbortController();
    setCatalogError('');
    if (skipInitialProducts && page === 1 && !debouncedQuery && !categoryId) {
      // Server seeded the unfiltered first page. SYS3-WEB-001: returning to
      // no-filter (category -> "All", or search -> clear) must also restore
      // the seeded list/total — the previous filtered fetch mutated `catalog`,
      // so without this the grid keeps showing the stale filtered result while
      // "All" renders active. setLoadingProducts(false) also covers a filtered
      // fetch aborted mid-flight by the transition.
      setCatalog(initialProducts ?? []);
      setTotal(initialTotal);
      setLoadingProducts(false);
      return;
    }
    setLoadingProducts(true);
    getShopProducts(slug, page, PAGE_SIZE, debouncedQuery, categoryId, ctrl.signal)
      .then((p) => {
        if (ctrl.signal.aborted) return;
        const list = p.data ?? [];
        setTotal(p.meta?.total ?? list.length);
        setCatalog((prev) => (page === 1 ? list : [...prev, ...list.filter((item) => !prev.some((x) => x.id === item.id))]));
      })
      .catch(() => {
        // AUD-C1-020: a caller abort is a supersede, not a failure; any other
        // rejection (HTTP error, network, timeout) gets an error + retry state
        // so an outage is not rendered as an empty shop.
        if (ctrl.signal.aborted) return;
        setCatalogError(t('shop.loadFailed'));
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoadingProducts(false);
      });
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug, debouncedQuery, categoryId, page, notFound, skipInitialProducts, productsReload]);

  const add = (p: Product) => {
    const variant = p.variants.find((v) => v.id === selected[p.id]) ?? p.variants[0];
    if (!variant) return;
    addToCart(
      {
        variantId: variant.id,
        sku: variant.sku,
        name: p.name,
        size: variant.size,
        color: variant.color,
        qty: 1,
        unitPricePaisa: variant.pricePaisa,
        taxClass: p.taxClass ?? 'std',
        maxStock: variant.stock
      },
      slug
    );
    setCartCount(loadCart(slug).length);
  };

  if (error) {
    return (
      <main className="container">
        <div className="notice warn" style={{ marginTop: 24, justifyContent: 'space-between', alignItems: 'center' }}>
          <span>{error}</span>
          <div className="row">
            {!notFound && (
              <button type="button" className="btn small" onClick={() => void loadShopDetails()}>
                {t('common.retry')}
              </button>
            )}
            <LocaleLink className="btn small ghost" href="/">
              {t('nav.browseShops')}
            </LocaleLink>
          </div>
        </div>
      </main>
    );
  }
  if (!shop)
    return (
      <main className="container">
        <div className="sk sk-line" style={{ height: 28, width: 240, margin: '28px 0 10px' }} />
        <div className="sk sk-line short" style={{ marginBottom: 24 }} />
        <div className="grid">
          {Array.from({ length: 6 }).map((_, i) => (
            <div className="sk-card" key={i}>
              <div className="sk sk-img" />
              <div className="sk sk-line" />
              <div className="sk sk-line short" />
            </div>
          ))}
        </div>
      </main>
    );

  const visibleProducts =
    debouncedQuery.trim() || categoryId
      ? catalog
      : catalog.length > 0
        ? catalog
        : shop.featured;

  return (
    <main className="container">
      <header className="header">
        <span className="brand"><span className="mark">C</span> {shop.name}</span>
        <nav className="links">
          <LocaleLink href="/">{t('nav.shops')}</LocaleLink>
          <LocaleLink href="/track">{t('nav.trackOrder')}</LocaleLink>
          <LocaleLink href={'/s/' + encodeURIComponent(slug) + '/checkout'}>
            {t('nav.cart', { count: cartCount })}
          </LocaleLink>
          {/* SYS-UX-001 / SYS2-SF-004: announce cart-count changes politely via
              the shared off-screen live region (the link label itself is not a
              live region, so its accessible name stays clean). */}
          <LiveStatus>{t('nav.cart', { count: cartCount })}</LiveStatus>
          <LangToggle />
        </nav>
      </header>
      <section className="hero">
        <span className="eyebrow">{t('shop.eyebrow', { city: shop.city ?? t('shop.online') })}</span>
        <h1>{shop.name}</h1>
        <p>
          {shop.description
            ? shop.description + (shop.city ? ' · ' + shop.city : '')
            : t('shop.fallback', { city: shop.city ?? t('shop.local') })}
          {shop.deliveryNote ? ' · ' + shop.deliveryNote : ''}
        </p>
        {/* E14 (CM-077): shop-level content report. */}
        <div style={{ marginTop: 2, marginBottom: 8 }}>
          <ReportForm
            targetType="shop"
            targetId={slug}
            targetLabel={shop.name}
            triggerLabel={t('shop.reportShop')}
          />
        </div>
        <form
          className="search-row"
          style={{ marginTop: 14, maxWidth: 420 }}
          onSubmit={(e) => {
            e.preventDefault();
            setPage(1);
            setDebouncedQuery(query);
          }}
        >
          <input
            aria-label={t('shop.filterAria')}
            placeholder={t('shop.filterPlaceholder')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button
              type="button"
              className="btn small"
              onClick={() => {
                setQuery('');
                setDebouncedQuery('');
                setPage(1);
              }}
            >
              {t('shop.clear')}
            </button>
          )}
        </form>
        {Array.isArray(shop.category_items) && shop.category_items.length > 0 && (
          <div className="chips" style={{ marginTop: 12 }}>
            <button
              type="button"
              className="chip"
              style={categoryId === '' ? { borderColor: 'var(--primary)', color: 'var(--primary-strong)' } : undefined}
              onClick={() => {
                setCategoryId('');
                setPage(1);
              }}
            >
              {t('shop.all')}
            </button>
            {shop.category_items.map((cat) => (
              <button
                type="button"
                key={cat.id}
                className="chip"
                style={categoryId === cat.id ? { borderColor: 'var(--primary)', color: 'var(--primary-strong)' } : undefined}
                onClick={() => {
                  setCategoryId(cat.id);
                  setPage(1);
                }}
              >
                {cat.name}
              </button>
            ))}
          </div>
        )}
      </section>
      {catalogError && (
        <Notice
          kind="warn"
          role="alert"
          style={{ marginTop: 16, marginBottom: 16, justifyContent: 'space-between', alignItems: 'center' }}
        >
          <span>{catalogError}</span>
          <button
            type="button"
            className="btn small ghost"
            onClick={() => setProductsReload((n) => n + 1)}
          >
            {t('common.retry')}
          </button>
        </Notice>
      )}
      {!catalogError && visibleProducts.length === 0 && !loadingProducts && (
        <p className="muted" style={{ marginBottom: 24 }}>{t('shop.noProducts')}</p>
      )}
      {/* SYS-UX-010: give the product grid an h2 so card h3s do not skip a level. */}
      <h2 className="products-heading">{t('shop.products')}</h2>
      <div className="grid">
        {visibleProducts.map((p) => {
          const variant = p.variants.find((v) => v.id === selected[p.id]) ?? p.variants[0];
          return (
            <div className="card" key={p.id} id={'product-' + p.id}>
              {/* cms-007: card image and title link to the dedicated product
                  page so catalog URLs are crawlable and shareable. */}
              <LocaleLink
                className="card-link"
                href={'/s/' + encodeURIComponent(slug) + '/p/' + encodeURIComponent(p.id)}
              >
                {p.images?.[0] && !brokenImages[p.id] ? (
                  <div className="card-img-box">
                    <CardImage
                      src={p.images[0]}
                      alt={p.name}
                      onBroken={() => setBrokenImages((prev) => ({ ...prev, [p.id]: true }))}
                    />
                  </div>
                ) : (
                  <div className="ph">{variant?.sku ?? p.name}</div>
                )}
              </LocaleLink>
              {p.brand && <span className="muted" style={{ fontSize: 12, fontWeight: 700 }}>{p.brand}</span>}
              <h3>
                <LocaleLink href={'/s/' + encodeURIComponent(slug) + '/p/' + encodeURIComponent(p.id)}>
                  {p.name}
                </LocaleLink>
              </h3>
              {p.description && <p className="muted" style={{ margin: 0 }}>{p.description}</p>}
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
                  aria-label={t('shop.selectVariant', { name: p.name })}
                  value={variant.id}
                  onChange={(e) => setSelected({ ...selected, [p.id]: e.target.value })}
                >
                  {p.variants.map((v) => (
                    <option key={v.id} value={v.id}>
                      {[v.size, v.color].filter(Boolean).join(' · ') || v.sku} — <Ltr>{formatPaisa(v.pricePaisa)}</Ltr>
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
                onClick={() => add(p)}
              >
                {t('shop.addToCart')}
              </button>
              {/* E14 (CM-077): product-level content report. */}
              <ReportForm
                targetType="product"
                targetId={p.id}
                targetLabel={p.name}
                triggerLabel={t('shop.reportProduct')}
              />
            </div>
          );
        })}
      </div>
      {total > catalog.length && (
        <div style={{ textAlign: 'center', marginTop: 24 }}>
          <button
            type="button"
            className="btn ghost"
            disabled={loadingProducts}
            onClick={() => setPage((p) => p + 1)}
          >
            {loadingProducts ? t('common.loading') : t('shop.loadMore', { shown: catalog.length, total })}
          </button>
        </div>
      )}
    </main>
  );
}
