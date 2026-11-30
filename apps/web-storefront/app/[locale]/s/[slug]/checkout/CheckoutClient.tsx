'use client';

import LocaleLink from '@/app/components/LocaleLink';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import LangToggle from '../../../../components/LangToggle';
import { accountTrackHref } from '@/lib/account-track';
import { Ltr, useI18n } from '@/lib/i18n';
import { CartLine, clearCart, loadCart, saveCart, updateCartQty } from '@/lib/cart';
import {
  API_BASE,
  calculateOrderTotals,
  CartQuote,
  formatPaisa,
  getCartQuote,
  getCustomerMe,
  getShop,
  isTimeoutError,
  normalizePhone,
  requestCustomerOtp,
  TaxClassConfig,
  timeoutSignal,
  verifyCustomerOtp
} from '@/lib/api';
import { applyLoyaltyRedemption, PAISA_PER_POINT, PHONE_NORMALIZED_PATTERN } from '@clothmarket/shared';

export default function CheckoutClient() {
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
  // loy-04: optional loyalty redemption (FR-CRM-005). The balance is fetched
  // through the existing OTP customer session so a phone's point balance is
  // never exposed anonymously; the server remains authoritative at checkout.
  const [loyaltyBusy, setLoyaltyBusy] = useState(false);
  const [loyaltyError, setLoyaltyError] = useState('');
  const [loyaltyToken, setLoyaltyToken] = useState<string | null>(null);
  const [loyaltyBalance, setLoyaltyBalance] = useState<number | null>(null);
  const [redeemPoints, setRedeemPoints] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [otpCode, setOtpCode] = useState('');
  const [devCode, setDevCode] = useState<string | undefined>(undefined);
  // cms-012 (4.24): server quote for the exact cart lines; submit stays
  // disabled until a fresh quote exists.
  const [quote, setQuote] = useState<CartQuote | null>(null);
  const [quoteError, setQuoteError] = useState('');

  const loadCheckoutData = useCallback(async () => {
    if (!slug) return;
    const localLines = loadCart(slug);
    setCart(localLines);
    setHydrated(true);
    setZonesLoading(true);
    setZonesError('');
    try {
      const [zonesRes, shopInfo] = await Promise.all([
        fetch(API_BASE + '/s/' + encodeURIComponent(slug) + '/zones', {
          signal: timeoutSignal()
        }),
        getShop(slug).catch(() => null)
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
    } catch {
      setZonesError(t('checkout.zonesRetry'));
    } finally {
      setZonesLoading(false);
    }
  }, [slug, zoneId, t]);

  useEffect(() => {
    void loadCheckoutData();
  }, [loadCheckoutData]);

  // cms-012 (4.24): quote the exact cart lines from the server instead of
  // revalidating against the first 100 catalog products. Re-quotes on cart or
  // zone change; submit stays disabled until a fresh quote exists.
  useEffect(() => {
    if (!slug || cart.length === 0 || zonesLoading) return;
    // Review fix: clear the stale quote while the re-quote is in flight so
    // submit cannot send a previous expected_total_paisa.
    setQuote(null);
    let cancelled = false;
    void (async () => {
      try {
        const q = await getCartQuote(slug, cart.map((l) => ({ variantId: l.variantId, qty: l.qty })), zoneId || undefined);
        if (cancelled) return;
        setQuote(q);
        setQuoteError('');
        const refreshed = cart.map((line) => {
          const live = q.lines.find((l) => l.variantId === line.variantId);
          if (!live) return line;
          return { ...line, unitPricePaisa: live.unitPricePaisa, taxClass: live.taxClass ?? 'std', maxStock: live.stock };
        });
        if (refreshed.some((l, i) => l.unitPricePaisa !== cart[i].unitPricePaisa || (l.taxClass ?? 'std') !== (cart[i].taxClass ?? 'std'))) {
          saveCart(refreshed, slug);
          setCart(refreshed);
          setPriceNotice(t('checkout.priceUpdated'));
        }
      } catch (e) {
        // Review fix (MEDIUM): surface the server's own message (e.g.
        // "X is not available for purchase" on PRODUCT_UNAVAILABLE) so the
        // customer learns which line is un-quotable instead of a dead form.
        if (!cancelled) {
          // AUD-C1-019: a stalled quote resolves as a retryable error instead
          // of leaving submit disabled forever.
          setQuoteError(
            isTimeoutError(e)
              ? t('checkout.quoteFailed')
              : e instanceof Error && e.message
                ? e.message
                : t('checkout.quoteFailed')
          );
        }
      }
    })();
    return () => { cancelled = true; };
  }, [slug, cart, zoneId, zonesLoading, t]);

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
  // loy-04: client mirror of the server cap (StorefrontService.checkout).
  // The server recomputes authoritatively; this drives the displayed total.
  const loyalty = applyLoyaltyRedemption(grandTotalPaisa, Number(redeemPoints) || 0);
  const payableTotalPaisa = loyalty.payableTotalPaisa;

  const changeQty = (variantId: string, qty: number) => {
    setCart(updateCartQty(variantId, qty, slug));
    setIdemKey(crypto.randomUUID());
  };

  const normalizedPhone = normalizePhone(phone);
  const isPhoneValid = PHONE_NORMALIZED_PATTERN.test(normalizedPhone);

  const resetLoyalty = () => {
    setLoyaltyToken(null);
    setLoyaltyBalance(null);
    setRedeemPoints('');
    setOtpSent(false);
    setOtpCode('');
    setDevCode(undefined);
    setLoyaltyError('');
    setIdemKey(crypto.randomUUID()); // payload (redeem_points) changes
  };

  const requestLoyaltyOtp = async () => {
    if (!isPhoneValid) return;
    setLoyaltyBusy(true);
    setLoyaltyError('');
    try {
      const res = await requestCustomerOtp(slug, normalizedPhone);
      setOtpSent(true);
      setDevCode(res.dev_code);
    } catch (e) {
      setLoyaltyError(
        isTimeoutError(e)
          ? t('checkout.network')
          : e instanceof Error
            ? e.message
            : t('checkout.loyaltyVerifyFailed')
      );
    } finally {
      setLoyaltyBusy(false);
    }
  };

  const verifyLoyaltyOtp = async () => {
    setLoyaltyBusy(true);
    setLoyaltyError('');
    try {
      const { access_token } = await verifyCustomerOtp(slug, normalizedPhone, otpCode);
      setLoyaltyToken(access_token);
      const me = await getCustomerMe(access_token);
      setLoyaltyBalance(typeof me.profile.loyaltyBalance === 'number' ? me.profile.loyaltyBalance : 0);
    } catch (e) {
      setLoyaltyError(
        isTimeoutError(e)
          ? t('checkout.network')
          : e instanceof Error
            ? e.message
            : t('checkout.loyaltyVerifyFailed')
      );
    } finally {
      setLoyaltyBusy(false);
    }
  };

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
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': idemKey,
          // loy-04: the OTP customer session authorizes the redemption server-side.
          ...(loyaltyToken ? { Authorization: 'Bearer ' + loyaltyToken } : {})
        },
        body: JSON.stringify({
          customer: { name: name.trim(), phone: normalizedPhone, address: address.trim() },
          payment: 'cod',
          zone_id: zoneId || undefined,
          items: cart.map((l) => ({ variantId: l.variantId, qty: l.qty })),
          ...(quote ? { expected_total_paisa: quote.totalPaisa } : {}),
          ...(loyalty.effectivePoints > 0 ? { redeem_points: loyalty.effectivePoints } : {})
        }),
        // AUD-C1-019: a stalled submit must resolve (the catch below maps it
        // to checkout.network) rather than pin the button on 'Placing...'.
        signal: timeoutSignal()
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        const code = typeof body?.code === 'string' ? body.code : '';
        // cms-012: a price changed since the quote — apply the fresh quote,
        // show the notice, keep the same Idempotency-Key (no order was
        // created by the 409).
        if (code === 'PRICE_CHANGED' && Array.isArray(body?.quote?.lines)) {
          const q = body.quote as CartQuote;
          const refreshed = cart.map((line) => {
            const live = q.lines.find((l) => l.variantId === line.variantId);
            return live
              ? { ...line, unitPricePaisa: live.unitPricePaisa, taxClass: live.taxClass ?? 'std', maxStock: live.stock }
              : line;
          });
          saveCart(refreshed, slug);
          setCart(refreshed);
          setQuote(q);
          setPriceNotice(t('checkout.priceUpdated'));
          setError('');
          return; // stays on the form; customer re-confirms the new total
        }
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
        trackingToken: typeof body.trackingToken === 'string' ? body.trackingToken : ''
      });
      // AUD-C2-018: clearCart is failure-safe (returns false instead of
      // throwing), so a storage failure can never redirect this confirmed
      // order into the catch's checkout.network error state.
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
            <LocaleLink href={'/s/' + encodeURIComponent(slug)}>{t('checkout.backToShop')}</LocaleLink>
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
            <LocaleLink className="btn" href={accountTrackHref(order, slug)}>
              {t('checkout.track')}
            </LocaleLink>
            <LocaleLink className="btn ghost" href={'/s/' + encodeURIComponent(slug)}>
              {t('checkout.keepShopping')}
            </LocaleLink>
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
        <LocaleLink className="btn" href={'/s/' + encodeURIComponent(slug)}>{t('checkout.browseProducts')}</LocaleLink>
      </main>
    );
  }

  return (
    <main className="container">
      <header className="header">
        <span className="brand"><span className="mark">C</span> {t('checkout.title')}</span>
        <nav className="links">
          <LocaleLink href={'/s/' + encodeURIComponent(slug)}>{t('checkout.shopLink')}</LocaleLink>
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

      {quoteError && (
        <div className="notice warn" style={{ marginBottom: 16 }}>
          <span>{quoteError}</span>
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
                onChange={(e) => {
                  setPhone(e.target.value);
                  resetLoyalty();
                }}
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
            <h3 style={{ marginBottom: 4 }}>{t('checkout.loyaltyTitle')}</h3>
            {!loyaltyToken && (
              <>
                <button
                  type="button"
                  className="btn small ghost"
                  disabled={!isPhoneValid || loyaltyBusy}
                  onClick={() => void requestLoyaltyOtp()}
                >
                  {t('checkout.loyaltyCheck')}
                </button>
                {!isPhoneValid && <p className="muted">{t('checkout.loyaltyNeedPhone')}</p>}
                {otpSent && (
                  <>
                    <p className="muted">{t('checkout.loyaltyOtpSent')}</p>
                    {devCode && <p className="muted">{t('checkout.loyaltyDevCode', { code: devCode })}</p>}
                    <div className="row" style={{ gap: 8, alignItems: 'center' }}>
                      <input
                        value={otpCode}
                        onChange={(e) => setOtpCode(e.target.value)}
                        placeholder="------"
                        inputMode="numeric"
                        maxLength={6}
                        style={{ width: 140 }}
                      />
                      <button
                        type="button"
                        className="btn small"
                        disabled={loyaltyBusy || otpCode.trim().length === 0}
                        onClick={() => void verifyLoyaltyOtp()}
                      >
                        {t('checkout.loyaltyVerify')}
                      </button>
                    </div>
                  </>
                )}
              </>
            )}
            {loyaltyToken && (
              <>
                <p className="ok">
                  {t('checkout.loyaltyBalance', {
                    points: String(loyaltyBalance ?? 0),
                    amount: formatPaisa((loyaltyBalance ?? 0) * PAISA_PER_POINT)
                  })}
                </p>
                <label>
                  {t('checkout.loyaltyInput', { max: String(loyalty.maxNeededPoints) })}
                  <input
                    type="number"
                    min={0}
                    max={Math.min(loyaltyBalance ?? loyalty.maxNeededPoints, loyalty.maxNeededPoints)}
                    value={redeemPoints || ''}
                    onChange={(e) => {
                      setRedeemPoints(e.target.value);
                      setIdemKey(crypto.randomUUID()); // payload changes with redemption
                    }}
                  />
                </label>
                <button type="button" className="btn small ghost" onClick={resetLoyalty}>
                  {t('checkout.loyaltyRemove')}
                </button>
              </>
            )}
            {loyaltyError && <p className="error">{loyaltyError}</p>}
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
          {loyalty.redeemedPaisa > 0 && (
            <div className="sum-row">
              <span>{t('checkout.loyaltyDiscount')}</span>
              <span>
                <Ltr>-{formatPaisa(loyalty.redeemedPaisa)}</Ltr>
              </span>
            </div>
          )}
          <div className="sum-row grand">
            <span>{t('checkout.total')}</span>
            <span>
              <Ltr>{formatPaisa(payableTotalPaisa)}</Ltr>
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
              !!quoteError ||
              !quote ||
              !name.trim() ||
              !phone.trim() ||
              address.trim().length < 3 ||
              (zones.length > 0 && !zoneId)
            }
          >
            {busy ? t('checkout.placing') : t('checkout.placeCod', { total: formatPaisa(payableTotalPaisa) })}
          </button>
          <p className="muted" style={{ textAlign: 'center', marginTop: 10 }}>
            {t('checkout.agree')}
          </p>
        </aside>
      </form>
    </main>
  );
}
