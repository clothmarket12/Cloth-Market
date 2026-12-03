'use client';

import LocaleLink from '@/app/components/LocaleLink';
import Notice from '@/app/components/Notice';
import { useCallback, useEffect, useState } from 'react';
import { PHONE_NORMALIZED_PATTERN } from '@clothmarket/shared';
import { Ltr, statusLabel, useI18n } from '@/lib/i18n';
import { accountTrackHref } from '@/lib/account-track';
import { isTenantSlug, resolveTenantSlug, ShopOption } from '@/lib/account-tenant';
import {
  API_BASE,
  CustomerAuthError,
  CustomerMe,
  createDispute,
  formatPaisa,
  formatPktDateTime,
  getAccountMe,
  isTimeoutError,
  normalizePhone,
  requestCustomerOtp,
  timeoutSignal,
  updateAccountAddresses,
  updateAccountProfile,
  verifyAccountSession
} from '@/lib/api';

const SLUG_KEY = 'clothmarket_customer_slug';

function badgeClass(status: string): string {
  if (status === 'approved' || status === 'delivered') return 'ok';
  if (status === 'pending') return 'warn';
  if (status === 'rejected' || status === 'cancelled') return 'err';
  return 'info';
}

// SYS3-WEB-002: a save notice carries its outcome so failures render as an
// alert (kind="err", role="alert") instead of the hardcoded success banner.
type SaveNotice = { kind: 'ok' | 'err'; text: string } | null;

