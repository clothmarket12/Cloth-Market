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
          <span className="brand">ClothMarket</span>
        </header>
        <section className="hero">
          <h1 className="ok">Order placed 🎉</h1>
          <p>
            Order number: <strong>{order.number}</strong> · {formatPaisa(order.totalPaisa)}
          </p>
          <Link className="btn" href={'/track?number=' + order.number + '&phone=' + phone}>
            Track this order
          </Link>
          <p>
            <Link href={'/s/' + slug}>← Back to shop</Link>
          </p>
        </section>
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
        <span className="brand">Checkout</span>
        <nav className="links">
          <Link href={'/s/' + slug}>← Shop</Link>
        </nav>
      </header>
      <div className="lines">
        {cart.map((l) => (
          <div className="line" key={l.variantId}>
            <span>
              {l.name} {l.size ? '· ' + l.size : ''} × {l.qty}
            </span>
            <strong>{formatPaisa(l.unitPricePaisa * l.qty)}</strong>
          </div>
        ))}
      </div>
      <p style={{ textAlign: 'right', marginTop: 12 }}>
        Subtotal: <strong>{formatPaisa(total)}</strong>
        {shippingPaisa > 0 && (
          <>
            <br />
            Delivery: <strong>{formatPaisa(shippingPaisa)}</strong>
          </>
        )}
        <br />
        Total: <strong>{formatPaisa(total + shippingPaisa)}</strong>
      </p>
      <div className="form">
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
        <button className="btn" disabled={busy || !name || !phone} onClick={submit}>
          {busy ? 'Placing order…' : 'Place order · ' + formatPaisa(total + shippingPaisa)}
        </button>
      </div>
    </main>
  );
}
