import { useEffect, useMemo, useState } from 'react';
import { applyLoyaltyRedemption, PAISA_PER_POINT, resolveTaxRateBps, type TaxClassConfig } from '@clothmarket/shared';
import ReadOnlyBanner from '../components/ReadOnlyBanner';
import { API, api, boundedFetch, formatPaisa, getActiveTenantId, getAuthHeaders, getStoredUserPhone } from '../lib/api';
import type { CartLine, InvoiceLookup, OrderLineLookup, OrderLookup, Product } from '../lib/api';
import { Ltr } from '../lib/bidi';
import { toHundredths } from '../lib/decimal';
import { useI18n } from '../lib/i18n';
import { posTotals } from '../lib/pos-tax';
import { getSessionRole } from '../lib/role';
import { usePrompts } from '../lib/usePrompts';

interface CheckoutResult {
  order: { number: string; totalPaisa: number };
  invoice: { number: string };
  change_due_paisa: number;
}
// dash-05: display-only per-line refund estimate that mirrors PosService.returnItems
// (apps/api/src/modules/pos/pos.service.ts, the lineGrossPaisa...totalLineRefundPaisa
// block). The server recomputes the real refund when the return is submitted; this
// value only gives the cashier refund context before confirming. Keep the branch
// order identical to the server to avoid drift for legacy orders with an order-level
// discount and zero line discounts.
export function estimateLineRefundPaisa(
  order: Pick<OrderLookup, 'discountPaisa' | 'subtotalPaisa' | 'items'>,
  line: OrderLineLookup,
  qty: number
): number {
  const allLineDiscountsZero = order.items.every((l) => (l.discountPaisa ?? 0) === 0);
  const lineGrossPaisa = line.unitPricePaisa * line.qty;
  const lineDiscountPaisa =
    !allLineDiscountsZero || order.discountPaisa <= 0 || order.subtotalPaisa <= 0
      ? (line.discountPaisa ?? 0)
      : Math.round((lineGrossPaisa * order.discountPaisa) / order.subtotalPaisa);
  const linePaidTotalPaisa = Math.max(0, lineGrossPaisa - lineDiscountPaisa + (line.taxPaisa ?? 0));
  return Math.round((linePaidTotalPaisa * qty) / line.qty);
}

