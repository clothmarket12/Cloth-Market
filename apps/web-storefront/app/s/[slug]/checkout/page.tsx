'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { clearCart, loadCart } from '@/lib/cart';
import { API_BASE, formatPaisa } from '@/lib/api';

export default function CheckoutPage() {
  const params = useParams<{ slug: string }>();
  const slug = String(params.slug ?? '');
  const [cart, setCart] = useState(loadCart());
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  // M-02: one idempotency key per checkout attempt — replays/retries return
  // the original order instead of creating duplicates.
  const [idemKey] = useState(() => crypto.randomUUID());
  const [zones, setZones] = useState<
    { id: string; city: string; chargePaisa: number; freeAbovePaisa?: number; deliveryDays: number }[]
  >([]);
  const [zoneId, setZoneId] = useState('');
  const [error, setError] = useState('');
  const [order, setOrder] = useState<{ number: string; totalPaisa: number } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setCart(loadCart(slug));
    fetch(API_BASE + '/s/' + slug + '/zones')
      .then((r) => r.json())
      .then(setZones)
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug]);

  const total = cart.reduce((sum, l) => sum + l.unitPricePaisa * l.qty, 0);
  const zone = zones.find((z) => z.id === zoneId);
  const shippingPaisa = zone ? (zone.freeAbovePaisa && total >= zone.freeAbovePaisa ? 0 : zone.chargePaisa) : 0;

  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await fetch(API_BASE + '/s/' + slug + '/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idemKey },
        body: JSON.stringify({
          customer: { name, phone, address },
          payment: 'cod',
          zone_id: zoneId || undefined,
          items: cart.map((l) => ({ variantId: l.variantId, qty: l.qty }))
        })
      });
      const body = await res.json();
      if (!res.ok) {
        setError(typeof body.message === 'string' ? body.message : JSON.stringify(body));
        return;
      }
      setOrder({ number: body.order.number, totalPaisa: body.order.totalPaisa });
      clearCart(slug);
    } catch {
      setError('Checkout failed. Is the API running on port 3000?');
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
            <Link href={'/s/' + slug}>← Back to shop</Link>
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
            <Link className="btn" href={'/track?number=' + order.number + '&phone=' + phone}>
              Track order
            </Link>
            <Link className="btn ghost" href={'/s/' + slug}>
              Keep shopping
            </Link>
          </div>
        </div>
      </main>
    );
  }

  if (cart.length === 0) {
    return (
      <main className="container">
        <p>Your cart is empty.</p>
        <Link className="btn" href={'/s/' + slug}>Browse products</Link>
      </main>
    );
  }

  return (
    <main className="container">
      <header className="header">
        <span className="brand"><span className="mark">C</span> Checkout</span>
        <nav className="links">
          <Link href={'/s/' + slug}>← Shop</Link>
        </nav>
      </header>

      <div className="steps">
        <span className="s on"><span className="n">1</span> Delivery</span>
        <span className="sep"></span>
        <span className="s"><span className="n">2</span> Payment</span>
        <span className="sep"></span>
        <span className="s"><span className="n">3</span> Confirmation</span>
      </div>

      <div className="checkout-layout">
        <div>
          <div className="form" style={{ maxWidth: 'none' }}>
            <h3 style={{ marginBottom: 4 }}>Delivery details</h3>
            <label>
              Name
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Ahmed Khan" />
            </label>
            <label>
              Phone
              <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="03001234567" />
            </label>
            <label>
              Delivery address
              <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="House, street, city" />
            </label>
            <label>
              Delivery zone
              <select value={zoneId} onChange={(e) => setZoneId(e.target.value)}>
                <option value="">Select a delivery zone</option>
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
                  {l.name} {l.size ? '· ' + l.size : ''} × {l.qty}
                </span>
                <strong>{formatPaisa(l.unitPricePaisa * l.qty)}</strong>
              </div>
            ))}
          </div>
          <div className="sum-row"><span>Subtotal</span><span>{formatPaisa(total)}</span></div>
          {shippingPaisa > 0 && (
            <div className="sum-row"><span>Delivery</span><span>{formatPaisa(shippingPaisa)}</span></div>
          )}
          <div className="sum-row grand"><span>Total</span><span>{formatPaisa(total + shippingPaisa)}</span></div>
          <div className="notice info" style={{ margin: '12px 0' }}>
            <span>💬</span>
            <span className="small">You&apos;ll get an order-confirmation SMS and a live tracking link.</span>
          </div>
          <button className="btn" style={{ width: '100%' }} disabled={busy || !name || !phone} onClick={submit}>
            {busy ? 'Placing order…' : 'Place COD order · ' + formatPaisa(total + shippingPaisa)}
          </button>
          <p className="muted" style={{ textAlign: 'center', marginTop: 10 }}>
            By ordering you agree to the shop&apos;s return policy (7 days).
          </p>
        </aside>
      </div>
    </main>
  );
}
