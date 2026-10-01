import { useState } from 'react';
import { api, formatPaisa } from '../lib/api';
import type { CartLine, Product } from '../lib/api';

interface CheckoutResult {
  order: { number: string; totalPaisa: number };
  invoice: { number: string };
  change_due_paisa: number;
}

export default function PosScreen() {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Product[]>([]);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [discount, setDiscount] = useState<{ type: 'percent' | 'amount'; value: number }>({ type: 'percent', value: 0 });
  const [customer, setCustomer] = useState('');
  const [received, setReceived] = useState('');
  const [done, setDone] = useState<CheckoutResult | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const search = async () => {
    try {
      const res = await api<{ data: Product[] }>(
        '/products?search=' + encodeURIComponent(query) + '&status=active'
      );
      setResults(res.data);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const add = (p: Product) => {
    const variant = p.variants.find((v) => v.id === selected[p.id]) ?? p.variants[0];
    if (!variant) return;
    setCart((c) => {
      const found = c.find((l) => l.variantId === variant.id);
      if (found) return c.map((l) => (l.variantId === variant.id ? { ...l, qty: l.qty + 1 } : l));
      return [...c, { variantId: variant.id, name: p.name, sku: variant.sku, qty: 1, unitPricePaisa: variant.pricePaisa }];
    });
  };

  const setQty = (variantId: string, qty: number) => {
    setCart((c) => (qty <= 0 ? c.filter((l) => l.variantId !== variantId) : c.map((l) => (l.variantId === variantId ? { ...l, qty } : l))));
  };

  const subtotal = cart.reduce((s, l) => s + l.unitPricePaisa * l.qty, 0);
  // Amount discounts are entered in rupees and converted to paisa (server
  // contract: value is always paisa).
  const discountPaisa = discount.type === 'percent' ? Math.round((subtotal * discount.value) / 100) : Math.min(discount.value * 100, subtotal);
  const total = subtotal - discountPaisa;
  const receivedPaisa = Number(received) * 100 || 0;

  const checkout = async () => {
    setBusy(true);
    setError('');
    try {
      // The web dashboard mirrors the mobile flow: server cart → items →
      // discount → customer → checkout (atomic on the server).
      const cartRes = await api<{ id: string }>('/pos/carts', 'POST', { device_id: 'web-dashboard' });
      for (const line of cart) {
        await api('/pos/carts/' + cartRes.id + '/items', 'POST', { variantId: line.variantId, qty: line.qty });
      }
      if (discount.value > 0) {
        // BR-10: above-threshold discounts need a PIN-verified elevation token.
        let elevationToken = '';
        for (let attempt = 0; ; attempt += 1) {
          try {
            await api(
              '/pos/carts/' + cartRes.id + '/discount',
              'POST',
              {
                type: discount.type,
                value: discount.type === 'percent' ? discount.value : discount.value * 100
              },
              elevationToken ? { 'X-Elevation-Token': elevationToken } : {}
            );
            break;
          } catch (e) {
            const err = e as { code?: string };
            if (err.code !== 'PIN_REQUIRED' || attempt >= 2) throw e;
            const phone = window.prompt('Staff PIN: phone for OTP (dev flow)', '');
            if (!phone) throw e;
            const pin = window.prompt('Staff PIN: 6-digit code', '');
            if (!pin) throw e;
            const v = await api<{ elevation_token: string }>('/auth/pin/verify', 'POST', { phone, pin, purpose: 'pos_sensitive' });
            elevationToken = v.elevation_token;
          }
        }
      }
      if (customer) {
        await api('/pos/carts/' + cartRes.id + '/customer', 'POST', { phone: customer });
      }
      const co = await api<CheckoutResult>(
        '/pos/carts/' + cartRes.id + '/checkout',
        'POST',
        { payments: [{ method: 'cash', amountPaisa: Math.max(receivedPaisa, total) }] },
        { 'Idempotency-Key': crypto.randomUUID() }
      );
      setDone(co);
      setCart([]);
      setReceived('');
      setDiscount({ type: 'percent', value: 0 });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const quickCash = [500, 1000, 2000, 5000].map((n) => n * 100);
  const change = receivedPaisa - total;

  if (done) {
    return (
      <div>
        <h2 className="ok">Sale complete 🎉</h2>
        <p>Order: <strong>{done.order.number}</strong> · Invoice: <strong>{done.invoice.number}</strong></p>
        <p>Total: {formatPaisa(done.order.totalPaisa)} · Change due: {formatPaisa(done.change_due_paisa)}</p>
        <button className="btn" onClick={() => setDone(null)}>New sale</button>
      </div>
    );
  }

  return (
    <div className="pos-layout">
      <div>
        <h2>Scan & Sell</h2>
        <div className="search-row">
          <input
            placeholder="Search name or SKU (barcode scanner types here)"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void search()}
          />
          <button className="btn" onClick={() => void search()}>Search</button>
        </div>
        <div className="grid">
          {results.map((p) => {
            const variant = p.variants.find((v) => v.id === selected[p.id]) ?? p.variants[0];
            return (
              <div className="card" key={p.id}>
                <div className="ph">{variant?.sku ?? p.name}</div>
                <h3>{p.name}</h3>
                <span className="price">{variant ? formatPaisa(variant.pricePaisa) : ''}</span>
                {variant && (
                  <select value={variant.id} onChange={(e) => setSelected({ ...selected, [p.id]: e.target.value })}>
                    {p.variants.map((v) => (
                      <option key={v.id} value={v.id}>
                        {[v.size, v.color].filter(Boolean).join(' · ')} — {formatPaisa(v.pricePaisa)} ({v.stock})
                      </option>
                    ))}
                  </select>
                )}
                <button className="btn" disabled={!variant || variant.stock === 0} onClick={() => add(p)}>Add</button>
              </div>
            );
          })}
        </div>
      </div>
      <div>
        <h2>Cart</h2>
        {cart.map((l) => (
          <div className="line" key={l.variantId}>
            <span>{l.name} · {l.sku}</span>
            <span className="stepper">
              <button className="btn small" onClick={() => setQty(l.variantId, l.qty - 1)}>−</button>
              {l.qty}
              <button className="btn small" onClick={() => setQty(l.variantId, l.qty + 1)}>+</button>
            </span>
            <strong>{formatPaisa(l.unitPricePaisa * l.qty)}</strong>
          </div>
        ))}
        <p>Subtotal: <strong>{formatPaisa(subtotal)}</strong></p>
        <div className="row2">
          <select
            value={discount.type}
            onChange={(e) => setDiscount({ ...discount, type: e.target.value as 'percent' | 'amount' })}
          >
            <option value="percent">Discount %</option>
            <option value="amount">Discount Rs</option>
          </select>
          <input
            type="number"
            min={0}
            placeholder="0"
            value={discount.value || ''}
            onChange={(e) => setDiscount({ ...discount, value: Number(e.target.value) })}
          />
        </div>
        {discountPaisa > 0 && <p>Discount: −{formatPaisa(discountPaisa)}</p>}
        <input placeholder="Customer phone (optional)" value={customer} onChange={(e) => setCustomer(e.target.value)} />
        <h2>Payment (cash)</h2>
        <div className="chips">
          {quickCash.map((paisa) => (
            <button key={paisa} className="btn small" onClick={() => setReceived(String(paisa / 100))}>{formatPaisa(paisa)}</button>
          ))}
          <button className="btn small" onClick={() => setReceived(String(total / 100))}>Exact</button>
        </div>
        <input placeholder="Cash received (Rs)" value={received} onChange={(e) => setReceived(e.target.value)} />
        {change >= 0 && received !== '' && <p>Change: <strong>{formatPaisa(change)}</strong></p>}
        {error && <p className="error">{error}</p>}
        <button className="btn big" disabled={busy || cart.length === 0 || receivedPaisa < total} onClick={() => void checkout()}>
          Charge {formatPaisa(total)}
        </button>
      </div>
    </div>
  );
}
