'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import {
  API_BASE,
  CustomerAuthError,
  CustomerMe,
  formatPaisa,
  getCustomerMe,
  normalizePhone,
  requestCustomerOtp,
  updateCustomerAddresses,
  verifyCustomerOtp
} from '../../lib/api';

const TOKEN_KEY = 'clothmarket_customer_token';
const SLUG_KEY = 'clothmarket_customer_slug';

function badgeClass(status: string): string {
  if (status === 'approved' || status === 'delivered') return 'ok';
  if (status === 'pending') return 'warn';
  if (status === 'rejected' || status === 'cancelled') return 'err';
  return 'info';
}

export default function AccountForm() {
  const [slug, setSlug] = useState('demo-shop');
  const [shops, setShops] = useState<{ slug: string; shop_name: string }[]>([]);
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
  const [addressMsg, setAddressMsg] = useState('');

  const loadMe = useCallback(async (token: string) => {
    try {
      const data = await getCustomerMe(token);
      setMe(data);
      setAddresses(data.profile.addresses ?? []);
      setStep('signed-in');
    } catch (err) {
      // F-067: Clear stale JWT from localStorage on 401/403 so the user is not stuck in an invalid state.
      if (err instanceof CustomerAuthError && (err.status === 401 || err.status === 403)) {
        localStorage.removeItem(TOKEN_KEY);
        setMe(null);
        setStep('request');
      }
      setError(err instanceof Error ? err.message : 'Could not load your account');
    }
  }, []);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const savedSlug = localStorage.getItem(SLUG_KEY);
      if (savedSlug) setSlug(savedSlug);
      const token = localStorage.getItem(TOKEN_KEY);
      if (token) void loadMe(token);
    }
    fetch(API_BASE + '/marketplace/shops')
      .then((r) => (r.ok ? r.json() : []))
      .then((rows) => {
        if (Array.isArray(rows) && rows.length > 0) {
          setShops(rows as { slug: string; shop_name: string }[]);
        }
      })
      .catch(() => {});
  }, [loadMe]);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const t = setInterval(() => setResendCooldown((c) => Math.max(0, c - 1)), 1000);
    return () => clearInterval(t);
  }, [resendCooldown]);

  async function sendCode() {
    const normPhone = normalizePhone(phone);
    if (!/^\+?[0-9]{10,15}$/.test(normPhone)) {
      setError('Please enter a valid 11-digit Pakistani phone number.');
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
      setError(err instanceof Error ? err.message : 'Could not send code');
    } finally {
      setBusy(false);
    }
  }

  async function verify() {
    setBusy(true);
    setError('');
    try {
      const res = await verifyCustomerOtp(slug, phone, code);
      localStorage.setItem(TOKEN_KEY, res.access_token);
      localStorage.setItem(SLUG_KEY, slug);
      await loadMe(res.access_token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid or expired code');
    } finally {
      setBusy(false);
    }
  }

  function signOut() {
    localStorage.removeItem(TOKEN_KEY);
    setMe(null);
    setPhone('');
    setCode('');
    setDevCode(undefined);
    setAddresses([]);
    setNewAddress('');
    setStep('request');
  }

  async function persistAddresses(nextAddresses: string[]) {
    const token = localStorage.getItem(TOKEN_KEY);
    if (!token) return;
    setSavingAddresses(true);
    setAddressMsg('');
    try {
      const data = await updateCustomerAddresses(token, nextAddresses);
      setMe(data);
      setAddresses(data.profile.addresses ?? []);
      setAddressMsg('Saved');
    } catch (err) {
      if (err instanceof CustomerAuthError && (err.status === 401 || err.status === 403)) {
        signOut();
      }
      setAddressMsg(err instanceof Error ? err.message : 'Could not save addresses');
    } finally {
      setSavingAddresses(false);
    }
  }

  if (step === 'signed-in' && me) {
    return (
      <section className="account">
        <h1>My account</h1>
        <div className="account-box" style={{ maxWidth: 640 }}>
          <div className="row" style={{ justifyContent: 'flex-start', flexWrap: 'wrap', gap: 14 }}>
            <span className="avatar-lg">{(me.profile.name?.[0] ?? 'C').toUpperCase()}</span>
            <div>
              <strong>{me.profile.name || 'Customer'}</strong>
              <div className="muted">{me.profile.phone} · Shop: {slug}</div>
              <div style={{ marginTop: 4 }}>
                <span className="badge info">
                  Loyalty balance: {me.profile.loyalty_balance ?? 0} pts
                </span>
              </div>
            </div>
            <button type="button" className="btn ghost" style={{ marginLeft: 'auto' }} onClick={signOut}>
              Sign out
            </button>
          </div>
        </div>

        <div className="items">
          <h2>Orders ({me.orders.length})</h2>
          {me.orders.length === 0 && <p className="muted">No orders yet.</p>}
          {me.orders.map((o) => (
            <div key={o.number} className="item-row">
              <div>
                <strong>{o.number}</strong>
                <div className="muted">
                  {new Date(o.created_at).toLocaleString()} · {o.cod_flag ? 'COD' : 'Prepaid'}
                </div>
              </div>
              <div className="row" style={{ gap: 10 }}>
                <span className={'badge ' + badgeClass(o.status)}>{o.status}</span>
                <strong>{formatPaisa(o.total_paisa)}</strong>
                <Link
                  className="btn small ghost"
                  href={
                    '/track?number=' +
                    encodeURIComponent(o.number) +
                    '&phone=' +
                    encodeURIComponent(me.profile.phone) +
                    '&slug=' +
                    encodeURIComponent(slug)
                  }
                >
                  Track / Return →
                </Link>
              </div>
            </div>
          ))}
        </div>

        <div className="items">
          <h2>Address book ({addresses.length}/20)</h2>
          {addresses.length === 0 && <p className="muted">No saved addresses.</p>}
          {addresses.map((a, i) => (
            <div key={a + '-' + i} className="item-row">
              <span>{a}</span>
              <button
                type="button"
                aria-label={`Remove address ${a}`}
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
              aria-label="New delivery address"
              placeholder="House, street, city"
              value={newAddress}
              onChange={(e) => setNewAddress(e.target.value)}
              style={{ flex: 1 }}
              disabled={addresses.length >= 20}
            />
            <button
              type="submit"
              className="btn ghost"
              disabled={!newAddress.trim() || savingAddresses || addresses.length >= 20}
            >
              Add
            </button>
          </form>
          <div className="row">
            <button type="button" className="btn" disabled={savingAddresses} onClick={() => void persistAddresses(addresses)}>
              {savingAddresses ? 'Saving…' : 'Save addresses'}
            </button>
            {addressMsg && <span className="muted">{addressMsg}</span>}
          </div>
        </div>

        <div className="items">
          <h2>Returns ({me.returns.length})</h2>
          {me.returns.length === 0 && <p className="muted">No return requests.</p>}
          {me.returns.map((r) => (
            <div key={r.id} className="item-row">
              <div>
                <strong>{r.item_name}</strong>
                <div className="muted">
                  {r.order_number} · qty {r.requested_qty} · {r.reason}
                </div>
                {r.resolution && <div className="muted">Resolution: {r.resolution}</div>}
                {r.rejection_note && <div className="err">Note: {r.rejection_note}</div>}
              </div>
              <span className={'badge ' + badgeClass(r.status)}>{r.status}</span>
            </div>
          ))}
        </div>
      </section>
    );
  }

  return (
    <section className="account">
      <h1>My account</h1>
      <form
        className="account-box"
        onSubmit={(e) => {
          e.preventDefault();
          if (step === 'request') void sendCode();
          else void verify();
        }}
      >
        <label className="field">
          Shop
          {shops.length > 0 ? (
            <select
              value={slug}
              disabled={step === 'code'}
              onChange={(e) => setSlug(e.target.value)}
              style={{ padding: '10px 13px', borderRadius: 'var(--r-sm)', border: '1px solid var(--line)' }}
            >
              {shops.map((s) => (
                <option key={s.slug} value={s.slug}>
                  {s.shop_name} ({s.slug})
                </option>
              ))}
            </select>
          ) : (
            <input
              value={slug}
              disabled={step === 'code'}
              onChange={(e) => setSlug(e.target.value)}
              placeholder="demo-shop"
            />
          )}
        </label>
        <label className="field">
          Phone
          <input
            value={phone}
            disabled={step === 'code'}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="03XXXXXXXXX"
            inputMode="tel"
          />
        </label>
        {step === 'request' ? (
          <button type="submit" className="btn" disabled={busy || !phone.trim() || !slug.trim()}>
            {busy ? 'Sending…' : 'Send code'}
          </button>
        ) : (
          <>
            <label className="field">
              Verification code
              <input
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="6-digit code"
                inputMode="numeric"
              />
            </label>
            {devCode && <p className="muted">Dev code (SMS is logged server-side): {devCode}</p>}
            <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
              <button type="submit" className="btn" disabled={busy || code.trim().length !== 6}>
                {busy ? 'Verifying…' : 'Sign in'}
              </button>
              <button
                type="button"
                className="btn ghost"
                disabled={busy || resendCooldown > 0}
                onClick={() => void sendCode()}
              >
                {resendCooldown > 0 ? `Resend (${resendCooldown}s)` : 'Resend code'}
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
                Change phone
              </button>
            </div>
          </>
        )}
        {error && <p className="err">{error}</p>}
      </form>
    </section>
  );
}
