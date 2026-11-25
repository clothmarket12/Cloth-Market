'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import LangToggle from '../../../components/LangToggle';
import { Ltr, useI18n } from '@/lib/i18n';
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
  const { t } = useI18n();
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
  const [order, setOrder] = useState<{
    number: string;
    totalPaisa: number;
    trackingToken: string;
  } | null>(null);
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
        throw new Error(t('checkout.zonesFailed'));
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
          setPriceNotice(t('checkout.priceUpdated'));
        }
      }
    } catch {
      setZonesError(t('checkout.zonesRetry'));
    } finally {
      setZonesLoading(false);
    }
  }, [slug, zoneId, t]);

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
      setError(t('checkout.phoneInvalid'));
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
              : t('checkout.placeFailed');
        setError(msg);
        // F-066: Preserve Idempotency-Key on 409 CHECKOUT_IN_PROGRESS, 429, and 5xx so retry deduplicates.
        const preserveKey =
          code === 'CHECKOUT_IN_PROGRESS' || res.status === 429 || res.status >= 500;
        if (!preserveKey) {
          setIdemKey(crypto.randomUUID());
        }
        return;
      }
      setOrder({
        number: body.order.number,
        totalPaisa: body.order.totalPaisa,
        trackingToken: typeof body.tracking_token === 'string' ? body.tracking_token : ''
      });
      clearCart(slug);
    } catch {
      // Network failure / timeout: preserve idemKey so retry does not create a duplicate order!
      setError(t('checkout.network'));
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
            <Link href={'/s/' + encodeURIComponent(slug)}>{t('checkout.backToShop')}</Link>
            <LangToggle />
          </nav>
        </header>
        <div className="success-wrap">
          <div className="tick">✓</div>
          <h1>{t('checkout.orderPlaced')}</h1>
          <p style={{ margin: '10px 0 4px' }}>
            {t('checkout.order')} <strong>{order.number}</strong> · {t('checkout.total')}{' '}
            <strong>
              <Ltr>{formatPaisa(order.totalPaisa)}</Ltr>
            </strong>{' '}
            ({t('checkout.cod')})
          </p>
          <p className="muted">{t('checkout.sent')}</p>
          <div className="row" style={{ justifyContent: 'center', marginTop: 18 }}>
            <Link
              className="btn"
              href={
                order.trackingToken
                  ? '/track?t=' + encodeURIComponent(order.trackingToken)
                  : '/track?number=' +
                    encodeURIComponent(order.number) +
                    '&phone=' +
                    encodeURIComponent(normalizedPhone) +
                    '&slug=' +
                    encodeURIComponent(slug)
              }
            >
              {t('checkout.track')}
            </Link>
            <Link className="btn ghost" href={'/s/' + encodeURIComponent(slug)}>
              {t('checkout.keepShopping')}
            </Link>
          </div>
        </div>
      </main>
    );
  }

  if (!hydrated) {
    return (
      <main className="container">
        <p className="muted">{t('checkout.loadingCart')}</p>
      </main>
    );
  }

  if (cart.length === 0) {
    return (
      <main className="container">
        <p>{t('checkout.empty')}</p>
        <Link className="btn" href={'/s/' + encodeURIComponent(slug)}>{t('checkout.browseProducts')}</Link>
      </main>
    );
  }

  return (
    <main className="container">
      <header className="header">
        <span className="brand"><span className="mark">C</span> {t('checkout.title')}</span>
        <nav className="links">
          <Link href={'/s/' + encodeURIComponent(slug)}>{t('checkout.shopLink')}</Link>
          <LangToggle />
        </nav>
      </header>

      <div className="steps">
        <span className="s on"><span className="n">1</span> {t('checkout.stepDelivery')}</span>
        <span className="sep"></span>
        <span className="s"><span className="n">2</span> {t('checkout.stepPayment')}</span>
        <span className="sep"></span>
        <span className="s"><span className="n">3</span> {t('checkout.stepConfirmation')}</span>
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
            {t('common.retry')}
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
            <h3 style={{ marginBottom: 4 }}>{t('checkout.deliveryDetails')}</h3>
            <label>
              {t('checkout.name')}
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t('checkout.namePh')} required />
            </label>
            <label>
              {t('checkout.phone')}
              <input
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder={t('checkout.phonePh')}
                inputMode="tel"
                required
              />
            </label>
            <label>
              {t('checkout.address')}
              <input
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder={t('account.addressPlaceholder')}
                required
              />
            </label>
            <label>
              {t('checkout.zone')}
              <select
                value={zoneId}
                onChange={(e) => setZoneId(e.target.value)}
                disabled={zonesLoading || !!zonesError}
              >
                <option value="">
                  {zonesLoading
                    ? t('checkout.zonesLoading')
                    : zones.length === 0
                      ? t('checkout.standardDelivery')
                      : t('checkout.selectZone')}
                </option>
                {zones.map((z) => (
                  <option key={z.id} value={z.id}>
                    {z.city} ({z.deliveryDays}{t('checkout.daysShort')}) — <Ltr>{formatPaisa(z.chargePaisa)}</Ltr>
                    {z.freeAbovePaisa ? t('checkout.freeAbove', { price: formatPaisa(z.freeAbovePaisa) }) : ''}
                  </option>
                ))}
              </select>
            </label>
            {error && <p className="error">{error}</p>}
          </div>

          <div className="form" style={{ maxWidth: 'none', marginTop: 16 }}>
            <h3 style={{ marginBottom: 4 }}>{t('checkout.stepPayment')}</h3>
            <div className="pay-opt sel">
              <span className="ic">{t('checkout.cod')}</span>
              <span>
                <b>{t('checkout.codTitle')}</b>
                <span className="muted">{t('checkout.codSub')}</span>
              </span>
            </div>
          </div>
        </div>

        <aside className="card summary">
          <h3>{t('checkout.summary')}</h3>
          <div className="lines">
            {cart.map((l) => (
              <div className="line" key={l.variantId} style={{ border: 'none', background: 'transparent', padding: '8px 0' }}>
                <span style={{ fontSize: 13.5 }}>
                  {l.name} {l.size ? '· ' + l.size : ''}
                </span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <button
                    type="button"
                    aria-label={t('checkout.decreaseQty', { name: l.name })}
                    className="btn ghost"
                    style={{ padding: '2px 8px' }}
                    onClick={() => changeQty(l.variantId, l.qty - 1)}
                  >
                    −
                  </button>
                  <span>{l.qty}</span>
                  <button
                    type="button"
                    aria-label={t('checkout.increaseQty', { name: l.name })}
                    className="btn ghost"
                    style={{ padding: '2px 8px' }}
                    disabled={l.maxStock !== undefined && l.qty >= l.maxStock}
                    onClick={() => changeQty(l.variantId, l.qty + 1)}
                  >
                    +
                  </button>
                  <strong>
                    <Ltr>{formatPaisa(l.unitPricePaisa * l.qty)}</Ltr>
                  </strong>
                </span>
              </div>
            ))}
          </div>
          <div className="sum-row">
            <span>{t('checkout.subtotal')}</span>
            <span>
              <Ltr>{formatPaisa(total)}</Ltr>
            </span>
          </div>
          {taxPaisa > 0 && (
            <div className="sum-row">
              <span>{t('checkout.tax')}</span>
              <span>
                <Ltr>{formatPaisa(taxPaisa)}</Ltr>
              </span>
            </div>
          )}
          {shippingPaisa > 0 && (
            <div className="sum-row">
              <span>{t('checkout.delivery')}</span>
              <span>
                <Ltr>{formatPaisa(shippingPaisa)}</Ltr>
              </span>
            </div>
          )}
          <div className="sum-row grand">
            <span>{t('checkout.total')}</span>
            <span>
              <Ltr>{formatPaisa(grandTotalPaisa)}</Ltr>
            </span>
          </div>
          <div className="notice info" style={{ margin: '12px 0' }}>
            <span>💬</span>
            <span className="small">{t('checkout.sms')}</span>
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
            {busy ? t('checkout.placing') : t('checkout.placeCod', { total: formatPaisa(grandTotalPaisa) })}
          </button>
          <p className="muted" style={{ textAlign: 'center', marginTop: 10 }}>
            {t('checkout.agree')}
          </p>
        </aside>
      </form>
    </main>
  );
}