export default function AccountForm() {
  const { t } = useI18n();
  // SYS2-SF-003: no hardcoded tenant. The slug starts empty and send-code is
  // disabled until a shop is chosen (or the sole shop is auto-selected).
  const [slug, setSlug] = useState('');
  const [shops, setShops] = useState<ShopOption[]>([]);
  const [shopsLoaded, setShopsLoaded] = useState(false);
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState<'request' | 'code' | 'signed-in'>('request');
  const [devCode, setDevCode] = useState<string | undefined>(undefined);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [me, setMe] = useState<CustomerMe | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [addresses, setAddresses] = useState<string[]>([]);
  const [newAddress, setNewAddress] = useState('');
  const [savingAddresses, setSavingAddresses] = useState(false);
  const [addressMsg, setAddressMsg] = useState<SaveNotice>(null);

  // E14 (CM-076): order dispute from the signed-in account screen.
  const [disputeFor, setDisputeFor] = useState<string | null>(null);
  const [disputeReason, setDisputeReason] = useState('');
  const [disputeError, setDisputeError] = useState('');
  const [disputeMsg, setDisputeMsg] = useState('');
  const [disputeBusy, setDisputeBusy] = useState(false);
  const [email, setEmail] = useState('');
  const [city, setCity] = useState('');
  const [savingContact, setSavingContact] = useState(false);
  const [contactMsg, setContactMsg] = useState<SaveNotice>(null);

  const loadMe = useCallback(async (silent = false) => {
    try {
      const data = await getAccountMe();
      setMe(data);
      setAddresses(data.profile.addresses ?? []);
      setEmail(data.profile.email ?? '');
      setCity(data.profile.city ?? '');
      setStep('signed-in');
    } catch (err) {
      // cms-0xx: clear the httpOnly cookie on 401/403 so the user is not stuck
      // in an invalid session.
      if (err instanceof CustomerAuthError && (err.status === 401 || err.status === 403)) {
        // AUD-C3-019: reuse the audited signOut helper (5s budget + one retry)
        // instead of a fire-and-forget DELETE that could hang forever and leave
        // a stale cm_session cookie behind. signOut also resets me/step, so the
        // user lands back on the 'request' step.
        void signOut();
      }
      // The mount probe (silent) must not surface an error to anonymous
      // visitors — only real actions should show a message.
      if (!silent) {
        setError(
          isTimeoutError(err)
            ? t('account.loadFailed')
            : err instanceof Error
              ? err.message
              : t('account.loadFailed')
        );
      }
    }
  }, [t]);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const savedSlug = localStorage.getItem(SLUG_KEY);
      // SYS2-SF-003: a remembered slug was earned by a successful sign-in, so
      // it is a candidate — never a hardcoded default.
      if (savedSlug) setSlug(resolveTenantSlug(savedSlug, []));
    }
    // Probe the cookie session unconditionally — a 401/403 falls back to the
    // 'request' step silently (the cookie is not readable from JS).
    void loadMe(true);
    fetch(API_BASE + '/marketplace/shops', { signal: timeoutSignal() })
      .then((r) => (r.ok ? r.json() : []))
      .then((rows) => {
        const list = Array.isArray(rows) ? (rows as ShopOption[]) : [];
        if (list.length > 0) setShops(list);
        // SYS2-SF-003: keep the remembered slug only while it is a real shop;
        // auto-select a sole shop and force a choice when several exist.
        setSlug((current) => resolveTenantSlug(current, list));
      })
      .catch(() => {})
      .finally(() => setShopsLoaded(true));
  }, [loadMe]);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const t = setInterval(() => setResendCooldown((c) => Math.max(0, c - 1)), 1000);
    return () => clearInterval(t);
  }, [resendCooldown]);

  async function sendCode() {
    // SYS2-SF-003: authenticate against a real shop, never a fallback tenant.
    if (!isTenantSlug(slug)) {
      setError(t('account.shopRequired'));
      return;
    }
    const normPhone = normalizePhone(phone);
    if (!PHONE_NORMALIZED_PATTERN.test(normPhone)) {
      setError(t('account.phoneInvalid'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await requestCustomerOtp(slug, normPhone);
      setDevCode(res.dev_code);
      setResendCooldown(60);
      setStep('code');
    } catch (err) {
      setError(
        isTimeoutError(err)
          ? t('account.sendFailed')
          : err instanceof Error
            ? err.message
            : t('account.sendFailed')
      );
    } finally {
      setBusy(false);
    }
  }

  async function verify() {
    setBusy(true);
    setError('');
    try {
      await verifyAccountSession(slug, phone, code);
      localStorage.setItem(SLUG_KEY, slug);
      await loadMe();
    } catch (err) {
      // SYS5-WEB-005: a verify-step timeout must show a verify-specific
      // message, not the send-step failure copy.
      setError(
        isTimeoutError(err)
          ? t('account.verifyTimeout')
          : err instanceof Error
            ? err.message
            : t('account.invalidCode')
      );
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    // AUD-C2-017: transition the UI optimistically first (synchronous setters
    // run before the first await), then confirm the httpOnly cookie is cleared.
    // The DELETE now carries the 5s budget and a failure is logged rather than
    // silently leaving a stale session cookie that silently re-signs the user
    // in on reload. One retry covers a transient network blip.
    setMe(null);
    setPhone('');
    setCode('');
    setDevCode(undefined);
    setAddresses([]);
    setNewAddress('');
    setEmail('');
    setCity('');
    setContactMsg(null);
    setDisputeFor(null);
    setDisputeReason('');
    setDisputeError('');
    setDisputeMsg('');
    setStep('request');

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch('/account/session', { method: 'DELETE', signal: timeoutSignal() });
        if (res.ok) return;
      } catch {
        // Network failure/timeout — fall through and retry once.
      }
    }
    console.warn('[account] could not revoke the session cookie; it may persist until the browser closes');
  }

  async function persistAddresses(nextAddresses: string[]) {
    setSavingAddresses(true);
    setAddressMsg(null);
    try {
      const data = await updateAccountAddresses(nextAddresses);
      setMe(data);
      setAddresses(data.profile.addresses ?? []);
      setAddressMsg({ kind: 'ok', text: t('account.saved') });
    } catch (err) {
      if (err instanceof CustomerAuthError && (err.status === 401 || err.status === 403)) {
        void signOut();
      }
      setAddressMsg({
        kind: 'err',
        text: isTimeoutError(err)
          ? t('account.saveFailed')
          : err instanceof Error
            ? err.message
            : t('account.saveFailed')
      });
    } finally {
      setSavingAddresses(false);
    }
  }

  async function persistContact() {
    if (email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setContactMsg({ kind: 'err', text: t('account.emailInvalid') });
      return;
    }
    setSavingContact(true);
    setContactMsg(null);
    try {
      const data = await updateAccountProfile({
        email: email.trim() || null,
        city: city.trim() || null
      });
      setMe(data);
      setEmail(data.profile.email ?? '');
      setCity(data.profile.city ?? '');
      setContactMsg({ kind: 'ok', text: t('account.contactSaved') });
    } catch (err) {
      if (err instanceof CustomerAuthError && (err.status === 401 || err.status === 403)) {
        void signOut();
      }
      setContactMsg({
        kind: 'err',
        text: isTimeoutError(err)
          ? t('account.contactSaveFailed')
          : err instanceof Error
            ? err.message
            : t('account.contactSaveFailed')
      });
    } finally {
      setSavingContact(false);
    }
  }

  // E14 (CM-076): dispute an order using the customer session token (the
  // slug disambiguates the order number across tenants).
  async function submitDispute(orderNumber: string) {
    setDisputeBusy(true);
    setDisputeError('');
    setDisputeMsg('');
    try {
      await createDispute({
        order_number: orderNumber,
        reason: disputeReason.trim(),
        ...(slug.trim() ? { slug: slug.trim() } : {})
      });
      setDisputeMsg(t('account.disputeSubmitted'));
      setDisputeFor(null);
      setDisputeReason('');
    } catch (err) {
      if (err instanceof CustomerAuthError && (err.status === 401 || err.status === 403)) {
        void signOut();
        return;
      }
      setDisputeError(
        isTimeoutError(err) ? t('account.saveFailed') : err instanceof Error ? err.message : t('account.saveFailed')
      );
    } finally {
      setDisputeBusy(false);
    }
  }

  if (step === 'signed-in' && me) {
    return (
      <section className="account">
        <h1>{t('account.title')}</h1>
        <div className="account-box" style={{ maxWidth: 640 }}>
          <div className="row" style={{ justifyContent: 'flex-start', flexWrap: 'wrap', gap: 14 }}>
            <span className="avatar-lg">{(me.profile.name?.[0] ?? 'C').toUpperCase()}</span>
            <div>
              <strong>{me.profile.name || t('account.customer')}</strong>
              <div className="muted">
                {/* SYS5-WEB-003: the phone number is bidi-isolated LTR. */}
                <Ltr>{me.profile.phone}</Ltr> · {t('account.shopPrefix', { slug })}
              </div>
              {me.profile.email && (
                <div className="muted">
                  <Ltr>{me.profile.email}</Ltr>
                  {me.profile.city ? ' · ' + me.profile.city : ''}
                </div>
              )}
              <div style={{ marginTop: 4 }}>
                <span className="badge info">
                  {t('account.loyalty', { pts: me.profile.loyaltyBalance ?? 0 })}
                </span>
              </div>
            </div>
            <button type="button" className="btn ghost" style={{ marginInlineStart: 'auto' }} onClick={signOut}>
              {t('account.signOut')}
            </button>
          </div>
        </div>

        <div className="items">
          <h2>{t('account.orders', { count: me.orders.length })}</h2>
          {me.orders.length === 0 && <p className="muted">{t('account.noOrders')}</p>}
          {me.orders.map((o) => (
            <div key={o.number} className="item-row">
              <div>
                {/* SYS5-WEB-003: the order number is bidi-isolated LTR. */}
                <strong><Ltr>{o.number}</Ltr></strong>
                <div className="muted">
                  {formatPktDateTime(o.createdAt)} · {o.codFlag ? t('checkout.cod') : t('account.prepaid')}
                </div>
              </div>
              <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
                <span className={'badge ' + badgeClass(o.status)}>{statusLabel(t, o.status)}</span>
                <strong>
                  <Ltr>{formatPaisa(o.totalPaisa)}</Ltr>
                </strong>
                <LocaleLink className="btn small ghost" href={accountTrackHref(o, slug)}>
                  {t('account.trackReturn')}
                </LocaleLink>
                {/* E14 (CM-076): per-order dispute entry point. */}
                {disputeFor !== o.number && (
                  <button
                    type="button"
                    className="btn ghost small"
                    onClick={() => {
                      setDisputeFor(o.number);
                      setDisputeReason('');
                      setDisputeError('');
                      setDisputeMsg('');
                    }}
                  >
                    {t('account.reportProblem')}
                  </button>
                )}
              </div>
              {disputeFor === o.number && (
                <div className="return-form" style={{ flexBasis: '100%' }}>
                  <label>
                    {t('account.disputeReason')}
                    <input
                      value={disputeReason}
                      onChange={(e) => setDisputeReason(e.target.value)}
                      placeholder={t('account.disputeReasonPh')}
                      maxLength={1000}
                    />
                  </label>
                  {disputeError && (
                    <Notice kind="err" role="alert" style={{ marginTop: 8 }}>
                      {disputeError}
                    </Notice>
                  )}
                  <div className="row">
                    <button
                      type="button"
                      className="btn small"
                      disabled={disputeBusy || !disputeReason.trim()}
                      onClick={() => void submitDispute(o.number)}
                    >
                      {disputeBusy ? t('track.submitting') : t('track.submit')}
                    </button>
                    <button type="button" className="btn ghost small" onClick={() => setDisputeFor(null)}>
                      {t('track.cancel')}
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))}
          {disputeMsg && (
            <Notice kind="ok" role="status" style={{ marginTop: 12 }}>
              <span>{disputeMsg}</span>
            </Notice>
          )}
        </div>

        <div className="items">
          <h2>{t('account.addressBook', { count: addresses.length })}</h2>
          {addresses.length === 0 && <p className="muted">{t('account.noAddresses')}</p>}
          {addresses.map((a, i) => (
            <div key={a + '-' + i} className="item-row">
              <span>{a}</span>
              <button
                type="button"
                aria-label={t('account.removeAddress', { address: a })}
                className="btn ghost"
                disabled={savingAddresses}
                onClick={() => {
                  const next = addresses.filter((_, j) => j !== i);
                  setAddresses(next);
                  void persistAddresses(next);
                }}
              >
                ✕
              </button>
            </div>
          ))}
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              if (!newAddress.trim() || addresses.length >= 20) return;
              const next = [...addresses, newAddress.trim()];
              setAddresses(next);
              setNewAddress('');
              void persistAddresses(next);
            }}
          >
            <input
              aria-label={t('account.newAddressAria')}
              placeholder={t('account.addressPlaceholder')}
              value={newAddress}
              onChange={(e) => setNewAddress(e.target.value)}
              autoComplete="street-address"
              style={{ flex: 1 }}
              disabled={addresses.length >= 20}
            />
            <button
              type="submit"
              className="btn ghost"
              disabled={!newAddress.trim() || savingAddresses || addresses.length >= 20}
            >
              {t('account.add')}
            </button>
          </form>
          <div className="row">
            <button type="button" className="btn" disabled={savingAddresses} onClick={() => void persistAddresses(addresses)}>
              {savingAddresses ? t('account.saving') : t('account.saveAddresses')}
            </button>
            {addressMsg && (
              <Notice
                kind={addressMsg.kind}
                role={addressMsg.kind === 'ok' ? 'status' : 'alert'}
                style={{ marginTop: 8 }}
              >
                <span>{addressMsg.text}</span>
              </Notice>
            )}
          </div>
        </div>

        <div className="items">
          <h2>{t('account.contactDetails')}</h2>
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              void persistContact();
            }}
          >
            <label className="field">
              {t('account.emailLabel')}
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder={t('account.emailPh')}
                autoComplete="email"
                maxLength={254}
                style={{ minWidth: 240 }}
              />
            </label>
            <label className="field">
              {t('account.cityLabel')}
              <input
                value={city}
                onChange={(e) => setCity(e.target.value)}
                placeholder={t('account.cityPh')}
                autoComplete="address-level2"
                maxLength={100}
                style={{ minWidth: 160 }}
              />
            </label>
            <button type="submit" className="btn" disabled={savingContact}>
              {savingContact ? t('account.saving') : t('account.saveContact')}
            </button>
          </form>
          {contactMsg && (
            <Notice
              kind={contactMsg.kind}
              role={contactMsg.kind === 'ok' ? 'status' : 'alert'}
              style={{ marginTop: 8 }}
            >
              <span>{contactMsg.text}</span>
            </Notice>
          )}
        </div>

        <div className="items">
          <h2>{t('account.returns', { count: me.returns.length })}</h2>
          {me.returns.length === 0 && <p className="muted">{t('account.noReturns')}</p>}
          {me.returns.map((r) => (
            <div key={r.id} className="item-row">
              <div>
                <strong>{r.itemName}</strong>
                <div className="muted">
                  {r.orderNumber} · {t('account.qty', { qty: r.requestedQty })} · {r.reason}
                </div>
                {r.resolution && <div className="muted">{t('account.resolution', { text: r.resolution })}</div>}
                {r.rejectionNote && <div className="err">{t('account.note', { text: r.rejectionNote })}</div>}
              </div>
              <span className={'badge ' + badgeClass(r.status)}>{statusLabel(t, r.status)}</span>
            </div>
          ))}
        </div>
      </section>
    );
  }

  return (
    <section className="account">
      <h1>{t('account.title')}</h1>
      <form
        className="account-box"
        onSubmit={(e) => {
          e.preventDefault();
          if (step === 'request') void sendCode();
          else void verify();
        }}
      >
        <label className="field">
          {t('account.shop')}
          {!shopsLoaded ? (
            // SYS2-SF-003: never show an editable/prefilled slug while the
            // shop list is still loading.
            <select
              disabled
              aria-busy="true"
              value=""
              style={{ padding: '10px 13px', borderRadius: 'var(--r-sm)', border: '1px solid var(--line)' }}
            >
              <option value="">{t('account.shopLoading')}</option>
            </select>
          ) : shops.length > 0 ? (
            <select
              value={slug}
              disabled={step === 'code'}
              onChange={(e) => setSlug(e.target.value)}
              style={{ padding: '10px 13px', borderRadius: 'var(--r-sm)', border: '1px solid var(--line)' }}
            >
              {/* SYS2-SF-003: an explicit choice — the select can no longer hold
                  a value that matches no option. */}
              <option value="" disabled>
                {t('account.shopPlaceholder')}
              </option>
              {shops.map((s) => (
                <option key={s.slug} value={s.slug}>
                  {s.shop_name} ({s.slug})
                </option>
              ))}
            </select>
          ) : (
            // Explicit fallback only when the live list could not be loaded.
            <input
              value={slug}
              disabled={step === 'code'}
              onChange={(e) => setSlug(e.target.value.toLowerCase().trim())}
              placeholder={t('account.slugPh')}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              aria-describedby="account-shop-fallback"
            />
          )}
        </label>
        {shopsLoaded && shops.length === 0 && (
          <p className="muted" id="account-shop-fallback" style={{ margin: '-4px 0 0' }}>
            {t('account.shopFallback')}
          </p>
        )}
        <label className="field">
          {t('account.phoneLabel')}
          <input
            value={phone}
            disabled={step === 'code'}
            onChange={(e) => setPhone(e.target.value)}
            placeholder={t('account.phonePh')}
            inputMode="tel"
            autoComplete="tel"
            aria-invalid={!!error && step === 'request'}
            aria-describedby={error ? 'account-error' : undefined}
          />
        </label>
        {step === 'request' ? (
          <button
            type="submit"
            className="btn"
            disabled={busy || !phone.trim() || !isTenantSlug(slug)}
          >
            {busy ? t('account.sending') : t('account.sendCode')}
          </button>
        ) : (
          <>
            {/* SYS-UX-001: OTP-sent is announced politely. */}
            <Notice kind="info" role="status" style={{ marginTop: 4 }}>
              <span>{t('account.codeSent')}</span>
            </Notice>
            <label className="field">
              {t('account.verificationCode')}
              <input
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder={t('account.codePlaceholder')}
                inputMode="numeric"
                autoComplete="one-time-code"
                aria-invalid={!!error}
                aria-describedby={error ? 'account-error' : undefined}
              />
            </label>
            {devCode && <p className="muted">{t('account.devCode', { code: devCode })}</p>}
            <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
              <button type="submit" className="btn" disabled={busy || code.trim().length !== 6}>
                {busy ? t('account.verifying') : t('account.signIn')}
              </button>
              <button
                type="button"
                className="btn ghost"
                disabled={busy || resendCooldown > 0}
                onClick={() => void sendCode()}
              >
                {resendCooldown > 0 ? t('account.resendIn', { s: resendCooldown }) : t('account.resend')}
              </button>
              <button
                type="button"
                className="btn ghost"
                disabled={busy}
                onClick={() => {
                  setStep('request');
                  setCode('');
                  setError('');
                }}
              >
                {t('account.changePhone')}
              </button>
            </div>
          </>
        )}
        {error && (
          <Notice kind="err" role="alert" id="account-error" style={{ marginTop: 8 }}>
            {error}
          </Notice>
        )}
      </form>
    </section>
  );
}
