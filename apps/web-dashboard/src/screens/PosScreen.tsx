import { useState } from 'react';
import { API, api, formatPaisa, getActiveTenantId, getAuthHeaders } from '../lib/api';
import type { CartLine, Product } from '../lib/api';
import { Ltr } from '../lib/bidi';
import { useI18n } from '../lib/i18n';

interface CheckoutResult {
  order: { number: string; totalPaisa: number };
  invoice: { number: string };
  change_due_paisa: number;
}

export default function PosScreen() {
  const { t } = useI18n();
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
  const [printBusy, setPrintBusy] = useState(false);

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
    const phone = window.prompt(t('common.managerPhonePrompt'), '03007778888');
    if (!phone) throw new Error(t('common.managerPinRequired'));
    const pin = window.prompt(t('common.managerPinPrompt'), '');
    if (!pin) throw new Error(t('common.managerPinRequired'));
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
      setOpsNotice(t('pos.invoiceVoided', { invoice: voidInvoiceNo.trim() }));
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
      setOpsNotice(t('pos.counterReturnProcessed', { invoice: returnInvoiceNo.trim() }));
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
            const phone = window.prompt(t('common.managerPhonePrompt'), '03007778888');
            if (!phone) throw e;
            const pin = window.prompt(t('common.managerPinPrompt'), '');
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

  // E7: open the completed sale's A4 invoice PDF. The PDF must be fetched as an
  // authenticated blob (fetch + getAuthHeaders) — a raw <a href> cannot attach
  // dev/JWT headers (E5 lesson). The tab is opened synchronously with the click
  // so pop-up blockers allow it, then navigated once the blob URL is ready.
  const printInvoice = async () => {
    if (!done) return;
    setPrintBusy(true);
    setError('');
    const win = window.open('', '_blank');
    try {
      const res = await fetch(
        API + '/invoices/' + encodeURIComponent(done.invoice.number) + '/pdf?format=a4',
        { headers: getAuthHeaders() }
      );
      if (!res.ok) {
        // problem+json body — surface the server's message when readable.
        let detail = String(res.status);
        try {
          const json = (await res.json()) as { message?: unknown };
          if (typeof json.message === 'string') detail = json.message;
        } catch {
          // non-JSON error body
        }
        throw new Error(t('pos.invoicePrintError', { error: detail }));
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const tab = win ?? window.open(url, '_blank');
      if (!tab) {
        URL.revokeObjectURL(url);
        throw new Error(t('pos.printBlocked'));
      }
      tab.location.href = url;
      // Give the new tab time to load the blob before revoking it.
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setOpsNotice(t('pos.invoicePrinted', { invoice: done.invoice.number }));
    } catch (e) {
      if (win && !win.closed) win.close();
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPrintBusy(false);
    }
  };

  const quickCash = [500, 1000, 2000, 5000].map((n) => n * 100);
  const change = receivedPaisa - total;

  if (done) {
    return (
      <div>
        <h2 className="ok">{t('pos.saleComplete')} 🎉</h2>
        <p>
          {t('pos.orderInvoice', { order: done.order.number, invoice: done.invoice.number })}{' '}
          <button className="btn small" disabled={printBusy} onClick={() => void printInvoice()}>
            {t('pos.printInvoice')}
          </button>
        </p>
        <p>{t('pos.totalChange', { total: formatPaisa(done.order.totalPaisa), change: formatPaisa(done.change_due_paisa) })}</p>
        {error && <p className="error">{error}</p>}
        {opsNotice && <p className="ok" style={{ marginTop: 12 }}>{opsNotice}</p>}
        <button
          className="btn"
          onClick={() => {
            setDone(null);
            setError('');
            setOpsNotice('');
          }}
        >
          {t('pos.newSale')}
        </button>
      </div>
    );
  }

  return (
    <div className="pos-layout">
      <div>
        <h2>{t('pos.title')}</h2>
        <div className="search-row">
          <input
            placeholder={t('pos.searchPlaceholder')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void search()}
          />
          <button className="btn" onClick={() => void search()}>{t('common.search')}</button>
        </div>
        <div className="grid">
          {results.map((p) => {
            const variant = p.variants.find((v) => v.id === selected[p.id]) ?? p.variants[0];
            return (
              <div className="card" key={p.id}>
                <div className="ph">{variant?.sku ?? p.name}</div>
                <h3>{p.name}</h3>
                <span className="price">{variant ? <Ltr>{formatPaisa(variant.pricePaisa)}</Ltr> : ''}</span>
                {variant && (
                  <select value={variant.id} onChange={(e) => setSelected({ ...selected, [p.id]: e.target.value })}>
                    {p.variants.map((v) => (
                      <option key={v.id} value={v.id}>
                        {t('pos.variantOption', { label: [v.size, v.color].filter(Boolean).join(' · '), price: formatPaisa(v.pricePaisa), stock: String(v.stock) })}
                      </option>
                    ))}
                  </select>
                )}
                <button className="btn" disabled={!variant || variant.stock === 0} onClick={() => add(p)}>{t('common.add')}</button>
              </div>
            );
          })}
        </div>
      </div>
      <div>
        <h2>{t('pos.cart')}</h2>
        {cart.map((l) => (
          <div className="line" key={l.variantId}>
            <span>{l.name} · {l.sku}</span>
            <span className="stepper">
              <button className="btn small" aria-label={t('pos.decrement')} onClick={() => setQty(l.variantId, l.qty - 1)}>−</button>
              <Ltr>{l.qty}</Ltr>
              <button className="btn small" aria-label={t('pos.increment')} onClick={() => setQty(l.variantId, l.qty + 1)}>+</button>
            </span>
            <strong><Ltr>{formatPaisa(l.unitPricePaisa * l.qty)}</Ltr></strong>
          </div>
        ))}
        <p>{t('pos.subtotal', { amount: formatPaisa(subtotal) })}</p>
        <div className="row2">
          <select
            value={discount.type}
            onChange={(e) => setDiscount({ ...discount, type: e.target.value as 'percent' | 'amount' })}
          >
            <option value="percent">{t('pos.discountPercent')}</option>
            <option value="amount">{t('pos.discountRs')}</option>
          </select>
          <input
            type="number"
            min={0}
            placeholder="0"
            value={discount.value || ''}
            onChange={(e) => setDiscount({ ...discount, value: Number(e.target.value) })}
          />
        </div>
        {discountPaisa > 0 && <p>{t('pos.discountLine', { amount: formatPaisa(discountPaisa) })}</p>}
        {taxPaisa > 0 && <p>{t('pos.taxLine', { amount: formatPaisa(taxPaisa) })}</p>}
        <input placeholder={t('pos.customerPhoneOptional')} value={customer} onChange={(e) => setCustomer(e.target.value)} />
        <h2>{t('pos.paymentCash')}</h2>
        <div className="chips">
          {quickCash.map((paisa) => (
            <button key={paisa} className="btn small" onClick={() => setReceived(String(paisa / 100))}><Ltr>{formatPaisa(paisa)}</Ltr></button>
          ))}
          <button className="btn small" onClick={() => setReceived(String(total / 100))}>{t('pos.exact')}</button>
        </div>
        <input placeholder={t('pos.cashReceived')} value={received} onChange={(e) => setReceived(e.target.value)} />
        {change >= 0 && received !== '' && <p>{t('pos.change', { amount: formatPaisa(change) })}</p>}
        {error && <p className="error">{error}</p>}
        <button className="btn big" disabled={busy || cart.length === 0 || receivedPaisa < total} onClick={() => void checkout()}>
          {t('pos.charge', { total: formatPaisa(total) })}
        </button>
        {opsNotice && <p className="ok" style={{ marginTop: 12 }}>{opsNotice}</p>}
        <hr style={{ margin: '20px 0', border: 'none', borderTop: '1px solid var(--line)' }} />
        <h3>{t('pos.counterReturnVoid')}</h3>
        <div className="form" style={{ marginTop: 8 }}>
          <div className="search-row">
            <input placeholder={t('pos.voidInvoicePlaceholder')} value={voidInvoiceNo} onChange={(e) => setVoidInvoiceNo(e.target.value)} />
            <input placeholder={t('pos.voidReason')} value={voidReason} onChange={(e) => setVoidReason(e.target.value)} />
            <button className="btn small warn" disabled={!voidInvoiceNo.trim()} onClick={() => void voidInvoice()}>{t('pos.voidInvoice')}</button>
          </div>
          <div className="search-row" style={{ marginTop: 8 }}>
            <input placeholder={t('pos.returnInvoicePlaceholder')} value={returnInvoiceNo} onChange={(e) => setReturnInvoiceNo(e.target.value)} />
            <input placeholder={t('pos.variantId')} value={returnVariantId} onChange={(e) => setReturnVariantId(e.target.value)} />
            <input type="number" min={1} style={{ width: 70 }} value={returnQty} onChange={(e) => setReturnQty(e.target.value)} />
            <input placeholder={t('pos.returnReason')} value={returnReason} onChange={(e) => setReturnReason(e.target.value)} />
            <button className="btn small" disabled={!returnInvoiceNo.trim() || !returnVariantId.trim()} onClick={() => void posReturn()}>{t('pos.posReturn')}</button>
          </div>
        </div>
      </div>
    </div>
  );
}
