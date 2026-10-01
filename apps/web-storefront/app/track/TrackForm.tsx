'use client';

import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { API_BASE, formatPaisa, requestReturn, TrackResult } from '@/lib/api';

export default function TrackForm() {
  const search = useSearchParams();
  const [number, setNumber] = useState(search.get('number') ?? '');
  const [phone, setPhone] = useState(search.get('phone') ?? '');
  const [result, setResult] = useState<TrackResult | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // FR-ORD-008: inline return request per line item.
  const [returnFor, setReturnFor] = useState<string | null>(null);
  const [returnQty, setReturnQty] = useState(1);
  const [returnReason, setReturnReason] = useState('');
  const [returnError, setReturnError] = useState('');
  const [returnMsg, setReturnMsg] = useState('');
  const [returnBusy, setReturnBusy] = useState(false);

  const track = async () => {
    setBusy(true);
    setError('');
    setReturnFor(null);
    try {
      const res = await fetch(
        API_BASE + '/track/' + encodeURIComponent(number) + '?phone=' + encodeURIComponent(phone)
      );
      if (!res.ok) {
        setError('Order not found — check the number and phone.');
        setResult(null);
        return;
      }
      setResult((await res.json()) as TrackResult);
    } catch {
      setError('Tracking failed. Is the API running on port 3000?');
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (search.get('number') && search.get('phone')) void track();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submitReturn = async (itemId: string) => {
    setReturnBusy(true);
    setReturnError('');
    setReturnMsg('');
    try {
      await requestReturn({
        order_number: number,
        phone,
        order_item_id: itemId,
        qty: returnQty,
        reason: returnReason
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
      <div className="form">
        <label>
          Order number
          <input value={number} onChange={(e) => setNumber(e.target.value)} placeholder="ORD-2026-000001" />
        </label>
        <label>
          Phone used at checkout
          <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="03001234567" />
        </label>
        {error && <p className="error">{error}</p>}
        <button className="btn" disabled={busy || !number || !phone} onClick={track}>
          Track
        </button>
      </div>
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
              <li key={i}>
                <span>{t.status}</span>
                <span className="muted">{new Date(t.at).toLocaleString()}</span>
              </li>
            ))}
          </ol>
          {result.items && result.items.length > 0 && (
            <div className="items">
              <h2>Items</h2>
              {result.items.map((item) => {
                const remaining = Math.max(item.qty - item.returned_qty - item.pending_qty, 0);
                const open = returnFor === item.order_item_id;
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
                      </div>
                    </div>
                    {remaining > 0 && !open && (
                      <button
                        className="btn ghost"
                        onClick={() => {
                          setReturnFor(item.order_item_id);
                          setReturnQty(Math.min(1, remaining));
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
                            value={returnQty}
                            onChange={(e) => setReturnQty(Math.max(1, Math.min(remaining, Number(e.target.value) || 1)))}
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
                        {returnMsg && <p className="ok">{returnMsg}</p>}
                        <div className="row">
                          <button className="btn" disabled={returnBusy || !returnReason.trim()} onClick={() => void submitReturn(item.order_item_id)}>
                            Submit request
                          </button>
                          <button className="btn ghost" onClick={() => setReturnFor(null)}>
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
