'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { CartLine, clearCart, loadCart, saveCart, updateCartQty } from '@/lib/cart';
import {
  API_BASE,
  calculateOrderTotals,
  formatPaisa,
  getShop,
  getShopProducts,
  normalizePhone,
  TaxClassConfig
} from '@/lib/api';

export default function CheckoutPage() {
  const params = useParams<{ slug: string }>();
  const slug = String(params.slug ?? '');
  const [cart, setCart] = useState<CartLine[]>(() => loadCart(slug));
  const [hydrated, setHydrated] = useState(false);
  const [taxClasses, setTaxClasses] = useState<TaxClassConfig[] | undefined>(undefined);
  const [priceNotice, setPriceNotice] = useState('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  // M-02 / P4-M05 / F-066: one idempotency key per checkout configuration — preserved on 409/429/5xx/network retries.
  const [idemKey, setIdemKey] = useState(() => crypto.randomUUID());
  const [zones, setZones] = useState<
    { id: string; city: string; chargePaisa: number; freeAbovePaisa?: number; deliveryDays: number }[]
  >([]);
  const [zonesLoading, setZonesLoading] = useState(true);
  const [zonesError, setZonesError] = useState('');
  const [zoneId, setZoneId] = useState('');
  const [error, setError] = useState('');
  const [order, setOrder] = useState<{ number: string; totalPaisa: number } | null>(null);
  const [busy, setBusy] = useState(false);

  const loadCheckoutData = useCallback(async () => {
    if (!slug) return;
    const localLines = loadCart(slug);
    setCart(localLines);
    setHydrated(true);
    setZonesLoading(true);
    setZonesError('');
    try {
      const [zonesRes, shopInfo, catalogRes] = await Promise.all([
        fetch(API_BASE + '/s/' + encodeURIComponent(slug) + '/zones'),
        getShop(slug).catch(() => null),
        getShopProducts(slug, 1, 100).catch(() => ({ data: [] }))
      ]);
      if (!zonesRes.ok) {
        throw new Error('Could not load delivery zones');
      }
      const z: unknown = await zonesRes.json();
      const zoneList = Array.isArray(z) ? z : [];
      setZones(zoneList);
      if (zoneList.length === 1 && !zoneId) {
        setZoneId(zoneList[0].id);
      }
      if (shopInfo?.tax_classes) {
        setTaxClasses(shopInfo.tax_classes);
      }
      // F-028: Revalidate cached cart prices, taxClass, and stock against live shop catalog.
      if (localLines.length > 0 && catalogRes.data.length > 0) {
        const variantMap = new Map<string, { pricePaisa: number; stock: number; taxClass?: string; name: string }>();
        for (const prod of catalogRes.data) {
          for (const v of prod.variants) {
            variantMap.set(v.id, {
              pricePaisa: v.pricePaisa,
              stock: v.stock,
              taxClass: prod.taxClass,
              name: prod.name
            });
          }
        }
        let changed = false;
        const refreshed = localLines.map((line) => {
          const live = variantMap.get(line.variantId);
          if (!live) return line;
          if (live.pricePaisa !== line.unitPricePaisa || (live.taxClass ?? 'std') !== (line.taxClass ?? 'std')) {
            changed = true;
          }
          return {
            ...line,
            unitPricePaisa: live.pricePaisa,
            taxClass: live.taxClass ?? line.taxClass ?? 'std',
            maxStock: live.stock
          };
        });
        if (changed) {
          saveCart(refreshed, slug);
          setCart(refreshed);
          setPriceNotice('Cart prices were updated to match the latest shop prices.');
        }
      }
    } catch {
      setZonesError('Unable to load delivery zones. Please retry before placing your order.');
    } finally {
      setZonesLoading(false);
    }
  }, [slug, zoneId]);

  useEffect(() => {
    void loadCheckoutData();
  }, [loadCheckoutData]);

  // F-020: Use unified calculateOrderTotals from @clothmarket/shared with tenant tax_classes.
  const totals = calculateOrderTotals(
    cart.map((l) => ({
      variantId: l.variantId,
      qty: l.qty,
      unitPricePaisa: l.unitPricePaisa,
      taxClass: l.taxClass ?? 'std'
    })),
    taxClasses,
    null
  );
  const total = totals.subtotalPaisa;
  const taxPaisa = totals.taxPaisa;
  const zone = zones.find((z) => z.id === zoneId);
  const shippingPaisa = zone ? (zone.freeAbovePaisa && total >= zone.freeAbovePaisa ? 0 : zone.chargePaisa) : 0;
  const grandTotalPaisa = total + taxPaisa + shippingPaisa;

  const changeQty = (variantId: string, qty: number) => {
    setCart(updateCartQty(variantId, qty, slug));
    setIdemKey(crypto.randomUUID());
  };

  const normalizedPhone = normalizePhone(phone);
  const isPhoneValid = /^\+?[0-9]{10,15}$/.test(normalizedPhone);

  const submit = async () => {
    if (!isPhoneValid) {
      setError('Please enter a valid 11-digit Pakistani phone number (e.g. 03001234567).');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await fetch(API_BASE + '/s/' + encodeURIComponent(slug) + '/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idemKey },
        body: JSON.stringify({
          customer: { name: name.trim(), phone: normalizedPhone, address: address.trim() },
          payment: 'cod',
          zone_id: zoneId || undefined,
          items: cart.map((l) => ({ variantId: l.variantId, qty: l.qty }))
        })
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        const code = typeof body?.code === 'string' ? body.code : '';
        const msg =
          typeof body?.detail === 'string'
            ? body.detail
            : typeof body?.message === 'string'
              ? body.message
              : 'Could not place your order. Please check your details and try again.';
        setError(msg);
        // F-066: Preserve Idempotency-Key on 409 CHECKOUT_IN_PROGRESS, 429, and 5xx so retry deduplicates.
        const preserveKey =
          code === 'CHECKOUT_IN_PROGRESS' || res.status === 429 || res.status >= 500;
        if (!preserveKey) {
          setIdemKey(crypto.randomUUID());
        }
        return;
      }
      setOrder({ number: body.order.number, totalPaisa: body.order.totalPaisa });
      clearCart(slug);
    } catch {
      // Network failure / timeout: preserve idemKey so retry does not create a duplicate order!
      setError('Network error while placing order. Your cart is safe — click Place COD order to retry.');
    } finally {
      setBusy(false);
    }
  };

  if (order) {
    return (
      <main className="container">
        <header className="header">
          <span className="brand"><span className="mark">C</span> ClothMarket</span>
          <nav className="links">
            <Link href={'/s/' + encodeURIComponent(slug)}>← Back to shop</Link>
          </nav>
        </header>
        <div className="success-wrap">
          <div className="tick">✓</div>
          <h1>Order placed 🎉</h1>
          <p style={{ margin: '10px 0 4px' }}>
            Order <strong>{order.number}</strong> · Total <strong>{formatPaisa(order.totalPaisa)}</strong> (COD)
          </p>
          <p className="muted">We&apos;ve sent a confirmation. Track it any time.</p>
          <div className="row" style={{ justifyContent: 'center', marginTop: 18 }}>
            <Link
              className="btn"
              href={
                '/track?number=' +
                encodeURIComponent(order.number) +
                '&phone=' +
                encodeURIComponent(normalizedPhone) +
                '&slug=' +
                encodeURIComponent(slug)
              }
            >
              Track order
            </Link>
            <Link className="btn ghost" href={'/s/' + encodeURIComponent(slug)}>
              Keep shopping
            </Link>
          </div>
        </div>
      </main>
    );
  }

  if (!hydrated) {
    return (
      <main className="container">
        <p className="muted">Loading your cart…</p>
      </main>
    );
  }

  if (cart.length === 0) {
    return (
      <main className="container">
        <p>Your cart is empty.</p>
        <Link className="btn" href={'/s/' + encodeURIComponent(slug)}>Browse products</Link>
      </main>
    );
  }

  return (
    <main className="container">
      <header className="header">
        <span className="brand"><span className="mark">C</span> Checkout</span>
        <nav className="links">
          <Link href={'/s/' + encodeURIComponent(slug)}>← Shop</Link>
        </nav>
      </header>

      <div className="steps">
        <span className="s on"><span className="n">1</span> Delivery</span>
        <span className="sep"></span>
        <span className="s"><span className="n">2</span> Payment</span>
        <span className="sep"></span>
        <span className="s"><span className="n">3</span> Confirmation</span>
      </div>

      {priceNotice && (
        <div className="notice info" style={{ marginBottom: 16 }}>
          <span>{priceNotice}</span>
        </div>
      )}

      {zonesError && (
        <div className="notice warn" style={{ marginBottom: 16, justifyContent: 'space-between', alignItems: 'center' }}>
          <span>{zonesError}</span>
          <button type="button" className="btn small ghost" onClick={() => void loadCheckoutData()}>
            Retry
          </button>
        </div>
      )}

      <form
        className="checkout-layout"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div>
          <div className="form" style={{ maxWidth: 'none' }}>
            <h3 style={{ marginBottom: 4 }}>Delivery details</h3>
            <label>
              Name
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Ahmed Khan" required />
            </label>
            <label>
              Phone
              <input
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="03001234567"
                inputMode="tel"
                required
              />
            </label>
            <label>
              Delivery address
              <input
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="House, street, city"
                required
              />
            </label>
            <label>
              Delivery zone
              <select
                value={zoneId}
                onChange={(e) => setZoneId(e.target.value)}
                disabled={zonesLoading || !!zonesError}
              >
                <option value="">
                  {zonesLoading ? 'Loading delivery zones…' : zones.length === 0 ? 'Standard delivery' : 'Select a delivery zone'}
                </option>
                {zones.map((z) => (
                  <option key={z.id} value={z.id}>
                    {z.city} ({z.deliveryDays}d) — {formatPaisa(z.chargePaisa)}
                    {z.freeAbovePaisa ? ' · free above ' + formatPaisa(z.freeAbovePaisa) : ''}
                  </option>
                ))}
              </select>
            </label>
            {error && <p className="error">{error}</p>}
          </div>

          <div className="form" style={{ maxWidth: 'none', marginTop: 16 }}>
            <h3 style={{ marginBottom: 4 }}>Payment</h3>
            <div className="pay-opt sel">
              <span className="ic">COD</span>
              <span>
                <b>Cash on delivery</b>
                <span className="muted">Pay the rider when it arrives — most popular</span>
              </span>
            </div>
          </div>
        </div>

        <aside className="card summary">
          <h3>Order summary</h3>
          <div className="lines">
            {cart.map((l) => (
              <div className="line" key={l.variantId} style={{ border: 'none', background: 'transparent', padding: '8px 0' }}>
                <span style={{ fontSize: 13.5 }}>
                  {l.name} {l.size ? '· ' + l.size : ''}
                </span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <button
                    type="button"
                    aria-label={`Decrease quantity for ${l.name}`}
                    className="btn ghost"
                    style={{ padding: '2px 8px' }}
                    onClick={() => changeQty(l.variantId, l.qty - 1)}
                  >
                    −
                  </button>
                  <span>{l.qty}</span>
                  <button
                    type="button"
                    aria-label={`Increase quantity for ${l.name}`}
                    className="btn ghost"
                    style={{ padding: '2px 8px' }}
                    disabled={l.maxStock !== undefined && l.qty >= l.maxStock}
                    onClick={() => changeQty(l.variantId, l.qty + 1)}
                  >
                    +
                  </button>
                  <strong>{formatPaisa(l.unitPricePaisa * l.qty)}</strong>
                </span>
              </div>
            ))}
          </div>
          <div className="sum-row"><span>Subtotal</span><span>{formatPaisa(total)}</span></div>
          {taxPaisa > 0 && (
            <div className="sum-row"><span>Tax (GST)</span><span>{formatPaisa(taxPaisa)}</span></div>
          )}
          {shippingPaisa > 0 && (
            <div className="sum-row"><span>Delivery</span><span>{formatPaisa(shippingPaisa)}</span></div>
          )}
          <div className="sum-row grand"><span>Total</span><span>{formatPaisa(grandTotalPaisa)}</span></div>
          <div className="notice info" style={{ margin: '12px 0' }}>
            <span>💬</span>
            <span className="small">You&apos;ll get an order-confirmation SMS and a live tracking link.</span>
          </div>
          <button
            type="submit"
            className="btn"
            style={{ width: '100%' }}
            disabled={
              busy ||
              zonesLoading ||
              !!zonesError ||
              !name.trim() ||
              !phone.trim() ||
              address.trim().length < 3 ||
              (zones.length > 0 && !zoneId)
            }
          >
            {busy ? 'Placing order…' : 'Place COD order · ' + formatPaisa(grandTotalPaisa)}
          </button>
          <p className="muted" style={{ textAlign: 'center', marginTop: 10 }}>
            By ordering you agree to the shop&apos;s return policy (7 days from delivery).
          </p>
        </aside>
      </form>
    </main>
  );
}
