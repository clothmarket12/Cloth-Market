'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  CustomerMe,
  formatPaisa,
  getCustomerMe,
  requestCustomerOtp,
  updateCustomerAddresses,
  verifyCustomerOtp
} from '../../lib/api';

const TOKEN_KEY = 'clothmarket_customer_token';

function badgeClass(status: string): string {
  if (status === 'approved' || status === 'delivered') return 'ok';
  if (status === 'pending') return 'warn';
  if (status === 'rejected' || status === 'cancelled') return 'err';
  return 'info';
}

export default function AccountForm() {
  const [slug, setSlug] = useState('demo-shop');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState<'request' | 'code' | 'signed-in'>('request');
  const [devCode, setDevCode] = useState<string | undefined>(undefined);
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
      setError(err instanceof Error ? err.message : 'Could not load your account');
    }
  }, []);

  useEffect(() => {
    const token = typeof window !== 'undefined' ? localStorage.getItem(TOKEN_KEY) : null;
    if (token) void loadMe(token);
  }, [loadMe]);

  async function sendCode() {
    setBusy(true);
    setError('');
    try {
      const res = await requestCustomerOtp(slug, phone);
      setDevCode(res.dev_code);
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

  async function saveAddresses() {
    const token = localStorage.getItem(TOKEN_KEY);
    if (!token) return;
    setSavingAddresses(true);
    setAddressMsg('');
    try {
      const data = await updateCustomerAddresses(token, addresses);
      setMe(data);
      setAddresses(data.profile.addresses ?? []);
      setAddressMsg('Saved');
    } catch (err) {
      setAddressMsg(err instanceof Error ? err.message : 'Could not save addresses');
    } finally {
      setSavingAddresses(false);
    }
  }

  if (step === 'signed-in' && me) {
    return (
      <section className="account">
        <h1>My account</h1>
        <div className="account-box">
          <div className="row" style={{ justifyContent: 'flex-start' }}>
            <span className="avatar-lg">{(me.profile.name?.[0] ?? 'C').toUpperCase()}</span>
            <div>
              <strong>{me.profile.name || 'Customer'}</strong>
              <div className="muted">{me.profile.phone}</div>
            </div>
            <button className="btn ghost" style={{ marginLeft: 'auto' }} onClick={signOut}>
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
                <div className="muted">{new Date(o.created_at).toLocaleString()}</div>
              </div>
              <span className={'badge ' + badgeClass(o.status)}>{o.status}</span>
              <strong>{formatPaisa(o.total_paisa)}</strong>
            </div>
          ))}
        </div>

        <div className="items">
          <h2>Address book</h2>
          {addresses.length === 0 && <p className="muted">No saved addresses.</p>}
          {addresses.map((a, i) => (
            <div key={i} className="item-row">
              <span>{a}</span>
              <button
                className="btn ghost"
                onClick={() => setAddresses(addresses.filter((_, j) => j !== i))}
              >
                ✕
              </button>
            </div>
          ))}
          <div className="row">
            <input
              placeholder="House, street, city"
              value={newAddress}
              onChange={(e) => setNewAddress(e.target.value)}
              style={{ flex: 1 }}
            />
            <button
              className="btn ghost"
              disabled={!newAddress.trim()}
              onClick={() => {
                setAddresses([...addresses, newAddress.trim()]);
                setNewAddress('');
              }}
            >
              Add
            </button>
          </div>
          <div className="row">
            <button className="btn" disabled={savingAddresses} onClick={() => void saveAddresses()}>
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
      <div className="account-box">
        <label className="field">
          Shop
          <input value={slug} onChange={(e) => setSlug(e.target.value)} placeholder="demo-shop" />
        </label>
        <label className="field">
          Phone
          <input
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="03XXXXXXXXX"
            inputMode="tel"
          />
        </label>
        {step === 'request' ? (
          <button className="btn" onClick={sendCode} disabled={busy || !phone}>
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
            <button className="btn" onClick={verify} disabled={busy || code.length !== 6}>
              {busy ? 'Verifying…' : 'Sign in'}
            </button>
          </>
        )}
        {error && <p className="err">{error}</p>}
      </div>
    </section>
  );
}
