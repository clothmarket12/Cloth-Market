'use client';

import LocaleLink from '@/app/components/LocaleLink';
import Notice from '@/app/components/Notice';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import LangToggle from '../../../../components/LangToggle';
import { accountTrackHref } from '@/lib/account-track';
import { randomId } from '@/lib/id';
import {
  attemptForFailure,
  checkoutRecoveryHref,
  CheckoutAttempt,
  classifyCheckoutFailure,
  idempotencyKeyAfterFailure,
  idempotencyKeyForEdit,
  isAmbiguousFailure
} from '@/lib/checkout-recovery';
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
  const [idemKey, setIdemKey] = useState(() => randomId());
  const [zones, setZones] = useState<
    { id: string; city: string; chargePaisa: number; freeAbovePaisa?: number; deliveryDays: number }[]
  >([]);
  const [zonesLoading, setZonesLoading] = useState(true);
  const [zonesError, setZonesError] = useState('');
  // SYS4-WEB-003: a 404 shop slug is non-retryable, distinct from a transient
  // zones/network failure.
  const [shopMissing, setShopMissing] = useState(false);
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
  // SYS-API-001: per-tenant redemption rate from GET /s/:slug (default Rs 1).
  const [loyaltyPaisaPerPoint, setLoyaltyPaisaPerPoint] = useState(PAISA_PER_POINT);
  const [redeemPoints, setRedeemPoints] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [otpCode, setOtpCode] = useState('');
  const [devCode, setDevCode] = useState<string | undefined>(undefined);
  // cms-012 (4.24): server quote for the exact cart lines; submit stays
  // disabled until a fresh quote exists.
  const [quote, setQuote] = useState<CartQuote | null>(null);
  const [quoteError, setQuoteError] = useState('');
  // SYS-UX-002: bumping this re-runs the quote effect after a retryable error.
  const [quoteReload, setQuoteReload] = useState(0);
  // SYS2-SF-001: an attempt whose outcome we could not confirm (lost response,
  // 5xx, in-flight claim, or a reused key). While set, the Idempotency-Key is
  // never regenerated — a changed payload surfaces an explicit warning instead
  // of silently creating a second order.
  const [ambiguous, setAmbiguous] = useState<CheckoutAttempt | null>(null);
  // Set only after the customer explicitly acknowledges starting a new order.
  const [newOrderIntent, setNewOrderIntent] = useState(false);

  const loadCheckoutData = useCallback(async () => {
    if (!slug) return;
    const localLines = loadCart(slug);
    setCart(localLines);
    setHydrated(true);
    setZonesLoading(true);
    setZonesError('');
    setShopMissing(false);
    try {
      // SYS-SF-006: a failed shop-metadata fetch must surface as a retryable
      // error instead of silently dropping tax_classes and rendering defaults.
      // SYS4-WEB-003: settle the two independent loads separately so a real
      // 404 (SHOP_NOT_FOUND, non-retryable) is not collapsed into the
      // transient zonesError the way a single Promise.all catch did.
      const zonesPromise = fetch(API_BASE + '/s/' + encodeURIComponent(slug) + '/zones', {
        signal: timeoutSignal()
      }).then(async (res) => {
        if (!res.ok) {
          throw new Error(t('checkout.zonesFailed'));
        }
        return (await res.json()) as unknown;
      });
      const shopPromise = getShop(slug);

      const [zonesResult, shopResult] = await Promise.allSettled([zonesPromise, shopPromise]);

      if (zonesResult.status === 'fulfilled') {
        const z = zonesResult.value;
        const zoneList = Array.isArray(z) ? z : [];
        setZones(zoneList);
        if (zoneList.length === 1) {
          // SYS3-WEB-005: auto-select the sole zone via a functional setter so
          // `zoneId` is not a dependency of loadCheckoutData — changing the zone
          // must not re-fetch the zone list + shop metadata (the list is
          // independent of the selection).
          setZoneId((cur) => cur || zoneList[0].id);
        }
      } else {
        setZonesError(t('checkout.dataRetry'));
      }

      if (shopResult.status === 'fulfilled') {
        const shopInfo = shopResult.value;
        if (shopInfo?.tax_classes) {
          setTaxClasses(shopInfo.tax_classes);
        }
        if (shopInfo?.loyalty?.paisaPerPoint) {
          setLoyaltyPaisaPerPoint(shopInfo.loyalty.paisaPerPoint);
        }
      } else if (shopResult.reason instanceof Error && shopResult.reason.message === 'SHOP_NOT_FOUND') {
        setShopMissing(true);
      } else {
        setZonesError(t('checkout.dataRetry'));
      }
    } finally {
      setZonesLoading(false);
    }
  }, [slug, t]);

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
    setQuoteError('');
    let cancelled = false;
    // SYS-PERF-009: debounce rapid qty stepping and abort the superseded
    // request so +/- clicks no longer stack concurrent server quotes.
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const q = await getCartQuote(
            slug,
            cart.map((l) => ({ variantId: l.variantId, qty: l.qty })),
            zoneId || undefined,
            controller.signal
          );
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
          // A superseded request (cleanup abort) is not a failure.
          if (cancelled || (e as { name?: string })?.name === 'AbortError') return;
          // Review fix (MEDIUM): surface the server's own message (e.g.
          // "X is not available for purchase" on PRODUCT_UNAVAILABLE) so the
          // customer learns which line is un-quotable instead of a dead form.
          // AUD-C1-019: a stalled quote resolves as a retryable error.
          setQuoteError(
            isTimeoutError(e)
              ? t('checkout.quoteFailed')
              : e instanceof Error && e.message
                ? e.message
                : t('checkout.quoteFailed')
          );
        }
      })();
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [slug, cart, zoneId, zonesLoading, t, quoteReload]);

  // F-020: pre-quote skeleton only. SYS-SF-006: whenever the server quote
  // exists it is the displayed summary — a client mirror (with DEFAULT_TAX_CLASSES
  // when shop metadata is missing) must never disagree with the charged amount.
  const clientTotals = calculateOrderTotals(
    cart.map((l) => ({
      variantId: l.variantId,
      qty: l.qty,
      unitPricePaisa: l.unitPricePaisa,
      taxClass: l.taxClass ?? 'std'
    })),
    taxClasses,
    null
  );
  const zone = zones.find((z) => z.id === zoneId);
  const clientShippingPaisa = zone
    ? zone.freeAbovePaisa && clientTotals.subtotalPaisa >= zone.freeAbovePaisa
      ? 0
      : zone.chargePaisa
    : 0;
  const total = quote?.subtotalPaisa ?? clientTotals.subtotalPaisa;
  const taxPaisa = quote?.taxPaisa ?? clientTotals.taxPaisa;
  const shippingPaisa = quote?.shippingPaisa ?? clientShippingPaisa;
  const grandTotalPaisa = quote?.totalPaisa ?? total + taxPaisa + shippingPaisa;
  // SYS-SF-006: summary line unit prices come from the quote too.
  const quoteUnitPrice = (variantId: string) =>
    quote?.lines.find((l) => l.variantId === variantId)?.unitPricePaisa;
  // loy-04: client mirror of the server cap (StorefrontService.checkout).
  // The server recomputes authoritatively; this drives the displayed total.
  const loyalty = applyLoyaltyRedemption(grandTotalPaisa, Number(redeemPoints) || 0, loyaltyPaisaPerPoint);
  const payableTotalPaisa = loyalty.payableTotalPaisa;

  const changeQty = (variantId: string, qty: number) => {
    setCart(updateCartQty(variantId, qty, slug));
    // SYS2-SF-001: do NOT mint a new key while an attempt is unresolved — the
    // changed payload then surfaces IDEMPOTENCY_KEY_REUSED (an explicit
    // warning) instead of creating a second order.
    setIdemKey((key) => idempotencyKeyForEdit(ambiguous, key, () => randomId()));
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
    // payload (redeem_points) changes; SYS2-SF-001 applies as in changeQty.
    setIdemKey((key) => idempotencyKeyForEdit(ambiguous, key, () => randomId()));
  };

  // SYS2-SF-001: the customer explicitly accepted that a previous attempt may
  // have succeeded. Only now is a fresh key minted for the new order.
  const startNewOrder = () => {
    setIdemKey(randomId());
    setAmbiguous(null);
    setNewOrderIntent(true);
    setError('');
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
    // The acknowledged new-order intent is now being acted on.
    setNewOrderIntent(false);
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
        // AUD-C1-019: a stalled submit must resolve (the catch below turns it
        // into the SYS2-SF-001 recovery warning) rather than pin the button on
        // 'Placing...'.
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
        // SYS2-SF-001: classify BEFORE touching the key. A lost response,
        // 5xx, in-flight claim or a reused key means an order may already
        // exist; keep the key and surface the recovery warning. Minting a new
        // key here is what silently created a duplicate order.
        const kind = classifyCheckoutFailure(res.status, code);
        if (isAmbiguousFailure(kind)) {
          setAmbiguous(attemptForFailure(idemKey, normalizedPhone, kind));
          setError('');
          return;
        }
        const msg =
          typeof body?.detail === 'string'
            ? body.detail
            : typeof body?.message === 'string'
              ? body.message
              : t('checkout.placeFailed');
        setError(msg);
        // F-066 (now via the shared helper): preserve the key on 429 too.
        setIdemKey((key) => idempotencyKeyAfterFailure(kind, key, () => randomId()));
        return;
      }
      setOrder({
        number: body.order.number,
        totalPaisa: body.order.totalPaisa,
        trackingToken: typeof body.trackingToken === 'string' ? body.trackingToken : ''
      });
      // AUD-C2-018: clearCart is failure-safe (returns false instead of
      // throwing), so a storage failure can never redirect this confirmed
      // order into the catch's SYS2-SF-001 recovery state.
      clearCart(slug);
    } catch {
      // SYS2-SF-001: the request may have reached the server even though the
      // response was lost. Keep the key (a retry replays the order) and warn
      // the customer instead of inviting a silent duplicate.
      setAmbiguous(attemptForFailure(idemKey, normalizedPhone, 'network'));
      setError('');
    } finally {
      setBusy(false);
    }
  };

  if (order) {
    return (
      <main className="container">
        <header className="header">
          <span className="brand"><span className="mark">C</span> ClothHub</span>
          <nav className="links">
            <LocaleLink href={'/s/' + encodeURIComponent(slug)}>{t('checkout.backToShop')}</LocaleLink>
            <LangToggle />
          </nav>
        </header>
        <div className="success-wrap">
          <div className="tick">✓</div>
          <h1>{t('checkout.orderPlaced')}</h1>
          <p style={{ margin: '10px 0 4px' }}>
            {/* SYS5-WEB-003: the order number is bidi-isolated LTR. */}
            {t('checkout.order')} <strong><Ltr>{order.number}</Ltr></strong> · {t('checkout.total')}{' '}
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

  // SYS4-WEB-003: a missing shop is non-retryable. The server page already
  // notFound()s on a 404; this branch covers the rare client-detected 404
  // (server fetch transiently failed but the shop is genuinely gone) so it
  // never shows a Retry button that can only fail.
  if (shopMissing) {
    return (
      <main className="container">
        <h1 style={{ fontSize: 24, margin: '14px 0 4px' }}>{t('notFound.title')}</h1>
        <p className="muted">{t('notFound.body')}</p>
        <LocaleLink className="btn" href="/">{t('error.back')}</LocaleLink>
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
        <span className="brand"><span className="mark">C</span> ClothHub</span>
        <nav className="links">
          <LocaleLink href={'/s/' + encodeURIComponent(slug)}>{t('checkout.shopLink')}</LocaleLink>
          <LangToggle />
        </nav>
      </header>

      {/* SYS-UX-010: the form state needs a real h1; section titles below are h2. */}
      <h1 style={{ fontSize: 24, margin: '14px 0 4px' }}>{t('checkout.title')}</h1>

      <div className="steps">
        <span className="s on"><span className="n">1</span> {t('checkout.stepDelivery')}</span>
        <span className="sep"></span>
        <span className="s"><span className="n">2</span> {t('checkout.stepPayment')}</span>
        <span className="sep"></span>
        <span className="s"><span className="n">3</span> {t('checkout.stepConfirmation')}</span>
      </div>

      {priceNotice && (
        <Notice kind="info" role="status" style={{ marginBottom: 16 }}>
          <span>{priceNotice}</span>
        </Notice>
      )}

      {/* SYS2-SF-001: the previous submit's outcome is unknown (or the key
          proves an earlier attempt existed). Surface the context and make
          checking/re-submitting explicit instead of silently duplicating. */}
      {ambiguous && (
        <Notice kind="warn" role="alert" style={{ marginBottom: 16 }}>
          <div style={{ display: 'grid', gap: 8 }}>
            <span>
              {ambiguous.kind === 'key_reused'
                ? t('checkout.keyReused')
                : t('checkout.maybePlaced')}
            </span>
            <span className="muted">
              {t('checkout.attemptPhone', { phone: ambiguous.phone })}
            </span>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <LocaleLink className="btn small ghost" href={checkoutRecoveryHref(slug)}>
                {t('checkout.checkStatus')}
              </LocaleLink>
              <button type="button" className="btn small" onClick={startNewOrder}>
                {t('checkout.startNewOrder')}
              </button>
            </div>
          </div>
        </Notice>
      )}
      {newOrderIntent && !ambiguous && (
        <Notice kind="info" role="status" style={{ marginBottom: 16 }}>
          <span>{t('checkout.newOrderWarning')}</span>
        </Notice>
      )}

      {zonesError && (
        <Notice
          kind="warn"
          role="alert"
          style={{ marginBottom: 16, justifyContent: 'space-between', alignItems: 'center' }}
        >
          <span>{zonesError}</span>
          <button type="button" className="btn small ghost" onClick={() => void loadCheckoutData()}>
            {t('common.retry')}
          </button>
        </Notice>
      )}

      {quoteError && (
        <Notice
          kind="warn"
          role="alert"
          style={{ marginBottom: 16, justifyContent: 'space-between', alignItems: 'center' }}
        >
          <span>{quoteError}</span>
          {/* SYS-UX-002: recover from a transient quote failure without reloading. */}
          <button
            type="button"
            className="btn small ghost"
            onClick={() => {
              setQuoteError('');
              setQuoteReload((n) => n + 1);
            }}
          >
            {t('common.retry')}
          </button>
        </Notice>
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
            <h2 style={{ fontSize: 16, marginBottom: 4 }}>{t('checkout.deliveryDetails')}</h2>
            <label>
              {t('checkout.name')}
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t('checkout.namePh')}
                autoComplete="name"
                aria-describedby={error ? 'checkout-error' : undefined}
                required
              />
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
                autoComplete="tel"
                aria-invalid={phone.trim().length > 0 && !isPhoneValid}
                aria-describedby={error ? 'checkout-error' : undefined}
                required
              />
            </label>
            <label>
              {t('checkout.address')}
              <input
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder={t('account.addressPlaceholder')}
                autoComplete="street-address"
                aria-describedby={error ? 'checkout-error' : undefined}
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
            {error && (
              <Notice kind="err" role="alert" id="checkout-error" style={{ marginTop: 8 }}>
                {error}
              </Notice>
            )}
          </div>

          <div className="form" style={{ maxWidth: 'none', marginTop: 16 }}>
            <h2 style={{ fontSize: 16, marginBottom: 4 }}>{t('checkout.loyaltyTitle')}</h2>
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
                    <Notice kind="info" role="status" style={{ marginTop: 4 }}>
                      <span>{t('checkout.loyaltyOtpSent')}</span>
                    </Notice>
                    {devCode && <p className="muted">{t('checkout.loyaltyDevCode', { code: devCode })}</p>}
                    <div className="row" style={{ gap: 8, alignItems: 'center' }}>
                      <input
                        value={otpCode}
                        onChange={(e) => setOtpCode(e.target.value)}
                        placeholder="------"
                        inputMode="numeric"
                        autoComplete="one-time-code"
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
                    amount: formatPaisa((loyaltyBalance ?? 0) * loyaltyPaisaPerPoint)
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
                      // payload changes with redemption; SYS2-SF-001 applies.
                      setIdemKey((key) =>
                        idempotencyKeyForEdit(ambiguous, key, () => randomId())
                      );
                    }}
                  />
                </label>
                <button type="button" className="btn small ghost" onClick={resetLoyalty}>
                  {t('checkout.loyaltyRemove')}
                </button>
              </>
            )}
            {loyaltyError && (
              <Notice kind="err" role="alert" style={{ marginTop: 8 }}>
                {loyaltyError}
              </Notice>
            )}
          </div>

          <div className="form" style={{ maxWidth: 'none', marginTop: 16 }}>
            <h2 style={{ fontSize: 16, marginBottom: 4 }}>{t('checkout.stepPayment')}</h2>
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
          <h2 style={{ fontSize: 16 }}>{t('checkout.summary')}</h2>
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
                    <Ltr>{formatPaisa((quoteUnitPrice(l.variantId) ?? l.unitPricePaisa) * l.qty)}</Ltr>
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
