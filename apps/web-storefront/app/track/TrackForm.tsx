'use client';

import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { API_BASE, formatPaisa, normalizePhone, requestReturn, TrackResult } from '@/lib/api';

export default function TrackForm() {
  const search = useSearchParams();
  const [number, setNumber] = useState(search.get('number') ?? '');
  const [phone, setPhone] = useState(search.get('phone') ?? '');
  const [slug] = useState(search.get('slug') ?? '');
  const [result, setResult] = useState<TrackResult | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // FR-ORD-008: inline return request per line item.
  const [returnFor, setReturnFor] = useState<string | null>(null);
  const [returnQtyInput, setReturnQtyInput] = useState('1');
  const [returnReason, setReturnReason] = useState('');
  const [returnError, setReturnError] = useState('');
  const [returnMsg, setReturnMsg] = useState('');
  const [returnBusy, setReturnBusy] = useState(false);

  const track = async () => {
    const cleanNumber = number.trim();
    const normPhone = normalizePhone(phone);
    if (!cleanNumber || !normPhone) return;
    setBusy(true);
    setError('');
    setReturnFor(null);
    try {
      const qs = new URLSearchParams({ phone: normPhone });
      if (slug.trim()) qs.set('slug', slug.trim());
      const res = await fetch(
        API_BASE + '/track/' + encodeURIComponent(cleanNumber) + '?' + qs.toString()
      );
      if (res.status === 404) {
        setError('Order not found — check the order number and phone number.');
        setResult(null);
        return;
      }
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setError(
          typeof body?.message === 'string'
            ? body.message
            : 'Unable to track order right now. Please try again.'
        );
        setResult(null);
        return;
      }
      setResult((await res.json()) as TrackResult);
    } catch {
      setError('Unable to reach order tracking right now. Please check your connection and retry.');
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (search.get('number') && search.get('phone')) void track();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submitReturn = async (itemId: string, maxRemaining: number) => {
    const parsedQty = Math.max(1, Math.min(maxRemaining, Number.parseInt(returnQtyInput, 10) || 1));
    setReturnBusy(true);
    setReturnError('');
    setReturnMsg('');
    try {
      await requestReturn({
        order_number: number.trim(),
        phone: normalizePhone(phone),
        order_item_id: itemId,
        qty: parsedQty,
        reason: returnReason.trim(),
        ...(slug.trim() ? { slug: slug.trim() } : {})
      });
      setReturnMsg('Return request submitted — the shop will review it.');
      setReturnFor(null);
      setReturnReason('');
      await track();
    } catch (e) {
      setReturnError(e instanceof Error ? e.message : String(e));
    } finally {
      setReturnBusy(false);
    }
  };

  return (
    <section className="hero">
      <h1>Track your order</h1>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void track();
        }}
      >
        <label>
          Order number
          <input value={number} onChange={(e) => setNumber(e.target.value)} placeholder="ORD-2026-000001" required />
        </label>
        <label>
          Phone used at checkout
          <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="03001234567" inputMode="tel" required />
        </label>
        {error && <p className="error">{error}</p>}
        <button type="submit" className="btn" disabled={busy || !number.trim() || !phone.trim()}>
          {busy ? 'Tracking…' : 'Track'}
        </button>
      </form>
      {result && (
        <div style={{ marginTop: 24 }}>
          <p>
            <span
              className={
                'badge ' +
                (result.status === 'delivered' ? 'ok' : result.status === 'cancelled' ? 'warn' : 'info')
              }
            >
              {result.status}
            </span>
            {result.tracking_no ? ' · Tracking: ' + result.tracking_no : ''}
          </p>
          <ol className="timeline">
            {result.timeline.map((t, i) => (
              <li key={t.status + '-' + t.at + '-' + i}>
                <span>{t.status}</span>
                <span className="muted">{new Date(t.at).toLocaleString()}</span>
              </li>
            ))}
          </ol>
          {/* F-030: Render return submission confirmation outside the collapsible form so it remains visible after closing. */}
          {returnMsg && (
            <div className="notice ok" style={{ marginTop: 16 }}>
              <span>{returnMsg}</span>
            </div>
          )}
          {result.status === 'delivered' && result.return_eligible === false && (
            <div className="notice warn" style={{ marginTop: 16 }}>
              <span>The 7-day return window for this delivered order has expired.</span>
            </div>
          )}
          {result.items && result.items.length > 0 && (
            <div className="items">
              <h2>Items</h2>
              {result.items.map((item) => {
                const remaining = Math.max(item.qty - item.returned_qty - item.pending_qty, 0);
                const open = returnFor === item.order_item_id;
                const canRequestReturn =
                  result.status === 'delivered' &&
                  result.return_eligible !== false &&
                  remaining > 0;
                return (
                  <div className="item-row" key={item.order_item_id}>
                    <div>
                      <strong>{item.name}</strong>
                      <span className="muted">
                        {' '}
                        · {item.sku} · {item.qty} × {formatPaisa(item.unit_price_paisa)}
                      </span>
                      <div>
                        {item.returned_qty > 0 && <span className="badge ok">Returned ×{item.returned_qty}</span>}
                        {item.pending_qty > 0 && <span className="badge info">Return pending ×{item.pending_qty}</span>}
                        {item.request_status === 'rejected' && item.pending_qty === 0 && (
                          <span className="badge err">
                            Return declined{item.rejection_note ? ': ' + item.rejection_note : ''}
                          </span>
                        )}
                      </div>
                    </div>
                    {canRequestReturn && !open && (
                      <button
                        type="button"
                        className="btn ghost"
                        onClick={() => {
                          setReturnFor(item.order_item_id);
                          setReturnQtyInput('1');
                          setReturnError('');
                          setReturnMsg('');
                        }}
                      >
                        Request return
                      </button>
                    )}
                    {open && (
                      <div className="return-form">
                        <label>
                          Quantity (max {remaining})
                          <input
                            type="number"
                            min={1}
                            max={remaining}
                            placeholder="1"
                            value={returnQtyInput}
                            onChange={(e) => setReturnQtyInput(e.target.value)}
                            onBlur={() => {
                              const clamped = Math.max(1, Math.min(remaining, Number.parseInt(returnQtyInput, 10) || 1));
                              setReturnQtyInput(String(clamped));
                            }}
                          />
                        </label>
                        <label>
                          Reason
                          <input
                            value={returnReason}
                            onChange={(e) => setReturnReason(e.target.value)}
                            placeholder="Wrong size / damaged / changed my mind"
                          />
                        </label>
                        {returnError && <p className="error">{returnError}</p>}
                        <div className="row">
                          <button
                            type="button"
                            className="btn"
                            disabled={returnBusy || !returnReason.trim()}
                            onClick={() => void submitReturn(item.order_item_id, remaining)}
                          >
                            {returnBusy ? 'Submitting…' : 'Submit request'}
                          </button>
                          <button type="button" className="btn ghost" onClick={() => setReturnFor(null)}>
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