export default function PosScreen() {
  const { t } = useI18n();
  // AUD-C1-037: checkout, void and counter return are money mutations. In a
  // scoped read-only support session they stay visible but disabled (with the
  // shared banner) instead of dead-ending in 403s on click. Gate on `scoped`,
  // not canMutate: POS is a staff role's primary job, so canMutate (owner/admin
  // only) would disable the Charge button for cashiers.
  const { isOwner, canMutate, scoped } = getSessionRole();
  // AUD-C1-044: in-app replacements for the blocking native manager-PIN
  // prompts (no raw browser popups in the themed, RTL-capable POS).
  const { prompt, dialogs } = usePrompts();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Product[]>([]);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [selected, setSelected] = useState<Record<string, string>>({});
  // AUD-C3-025: keep the raw typed text for the discount so the rupee/percent
  // -> paisa/bps conversion is decimal-string safe (a Number round-trip loses
  // the exact half-up boundary on inputs like 1.005).
  const [discount, setDiscount] = useState<{ type: 'percent' | 'amount'; value: string }>({ type: 'percent', value: '' });
  const [customer, setCustomer] = useState('');
  const [received, setReceived] = useState('');
  const [done, setDone] = useState<CheckoutResult | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [voidInvoiceNo, setVoidInvoiceNo] = useState('');
  const [voidReason, setVoidReason] = useState('');
  const [returnInvoiceNo, setReturnInvoiceNo] = useState('');
  const [returnLookup, setReturnLookup] = useState<{ invoice: InvoiceLookup; order: OrderLookup } | null>(null);
  // dash-05: derived on lookup — the posReturn button disables and the banner
  // explains when every line is already fully returned.
  const [returnNotEligible, setReturnNotEligible] = useState(false);
  const [returnLineQtys, setReturnLineQtys] = useState<Record<string, string>>({});
  const [returnReason, setReturnReason] = useState('');
  const [refundMethod, setRefundMethod] = useState<'cash' | 'original'>('cash');
  const [lookupBusy, setLookupBusy] = useState(false);
  const [returnIdemKey, setReturnIdemKey] = useState('');
  const [opsNotice, setOpsNotice] = useState('');
  const [printBusy, setPrintBusy] = useState(false);
  // loy-04: loyalty redemption (FR-CRM-005). The server (PosService.checkout)
  // validates the balance and caps points; these states drive the displayed
  // total only. loyaltyBalance is null until the cashier checks it.
  const [redeemPoints, setRedeemPoints] = useState('');
  const [loyaltyBalance, setLoyaltyBalance] = useState<number | null>(null);
  // SYS-API-001: tenant rate from GET /loyalty (config.paisaPerPoint).
  const [loyaltyPaisaPerPoint, setLoyaltyPaisaPerPoint] = useState(PAISA_PER_POINT);
  const [loyaltyBusy, setLoyaltyBusy] = useState(false);
  // cs-01: tenant tax classes for display totals; null until the mount fetch
  // resolves (resolveTaxRateBps then falls back to the shared defaults).
  const [taxClasses, setTaxClasses] = useState<TaxClassConfig[] | null>(null);
  // dash-09: tender selection (cash default). Server PaymentLineDto accepts
  // cash|card|jazzcash|easypaisa with an optional gatewayRef (pos.dto.ts).
  const [paymentMethod, setPaymentMethod] = useState<'cash' | 'card' | 'jazzcash' | 'easypaisa'>('cash');
  const [gatewayRef, setGatewayRef] = useState('');

  // dash-22: the api() network/timeout errors carry codes — surface the
  // localized message instead of the raw English one (dash-19 parity with
  // Orders/Shipping).
  const describeError = (e: unknown): string => {
    const err = e as { code?: string };
    if (typeof err.code === 'string' && err.code === 'TIMEOUT') return t('common.requestTimeout');
    if (typeof err.code === 'string' && err.code === 'NETWORK') return t('common.networkError');
    return e instanceof Error ? e.message : String(e);
  };

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- async fetch kicked off on mount
    let active = true;
    api<{ tax_classes?: { code?: unknown; rate_bps?: unknown }[] }>('/pos/tax-classes')
      .then((s) => {
        if (!active || !Array.isArray(s.tax_classes)) return;
        const classes = s.tax_classes
          .filter(
            (tc): tc is { code: string; rate_bps: number } =>
              !!tc && typeof tc.code === 'string' && tc.code.trim() !== '' &&
              typeof tc.rate_bps === 'number' && Number.isFinite(tc.rate_bps)
          )
          .map((tc) => ({ code: tc.code.trim(), rate_bps: Math.round(tc.rate_bps) }));
        if (classes.length > 0) setTaxClasses(classes);
      })
      .catch(() => { /* keep shared defaults */ });
    return () => { active = false; };
  }, []);

  const search = async () => {
    try {
      const res = await api<{ data: Product[] }>(
        '/products?search=' + encodeURIComponent(query) + '&status=active'
      );
      setResults(res.data);
    } catch (e) {
      setError(describeError(e));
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
    const phone = await prompt(t('common.managerPhonePrompt'), getStoredUserPhone());
    if (!phone) throw new Error(t('common.managerPinRequired'));
    const pin = await prompt(t('common.managerPinPrompt'), '');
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
      setError(describeError(e));
    }
  };

  // dash-05: search-driven counter return. The cashier enters the printed invoice
  // number (or invoice id) and the form loads the invoice and its order lines so
  // lines can be picked instead of typing variant UUIDs.
  const lookupReturnInvoice = async () => {
    setError('');
    setOpsNotice('');
    const inv = returnInvoiceNo.trim();
    if (!inv) return;
    setLookupBusy(true);
    try {
      // GET /invoices/:id resolves the invoice NUMBER or UUID (findInvoice,
      // typeorm-orders.repository.ts) and returns orderId/type/voided.
      const invoice = await api<InvoiceLookup>('/invoices/' + encodeURIComponent(inv));
      if (invoice.voided) throw new Error(t('pos.returnInvoiceVoided'));
      if (invoice.type !== 'sale') throw new Error(t('pos.returnOnlySale'));
      if (!invoice.orderId) throw new Error(t('pos.returnNoLines'));
      const order = await api<OrderLookup>('/orders/' + encodeURIComponent(invoice.orderId));
      if (!order.items || order.items.length === 0) throw new Error(t('pos.returnNoLines'));
      setReturnLookup({ invoice, order });
      setReturnLineQtys(Object.fromEntries(order.items.map((l) => [l.variantId, '0'])));
      setReturnIdemKey('');
      // dash-05: ineligible when every line is already fully returned
      // (the posReturn button disables and the banner explains why).
      setReturnNotEligible(order.items.every((l) => l.qty - (l.returnedQty ?? 0) <= 0));
    } catch (e) {
      setReturnLookup(null);
      setReturnLineQtys({});
      setReturnNotEligible(false);
      setError(describeError(e));
    } finally {
      setLookupBusy(false);
    }
  };

  const posReturn = async () => {
    setError('');
    setOpsNotice('');
    const lookup = returnLookup;
    if (!lookup) return;
    const picks = lookup.order.items
      .map((l) => ({ line: l, qty: Math.floor(Number(returnLineQtys[l.variantId]) || 0) }))
      .filter((p) => p.qty > 0);
    if (picks.length === 0) {
      setError(t('pos.returnPickLine'));
      return;
    }
    const over = picks.find((p) => p.qty > Math.max(0, p.line.qty - (p.line.returnedQty ?? 0)));
    if (over) {
      setError(t('pos.returnQtyExceeded', { remaining: String(Math.max(0, over.line.qty - (over.line.returnedQty ?? 0))) }));
      return;
    }
    try {
      const token = await obtainElevationToken();
      // Stable key across retries of the same attempt: the server replays the
      // stored credit note (return: idempotency namespace, items 1.14-1.16)
      // instead of double-restoring stock.
      const idemKey = returnIdemKey || crypto.randomUUID();
      setReturnIdemKey(idemKey);
      await api(
        '/pos/returns',
        'POST',
        {
          invoiceId: lookup.invoice.id,
          items: picks.map((p) => ({
            variantId: p.line.variantId,
            qty: p.qty,
            reason: returnReason.trim() || 'Counter return'
          })),
          refundMethod
        },
        { 'X-Elevation-Token': token, 'Idempotency-Key': idemKey }
      );
      setOpsNotice(t('pos.counterReturnProcessed', { invoice: lookup.invoice.number }));
      setReturnInvoiceNo('');
      setReturnLookup(null);
      setReturnLineQtys({});
      setReturnReason('');
      setReturnIdemKey('');
    } catch (e) {
      // Lookup is intentionally kept on error so the cashier can correct the
      // quantities and resubmit with the same idempotency key.
      setError(describeError(e));
    }
  };

  // cs-01 / cs-02: preview totals come from the same shared calculator the POS
  // server (PosService.totals) and the storefront use — tax on the DISCOUNTED
  // net line amounts at the tenant's configured rate_bps — so the displayed
  // total always equals the total the server records for this cart + discount.
  // Amount discounts are entered in rupees and converted to paisa (server
  // contract: value is always paisa). Percent discounts are clamped to 100
  // (dash-09, same <=100 rule as pos.service.ts checkoutDirect).
  // AUD-C3-025: amount discounts are parsed straight from the rupee text;
  // percent values stay numeric but are only used for a rate (never money).
  // SYS2-CON-002: the server's DiscountDto takes an INTEGER percent. Round at
  // parse time so the preview total and the checkout payload use the SAME
  // value — 12.5% is charged/displayed as 13% instead of a previewed 12.5%
  // that the API rejects with 400 (the mobile client rounds the payload).
  const parsedDiscount = Number(discount.value) || 0;
  const discountValueNum = discount.type === 'percent' ? Math.round(parsedDiscount) : parsedDiscount;
  const discountHundredths = discount.value.trim() === '' ? 0 : toHundredths(discount.value);
  const amountDiscountPaisa = Number.isFinite(discountHundredths) ? discountHundredths : 0;
  const totals = posTotals(
    cart,
    discountValueNum > 0
      ? {
          type: discount.type,
          value: discount.type === 'percent' ? Math.min(100, discountValueNum) : amountDiscountPaisa
        }
      : null,
    taxClasses
  );
  const subtotal = totals.subtotalPaisa;
  const discountPaisa = totals.discountPaisa;
  const taxPaisa = totals.taxPaisa;
  const total = totals.totalPaisa;
  // SYS-UX-014: name the applied class rate on the tax line. When every taxable
  // cart line resolves to the SAME non-zero rate, show it ("Tax (17% GST)" for a
  // 1700 bps class); mixed/zero-rate carts fall back to the neutral, rate-agnostic
  // "Tax (GST)" label (mirrors the completed mobile fix). The rate comes from the
  // tenant tax classes already fetched for the totals, never a hardcoded 17%.
  const singleAppliedTaxRateBps = useMemo(() => {
    const rates = new Set<number>();
    for (const l of cart) {
      if (l.unitPricePaisa * l.qty <= 0) continue;
      const rate = resolveTaxRateBps(l.taxClass, taxClasses);
      if (rate <= 0) continue;
      rates.add(rate);
      if (rates.size > 1) return null;
    }
    return rates.size === 1 ? [...rates][0] : null;
  }, [cart, taxClasses]);
  // 1700 bps -> "17", 1750 bps -> "17.5", 500 bps -> "5".
  const formatRateBps = (bps: number): string => String(bps / 100);
  // loy-04: client mirror of the server cap in PosService.checkout
  // (loyalty.repository PAISA_PER_POINT = 100). The server recomputes
  // authoritatively — this only drives the displayed total/change/tendered.
  const loyalty = applyLoyaltyRedemption(total, Number(redeemPoints) || 0, loyaltyPaisaPerPoint);
  const payableTotal = loyalty.payableTotalPaisa;
  // AUD-C3-025 / F-31: parse the tendered rupee text straight to integer paisa
  // so a three-decimal input rounds half-up instead of drifting a paisa low.
  const receivedHundredths = received.trim() === '' ? 0 : toHundredths(received);
  const receivedPaisa = Number.isFinite(receivedHundredths) ? receivedHundredths : 0;

  // dash-09: one Idempotency-Key per sale attempt — stable across PIN retries
  // and re-clicks of the same cart+payload (the server replays the stored
  // receipt instead of double-selling), and fresh as soon as any hashed field
  // changes (the server 409s a reused key on a different payload hash). The
  // deps ARE the payload identity — the fingerprint read keeps them genuinely
  // load-bearing (and the linter quiet) without affecting the generated key.
  const saleIdemKey = useMemo(() => {
    void [cart, discount, customer, redeemPoints, paymentMethod, received].map(String).join('|');
    return crypto.randomUUID();
  }, [cart, discount, customer, redeemPoints, paymentMethod, received]);

  const lookupLoyalty = async () => {
    if (!customer.trim()) return;
    setError('');
    setLoyaltyBusy(true);
    try {
      const res = await api<{
        balance: number;
        config?: { paisaPerPoint?: number };
      }>('/loyalty?phone=' + encodeURIComponent(customer.trim()));
      setLoyaltyBalance(typeof res.balance === 'number' ? res.balance : 0);
      if (res.config?.paisaPerPoint) setLoyaltyPaisaPerPoint(res.config.paisaPerPoint);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setLoyaltyBusy(false);
    }
  };

  const checkout = async () => {
    if (Number(redeemPoints) > 0 && !customer.trim()) {
      setError(t('pos.loyaltyNeedsCustomer'));
      return;
    }
    // dash-09: the atomic endpoint's inline customer object is unvalidated,
    // so keep the old POST /pos/carts/:id/customer gate client-side (same
    // CustomerDto @Matches pattern) — garbage phone strings must not reach
    // normalizePhone/customers.upsertByPhone.
    if (customer.trim() && !/^\+?[0-9\s-]{10,18}$/.test(customer.trim())) {
      setError(t('pos.invalidCustomerPhone'));
      return;
    }
    setBusy(true);
    setError('');
    // dash-09: one atomic POST /pos/checkout (pos.controller.ts checkoutDirect)
    // replaces the open-cart → items → discount → customer → checkout chain,
    // so a dropped connection can no longer strand client-created open carts
    // mid-chain. The Idempotency-Key is stable for the whole sale attempt and
    // reused across PIN retries; the server's 403 PIN_REQUIRED is raised
    // pre-mutation (pos.service.ts checkoutDirect), so the retry is safe.
    try {
      let elevationToken = '';
      for (let attempt = 0; ; attempt += 1) {
        try {
          const co = await api<CheckoutResult>(
            '/pos/checkout',
            'POST',
            {
              device_id: 'web-dashboard',
              items: cart.map((l) => ({ variantId: l.variantId, qty: l.qty })),
              ...(discountValueNum > 0
                ? {
                    discount: {
                      type: discount.type,
                      value: discount.type === 'percent' ? Math.min(100, discountValueNum) : amountDiscountPaisa
                    }
                  }
                : {}),
              ...(customer ? { customer: { phone: customer } } : {}),
              ...(loyalty.effectivePoints > 0 ? { redeem_points: loyalty.effectivePoints } : {}),
              payments: [
                {
                  method: paymentMethod,
                  // Cash carries the tendered amount (change computed server-side);
                  // card/e-wallet lines settle the full payable total.
                  amountPaisa: paymentMethod === 'cash' ? Math.max(receivedPaisa, payableTotal) : payableTotal,
                  ...(paymentMethod !== 'cash' && gatewayRef.trim() ? { gatewayRef: gatewayRef.trim() } : {})
                }
              ]
            },
            { 'Idempotency-Key': saleIdemKey, ...(elevationToken ? { 'X-Elevation-Token': elevationToken } : {}) }
          );
          setDone(co);
          setCart([]);
          setReceived('');
          setDiscount({ type: 'percent', value: '' });
          setRedeemPoints('');
          setLoyaltyBalance(null);
          setGatewayRef('');
          return;
        } catch (e) {
          const err = e as { code?: string; status?: number };
          // BR-10 / F-17: above-threshold discounts need a Manager PIN elevation
          // token, now handled by the atomic endpoint's PIN_REQUIRED (403).
          // Same /auth/pin/verify contract as obtainElevationToken, but this
          // loop must rethrow the ORIGINAL error on cancel/attempts-exhausted.
          if (err.code === 'PIN_REQUIRED' && attempt < 2) {
            const phone = await prompt(t('common.managerPhonePrompt'), getStoredUserPhone());
            if (!phone) throw e;
            const pin = await prompt(t('common.managerPinPrompt'), '');
            if (!pin) throw e;
            const v = await api<{ elevation_token: string }>('/auth/pin/verify', 'POST', {
              phone,
              pin,
              purpose: 'pos_sensitive',
              tenant_id: getActiveTenantId()
            });
            elevationToken = v.elevation_token;
            continue;
          }
          // Network-level failure (no HTTP status): the sale may still have
          // committed server-side. Probe the stable key before showing an
          // error so a re-click cannot mint a duplicate sale.
          // dash-22: the new TIMEOUT/NETWORK error codes are network-level too —
          // keep the probe firing on them.
          if (err.status === undefined && (!err.code || err.code === 'TIMEOUT' || err.code === 'NETWORK')) {
            try {
              const probe = await api<{ status: string; receipt: CheckoutResult | null }>(
                '/pos/checkout/idempotency/' + encodeURIComponent(saleIdemKey)
              );
              if (probe.status === 'completed' && probe.receipt) {
                setDone(probe.receipt);
                setCart([]);
                setReceived('');
                setDiscount({ type: 'percent', value: '' });
                setRedeemPoints('');
                setLoyaltyBalance(null);
                setGatewayRef('');
                return;
              }
            } catch {
              // probe failed — surface the original error below
            }
          }
          throw e;
        }
      }
    } catch (e) {
      setError(describeError(e));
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
      const res = await boundedFetch(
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
      setError(describeError(e));
    } finally {
      setPrintBusy(false);
    }
  };

  const quickCash = [500, 1000, 2000, 5000].map((n) => n * 100);
  const change = receivedPaisa - payableTotal;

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
        {error && <p className="error" role="alert">{error}</p>}
        {opsNotice && <p className="ok" role="status" style={{ marginTop: 12 }}>{opsNotice}</p>}
        <button
          className="btn"
          onClick={() => {
            setDone(null);
            setError('');
            setOpsNotice('');
            setRedeemPoints('');
            setLoyaltyBalance(null);
            setPaymentMethod('cash');
            setGatewayRef('');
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
        {isOwner && !canMutate && <ReadOnlyBanner />}
        <div className="search-row">
          <input
            aria-label={t('pos.searchLabel')}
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
                  // SYS2-UX-005: the per-product variant picker had no
                  // accessible name (the discount select next to it does).
                  <select aria-label={t('pos.variantLabel')} value={variant.id} onChange={(e) => setSelected({ ...selected, [p.id]: e.target.value })}>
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
            aria-label={t('pos.discountTypeLabel')}
            value={discount.type}
            onChange={(e) => setDiscount({ ...discount, type: e.target.value as 'percent' | 'amount' })}
          >
            <option value="percent">{t('pos.discountPercent')}</option>
            <option value="amount">{t('pos.discountRs')}</option>
          </select>
          <input
            type="number"
            min={0}
            max={discount.type === 'percent' ? 100 : undefined}
            aria-label={t('pos.discountValue')}
            placeholder="0"
            value={discount.value || ''}
            onChange={(e) => {
              // AUD-C3-025: keep the raw typed text so the conversion is
              // decimal-string safe. dash-09 still clamps percent discounts to
              // 100 client-side (pos.service.ts checkoutDirect rejects >100)
              // and nothing may go negative so the total never inverts.
              const raw = e.target.value;
              const n = Number(raw);
              if (raw !== '' && Number.isFinite(n)) {
                if (n < 0) {
                  setDiscount({ ...discount, value: '0' });
                  return;
                }
                if (discount.type === 'percent' && n > 100) {
                  setDiscount({ ...discount, value: '100' });
                  return;
                }
              }
              setDiscount({ ...discount, value: raw });
            }}
          />
        </div>
        {discountPaisa > 0 && <p>{t('pos.discountLine', { amount: formatPaisa(discountPaisa) })}</p>}
        {taxPaisa > 0 && (
          <p>
            {singleAppliedTaxRateBps !== null
              ? t('pos.taxLineRate', { rate: formatRateBps(singleAppliedTaxRateBps), amount: formatPaisa(taxPaisa) })
              : t('pos.taxLine', { amount: formatPaisa(taxPaisa) })}
          </p>
        )}
        <input
          aria-label={t('pos.customerPhoneLabel')}
          placeholder={t('pos.customerPhoneOptional')}
          value={customer}
          onChange={(e) => {
            setCustomer(e.target.value);
            // Balance and points belong to the previous phone.
            setLoyaltyBalance(null);
            setRedeemPoints('');
          }}
        />
        <div className="row2" style={{ marginTop: 8 }}>
          <input
            type="number"
            min={0}
            aria-label={t('pos.loyaltyRedeem')}
            placeholder={t('pos.loyaltyRedeem')}
            value={redeemPoints || ''}
            disabled={!customer.trim()}
            onChange={(e) => setRedeemPoints(e.target.value)}
          />
          <button
            className="btn small"
            disabled={!customer.trim() || loyaltyBusy}
            onClick={() => void lookupLoyalty()}
          >
            {t('pos.loyaltyCheck')}
          </button>
        </div>
        {loyaltyBalance !== null && (
          <p>
            {t('pos.loyaltyBalance', {
              points: String(loyaltyBalance),
              amount: formatPaisa(loyaltyBalance * loyaltyPaisaPerPoint)
            })}
          </p>
        )}
        {loyalty.redeemedPaisa > 0 && <p>{t('pos.loyaltyLine', { amount: formatPaisa(loyalty.redeemedPaisa) })}</p>}
        {/* dash-23: the payment controls are grouped in a fieldset so the
            legend names the group; the select keeps its own aria-label. */}
        <fieldset className="pay-group">
          <legend>{t('pos.paymentMethod')}</legend>
          <select
            aria-label={t('pos.paymentMethod')}
            value={paymentMethod}
            onChange={(e) => setPaymentMethod(e.target.value as 'cash' | 'card' | 'jazzcash' | 'easypaisa')}
          >
            <option value="cash">{t('pos.paymentMethodCash')}</option>
            {/* cs-11: the server contract is cash-only (PaymentLineDto @IsIn(['cash'])
                until a client implements card/e-wallet checkout) — non-cash
                tenders are visible but disabled so the cashier never sends a
                method the API rejects. */}
            <option value="card" disabled>{t('pos.paymentMethodCard')}</option>
            <option value="jazzcash" disabled>{t('pos.paymentMethodJazzcash')}</option>
            <option value="easypaisa" disabled>{t('pos.paymentMethodEasypaisa')}</option>
          </select>
          <p className="muted" style={{ marginTop: 4 }}>{t('pos.cashOnlyNote')}</p>
          {paymentMethod === 'cash' ? (
            <>
              <div className="chips">
                {quickCash.map((paisa) => (
                  <button key={paisa} className="btn small" onClick={() => setReceived(String(paisa / 100))}><Ltr>{formatPaisa(paisa)}</Ltr></button>
                ))}
                <button className="btn small" onClick={() => setReceived(String(payableTotal / 100))}>{t('pos.exact')}</button>
              </div>
              <input aria-label={t('pos.cashReceivedLabel')} placeholder={t('pos.cashReceived')} value={received} onChange={(e) => setReceived(e.target.value)} />
              {change >= 0 && received !== '' && <p>{t('pos.change', { amount: formatPaisa(change) })}</p>}
            </>
          ) : (
            <input aria-label={t('pos.gatewayRefLabel')} placeholder={t('pos.gatewayRefOptional')} value={gatewayRef} onChange={(e) => setGatewayRef(e.target.value)} />
          )}
        </fieldset>
        {error && <p className="error" role="alert">{error}</p>}
        <button
          className="btn big"
          disabled={busy || scoped || cart.length === 0 || (paymentMethod === 'cash' && receivedPaisa < payableTotal)}
          onClick={() => void checkout()}
        >
          {t('pos.charge', { total: formatPaisa(payableTotal) })}
        </button>
        {opsNotice && <p className="ok" role="status" style={{ marginTop: 12 }}>{opsNotice}</p>}
        <hr style={{ margin: '20px 0', border: 'none', borderTop: '1px solid var(--line)' }} />
        <h3>{t('pos.counterReturnVoid')}</h3>
        <div className="form" style={{ marginTop: 8 }}>
          <div className="search-row">
            <input aria-label={t('pos.voidInvoiceLabel')} placeholder={t('pos.voidInvoicePlaceholder')} value={voidInvoiceNo} onChange={(e) => setVoidInvoiceNo(e.target.value)} />
            <input aria-label={t('pos.voidReasonLabel')} placeholder={t('pos.voidReason')} value={voidReason} onChange={(e) => setVoidReason(e.target.value)} />
            <button className="btn small warn" disabled={scoped || !voidInvoiceNo.trim()} onClick={() => void voidInvoice()}>{t('pos.voidInvoice')}</button>
          </div>
          <div className="search-row" style={{ marginTop: 8 }}>
            <input
              aria-label={t('pos.returnInvoiceLabel')}
              placeholder={t('pos.returnInvoicePlaceholder')}
              value={returnInvoiceNo}
              onChange={(e) => setReturnInvoiceNo(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void lookupReturnInvoice()}
            />
            <button
              className="btn small"
              disabled={lookupBusy || !returnInvoiceNo.trim()}
              onClick={() => void lookupReturnInvoice()}
            >
              {t('pos.returnLookup')}
            </button>
          </div>
          {returnLookup && (
            <div style={{ marginTop: 8 }}>
              <p>{t('pos.returnOrderHeader', { invoice: returnLookup.invoice.number, order: returnLookup.order.number })}</p>
              {returnNotEligible && <p className="error">{t('pos.returnNotEligible')}</p>}
              {returnLookup.order.items.map((l) => {
                const remaining = Math.max(0, l.qty - (l.returnedQty ?? 0));
                return (
                  <div className="line" key={l.variantId}>
                    <span>
                      {l.name} · {l.sku}
                      <br />
                      <small>
                        {t('pos.returnLineInfo', {
                          sold: String(l.qty),
                          returned: String(l.returnedQty ?? 0),
                          remaining: String(remaining)
                        })}
                      </small>
                    </span>
                    {remaining > 0 ? (
                      <span className="stepper">
                        <input
                          aria-label={t('pos.returnQtyLabel')}
                          type="number"
                          min={0}
                          max={remaining}
                          style={{ width: 70 }}
                          value={returnLineQtys[l.variantId] ?? '0'}
                          onChange={(e) => setReturnLineQtys({ ...returnLineQtys, [l.variantId]: e.target.value })}
                        />
                        <small>{t('pos.returnRefundValue', { amount: formatPaisa(estimateLineRefundPaisa(returnLookup.order, l, 1)) })}</small>
                      </span>
                    ) : (
                      <small>{t('pos.returnAllReturned')}</small>
                    )}
                  </div>
                );
              })}
              <div className="search-row" style={{ marginTop: 8 }}>
                <input aria-label={t('pos.returnReasonLabel')} placeholder={t('pos.returnReason')} value={returnReason} onChange={(e) => setReturnReason(e.target.value)} />
                <select
                  aria-label={t('pos.returnMethodLabel')}
                  value={refundMethod}
                  onChange={(e) => setRefundMethod(e.target.value as 'cash' | 'original')}
                >
                  <option value="cash">{t('pos.returnMethodCash')}</option>
                  <option value="original">
                    {t('pos.returnMethodOriginal', { method: returnLookup.order.payments?.[0]?.method ?? 'original' })}
                  </option>
                </select>
                <button className="btn small warn" disabled={scoped || returnNotEligible} onClick={() => void posReturn()}>
                  {t('pos.posReturn')}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
      {dialogs}
    </div>
  );
}
