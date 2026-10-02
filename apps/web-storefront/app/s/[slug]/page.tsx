'use client';

import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { addToCart, loadCart } from '@/lib/cart';
import { formatPaisa, getShop, Product, ShopInfo } from '@/lib/api';

export default function ShopPage() {
  const params = useParams<{ slug: string }>();
  const searchParams = useSearchParams();
  const slug = String(params.slug ?? '');
  const focusProduct = searchParams.get('product');
  const [shop, setShop] = useState<ShopInfo | null>(null);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [cartCount, setCartCount] = useState(0);

  useEffect(() => {
    setCartCount(loadCart(slug).length);
    getShop(slug)
      .then(setShop)
      .catch(() => setError('Shop not found. Is the API running on port 3000?'));
  }, [slug]);

  // FR-MKT-003: deep links from marketplace search scroll to the product.
  useEffect(() => {
    if (!focusProduct || !shop) return;
    const el = document.getElementById('product-' + focusProduct);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.classList.add('highlight');
    }
  }, [focusProduct, shop]);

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
        unitPricePaisa: variant.pricePaisa
      },
      slug
    );
    setCartCount(loadCart(slug).length);
  };

  if (error) return <main className="container"><p className="error">{error}</p></main>;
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

  return (
    <main className="container">
      <header className="header">
        <span className="brand"><span className="mark">C</span> {shop.name}</span>
        <nav className="links">
          <Link href="/">Shops</Link>
          <Link href={'/s/' + slug + '/checkout'}>Cart ({cartCount})</Link>
        </nav>
      </header>
      <section className="hero">
        <span className="eyebrow">Shop · {shop.city ?? 'Online'}</span>
        <h1>{shop.name}</h1>
        <p>
          {shop.description
            ? shop.description + (shop.city ? ' · ' + shop.city : '')
            : 'Handpicked ' + (shop.city ?? 'local') + ' fashion — browse, order and pay on delivery.'}
          {shop.deliveryNote ? ' · ' + shop.deliveryNote : ''}
        </p>
      </section>
      <div className="grid">
        {shop.featured.map((p) => {
          const variant = p.variants.find((v) => v.id === selected[p.id]) ?? p.variants[0];
          return (
            <div className="card" key={p.id} id={'product-' + p.id}>
              {p.images?.[0] ? (
                <img className="card-img" src={p.images[0]} alt={p.name} />
              ) : (
                <div className="ph">{variant?.sku ?? p.name}</div>
              )}
              <h3>{p.name}</h3>
              <span className="price">{variant ? formatPaisa(variant.pricePaisa) : ''}</span>
              {variant && (
                <select
                  value={variant.id}
                  onChange={(e) => setSelected({ ...selected, [p.id]: e.target.value })}
                >
                  {p.variants.map((v) => (
                    <option key={v.id} value={v.id}>
                      {[v.size, v.color].filter(Boolean).join(' · ')} — {formatPaisa(v.pricePaisa)}
                    </option>
                  ))}
                </select>
              )}
              <span className="muted">
                {variant && variant.stock > 0 ? variant.stock + ' in stock' : 'Out of stock'}
              </span>
              <button
                className="btn"
                disabled={!variant || variant.stock === 0}
                onClick={() => add(p)}
              >
                Add to cart
              </button>
            </div>
          );
        })}
      </div>
    </main>
  );
}
