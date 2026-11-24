import { useState } from 'react';
import { api, formatPaisa, getActiveTenantId } from '../lib/api';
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
  const [voidInvoiceNo, setVoidInvoiceNo] = useState('');
  const [voidReason, setVoidReason] = useState('');
  const [returnInvoiceNo, setReturnInvoiceNo] = useState('');
  const [returnVariantId, setReturnVariantId] = useState('');
  const [returnQty, setReturnQty] = useState('1');
  const [returnReason, setReturnReason] = useState('');
  const [opsNotice, setOpsNotice] = useState('');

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
    if (!variant || variant.stock <= 0) return;
    setCart((c) => {
      const found = c.find((l) => l.variantId === variant.id);
      if (found) {
        const cap = found.maxStock ?? variant.stock;
        if (found.qty >= cap) return c;
        return c.map((l) => (l.variantId === variant.id ? { ...l, qty: l.qty + 1 } : l));
      }
      return [
        ...c,
        {
          variantId: variant.id,
          name: p.name,
          sku: variant.sku,
          qty: 1,
          unitPricePaisa: variant.pricePaisa,
          taxClass: p.taxClass ?? 'std',
          maxStock: variant.stock
        }
      ];
    });
  };

  const setQty = (variantId: string, qty: number) => {
    setCart((c) =>
      qty <= 0
        ? c.filter((l) => l.variantId !== variantId)
        : c.map((l) => {
            if (l.variantId !== variantId) return l;
            const capped = l.maxStock !== undefined ? Math.min(qty, l.maxStock) : qty;
            return { ...l, qty: capped };
          })
    );
  };

  const obtainElevationToken = async (): Promise<string> => {
    const phone = window.prompt('Manager phone for PIN verification:', '03007778888');
    if (!phone) throw new Error('Manager PIN required');
    const pin = window.prompt('Enter 4–6 digit Manager PIN:', '');
    if (!pin) throw new Error('Manager PIN required');
    const v = await api<{ elevation_token: string }>('/auth/pin/verify', 'POST', {
      phone,
      pin,
      purpose: 'pos_sensitive',
      tenant_id: getActiveTenantId()
    });
    return v.elevation_token;
  };

  const voidInvoice = async () => {
    setError('');
    setOpsNotice('');
    try {
      const token = await obtainElevationToken();
      await api(
        '/invoices/' + encodeURIComponent(voidInvoiceNo.trim()) + '/void',
        'POST',
        { reason: voidReason.trim() || 'Counter void' },
        { 'X-Elevation-Token': token }
      );
      setOpsNotice('Invoice ' + voidInvoiceNo.trim() + ' voided.');
      setVoidInvoiceNo('');
      setVoidReason('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const posReturn = async () => {
    setError('');
    setOpsNotice('');
    try {
      const token = await obtainElevationToken();
      await api(
        '/pos/returns',
        'POST',
        {
          invoiceId: returnInvoiceNo.trim(),
          items: [{ variantId: returnVariantId.trim(), qty: Math.max(1, Number(returnQty) || 1), reason: returnReason.trim() || 'Counter return' }],
          refundMethod: 'cash'
        },
        { 'X-Elevation-Token': token }
      );
      setOpsNotice('Counter return processed for ' + returnInvoiceNo.trim());
      setReturnInvoiceNo('');
      setReturnVariantId('');
      setReturnReason('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const subtotal = cart.reduce((s, l) => s + l.unitPricePaisa * l.qty, 0);
  // Amount discounts are entered in rupees and converted to paisa (server
  // contract: value is always paisa).
  const discountPaisa =
    discount.type === 'percent'
      ? Math.round((subtotal * discount.value) / 100)
      : Math.min(Math.round(discount.value * 100), subtotal);
  // F-03: match server tax calculation (17% on 'std' taxClass)
  const taxPaisa = cart.reduce((sum, l) => {
    if ((l.taxClass ?? 'std') !== 'std') return sum;
    return sum + Math.round((l.unitPricePaisa * l.qty * 1700) / 10000);
  }, 0);
  const total = subtotal - discountPaisa + taxPaisa;
  // F-31: round rupee float input to integer paisa
  const receivedPaisa = Math.round((Number(received) || 0) * 100);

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
        // BR-10 / F-17: above-threshold discounts need a Manager PIN (4-6 digits) or OTP elevation token.
        let elevationToken = '';
        for (let attempt = 0; ; attempt += 1) {
          try {
            await api(
              '/pos/carts/' + cartRes.id + '/discount',
              'POST',
              {
                type: discount.type,
                value: discount.type === 'percent' ? discount.value : Math.round(discount.value * 100)
              },
              elevationToken ? { 'X-Elevation-Token': elevationToken } : {}
            );
            break;
          } catch (e) {
            const err = e as { code?: string };
            if (err.code !== 'PIN_REQUIRED' || attempt >= 2) throw e;
            const phone = window.prompt('Manager phone for PIN verification:', '03007778888');
            if (!phone) throw e;
            const pin = window.prompt('Enter 4–6 digit Manager PIN (or 6-digit OTP):', '');
            if (!pin) throw e;
            const v = await api<{ elevation_token: string }>('/auth/pin/verify', 'POST', {
              phone,
              pin,
              purpose: 'pos_sensitive',
              tenant_id: getActiveTenantId()
            });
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
        {taxPaisa > 0 && <p>Tax (17% GST): +{formatPaisa(taxPaisa)}</p>}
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
        {opsNotice && <p className="ok" style={{ marginTop: 12 }}>{opsNotice}</p>}
        <hr style={{ margin: '20px 0', border: 'none', borderTop: '1px solid var(--line)' }} />
        <h3>Counter Return / Void Invoice (PIN required)</h3>
        <div className="form" style={{ marginTop: 8 }}>
          <div className="search-row">
            <input placeholder="Invoice # to void (e.g. INV-2026-000001)" value={voidInvoiceNo} onChange={(e) => setVoidInvoiceNo(e.target.value)} />
            <input placeholder="Void reason" value={voidReason} onChange={(e) => setVoidReason(e.target.value)} />
            <button className="btn small warn" disabled={!voidInvoiceNo.trim()} onClick={() => void voidInvoice()}>Void Invoice</button>
          </div>
          <div className="search-row" style={{ marginTop: 8 }}>
            <input placeholder="Invoice # for return" value={returnInvoiceNo} onChange={(e) => setReturnInvoiceNo(e.target.value)} />
            <input placeholder="Variant ID" value={returnVariantId} onChange={(e) => setReturnVariantId(e.target.value)} />
            <input type="number" min={1} style={{ width: 70 }} value={returnQty} onChange={(e) => setReturnQty(e.target.value)} />
            <input placeholder="Return reason" value={returnReason} onChange={(e) => setReturnReason(e.target.value)} />
            <button className="btn small" disabled={!returnInvoiceNo.trim() || !returnVariantId.trim()} onClick={() => void posReturn()}>POS Return</button>
          </div>
        </div>
      </div>
    </div>
  );
}
