'use client';

import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Ltr, useI18n } from '@/lib/i18n';
import {
  API_BASE,
  createDispute,
  CustomerAuthError,
  formatPaisa,
  formatPktDateTime,
  getStoredCustomerToken,
  normalizePhone,
  requestReturn,
  requestReturnByToken,
  TrackResult
} from '@/lib/api';

export default function TrackForm() {
  const { t } = useI18n();
  const search = useSearchParams();
  const [number, setNumber] = useState(search.get('number') ?? '');
  const [phone, setPhone] = useState(search.get('phone') ?? '');
  const [slug] = useState(search.get('slug') ?? '');
  const [token] = useState(search.get('t') ?? '');
  const [result, setResult] = useState<TrackResult | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [tokenMode, setTokenMode] = useState(false);

  // FR-ORD-008: inline return request per line item.
  const [returnFor, setReturnFor] = useState<string | null>(null);
  const [returnQtyInput, setReturnQtyInput] = useState('1');
  const [returnReason, setReturnReason] = useState('');
  const [returnError, setReturnError] = useState('');
  const [returnMsg, setReturnMsg] = useState('');
  const [returnBusy, setReturnBusy] = useState(false);

  // E14 (CM-076): order-level dispute from the tracking screen.
  const [disputeOpen, setDisputeOpen] = useState(false);
  const [disputeReason, setDisputeReason] = useState('');
  const [disputeError, setDisputeError] = useState('');
  const [disputeMsg, setDisputeMsg] = useState('');
  const [disputeBusy, setDisputeBusy] = useState(false);

  const track = async () => {
    const cleanNumber = number.trim();
    const normPhone = normalizePhone(phone);
    if (!cleanNumber || !normPhone) return;
    setBusy(true);
    setError('');
    setReturnFor(null);
    setDisputeOpen(false);
    setDisputeMsg('');
    try {
      const qs = new URLSearchParams({ phone: normPhone });
      if (slug.trim()) qs.set('slug', slug.trim());
      const res = await fetch(
        API_BASE + '/track/' + encodeURIComponent(cleanNumber) + '?' + qs.toString()
      );
      if (res.status === 404) {
        setError(t('track.notFound'));
        setResult(null);
        return;
      }
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setError(
          typeof body?.message === 'string'
            ? body.message
            : t('track.failed')
        );
        setResult(null);
        return;
      }
      setResult((await res.json()) as TrackResult);
    } catch {
      setError(t('track.unreachable'));
    } finally {
      setBusy(false);
    }
  };

  // F-035-TOKEN: unguessable per-order token link — no phone or number needed.
  const trackByToken = async () => {
    setBusy(true);
    setError('');
    setTokenMode(true);
    setReturnFor(null);
    setDisputeOpen(false);
    setDisputeMsg('');
    try {
      const res = await fetch(
        API_BASE + '/track/by-token/' + encodeURIComponent(token.trim())
      );
      if (res.status === 404) {
        setError(t('track.notFound'));
        setResult(null);
        return;
      }
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setError(typeof body?.message === 'string' ? body.message : t('track.failed'));
        setResult(null);
        return;
      }
      const data = (await res.json()) as TrackResult;
      setResult(data);
      if (typeof data.number === 'string' && data.number) setNumber(data.number);
    } catch {
      setError(t('track.unreachable'));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (token.trim()) void trackByToken();
    else if (search.get('number') && search.get('phone')) void track();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submitReturn = async (itemId: string, maxRemaining: number) => {
    const parsedQty = Math.max(1, Math.min(maxRemaining, Number.parseInt(returnQtyInput, 10) || 1));
    setReturnBusy(true);
    setReturnError('');
    setReturnMsg('');
    try {
      if (tokenMode) {
        // cms-002: the token flow never collected the phone — submit through
        // the token-scoped endpoint.
        await requestReturnByToken(token, {
          order_item_id: itemId,
          qty: parsedQty,
          reason: returnReason.trim()
        });
      } else {
        await requestReturn({
          order_number: number.trim(),
          phone: normalizePhone(phone),
          order_item_id: itemId,
          qty: parsedQty,
          reason: returnReason.trim(),
          ...(slug.trim() ? { slug: slug.trim() } : {})
        });
      }
      setReturnMsg(t('track.returnSubmitted'));
      setReturnFor(null);
      setReturnReason('');
      // cms-002: refresh through the same channel that loaded the result —
      // track() would no-op in token mode because the phone is empty.
      if (tokenMode) await trackByToken();
      else await track();
    } catch (e) {
      setReturnError(e instanceof Error ? e.message : String(e));
    } finally {
      setReturnBusy(false);
    }
  };

  // E14 (CM-076): order-level dispute. Identity: stored customer session
  // token when present, otherwise the phone typed on this page. A stale
  // token is retried once as a guest with the phone.
  const submitDispute = async () => {
    if (!result) return;
    const normPhone = phone.trim() ? normalizePhone(phone) : '';
    const storedToken = getStoredCustomerToken();
    if (!storedToken && !normPhone) {
      setDisputeError(t('track.disputePhoneRequired'));
      return;
    }
    setDisputeBusy(true);
    setDisputeError('');
    setDisputeMsg('');
    try {
      const input = {
        order_number: result.number,
        reason: disputeReason.trim(),
        ...(slug.trim() ? { slug: slug.trim() } : {})
      };
      try {
        await createDispute(storedToken ? { ...input, token: storedToken } : { ...input, phone: normPhone });
      } catch (err) {
        // E14: invalid customer tokens are rejected (401) rather than
        // silently downgraded — retry once as a guest with the phone.
        if (err instanceof CustomerAuthError && normPhone) {
          await createDispute({ ...input, phone: normPhone });
        } else {
          throw err;
        }
      }
      setDisputeMsg(t('track.disputeSubmitted'));
      setDisputeOpen(false);
      setDisputeReason('');
    } catch (e) {
      setDisputeError(e instanceof Error ? e.message : String(e));
    } finally {
      setDisputeBusy(false);
    }
  };

  return (
    <section className="hero">
      <h1>{t('track.title')}</h1>
      {tokenMode && (
        <p className="muted" style={{ marginBottom: 8 }}>{t('track.tokenMode')}</p>
      )}
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void track();
        }}
      >
        <label>
          {t('track.orderNumber')}
          <input value={number} onChange={(e) => setNumber(e.target.value)} placeholder={t('track.orderPh')} required />
        </label>
        <label>
          {t('track.phoneUsed')}
          <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder={t('track.phonePh')} inputMode="tel" required />
        </label>
        {error && <p className="error">{error}</p>}
        <button type="submit" className="btn" disabled={busy || !number.trim() || !phone.trim()}>
          {busy ? t('track.tracking') : t('track.track')}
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
              {t('status.' + result.status)}
            </span>
            {result.tracking_no ? ' · ' + t('track.trackingNo', { no: result.tracking_no }) : ''}
          </p>
          <ol className="timeline">
            {result.timeline.map((ev, i) => (
              <li key={ev.status + '-' + ev.at + '-' + i}>
                <span>{t('status.' + ev.status)}</span>
                <span className="muted"><Ltr>{formatPktDateTime(ev.at)}</Ltr></span>
              </li>
            ))}
          </ol>
          {/* E14 (CM-076): order-level dispute — customer entry point into
              the admin moderation queue. */}
          {!disputeOpen && !disputeMsg && (
            <button
              type="button"
              className="btn ghost small"
              style={{ marginTop: 16 }}
              onClick={() => {
                setDisputeOpen(true);
                setDisputeError('');
              }}
            >
              {t('track.reportProblem')}
            </button>
          )}
          {disputeOpen && (
            <div className="return-form" style={{ marginTop: 12 }}>
              <label>
                {t('track.disputeReason')}
                <input
                  value={disputeReason}
                  onChange={(e) => setDisputeReason(e.target.value)}
                  placeholder={t('track.disputeReasonPh')}
                  maxLength={1000}
                />
              </label>
              {disputeError && <p className="error">{disputeError}</p>}
              <div className="row">
                <button
                  type="button"
                  className="btn"
                  disabled={disputeBusy || !disputeReason.trim()}
                  onClick={() => void submitDispute()}
                >
                  {disputeBusy ? t('track.submitting') : t('track.submit')}
                </button>
                <button type="button" className="btn ghost" onClick={() => setDisputeOpen(false)}>
                  {t('track.cancel')}
                </button>
              </div>
            </div>
          )}
          {disputeMsg && (
            <div className="notice ok" style={{ marginTop: 16 }}>
              <span>{disputeMsg}</span>
            </div>
          )}
          {/* F-030: Render return submission confirmation outside the collapsible form so it remains visible after closing. */}
          {returnMsg && (
            <div className="notice ok" style={{ marginTop: 16 }}>
              <span>{returnMsg}</span>
            </div>
          )}
          {result.status === 'delivered' && result.return_eligible === false && (
            <div className="notice warn" style={{ marginTop: 16 }}>
              <span>{t('track.returnExpired')}</span>
            </div>
          )}
          {result.items && result.items.length > 0 && (
            <div className="items">
              <h2>{t('track.items')}</h2>
              {result.items.map((item) => {
                const remaining = Math.max(item.qty - item.returned_qty - item.pending_qty, 0);
                const open = returnFor === item.order_item_id;
                // cms-002: number+phone mode cannot submit without the phone;
                // token mode identifies the order by the token instead.
                const canRequestReturn =
                  result.status === 'delivered' &&
                  result.return_eligible !== false &&
                  remaining > 0 &&
                  (tokenMode || phone.trim() !== '');
                return (
                  <div className="item-row" key={item.order_item_id}>
                    <div>
                      <strong>{item.name}</strong>
                      <span className="muted">
                        {' '}
                        · {item.sku} · {item.qty} × <Ltr>{formatPaisa(item.unit_price_paisa)}</Ltr>
                      </span>
                      <div>
                        {item.returned_qty > 0 && (
                          <span className="badge ok">{t('track.returnedCount', { count: item.returned_qty })}</span>
                        )}
                        {item.pending_qty > 0 && (
                          <span className="badge info">{t('track.pendingCount', { count: item.pending_qty })}</span>
                        )}
                        {item.request_status === 'rejected' && item.pending_qty === 0 && (
                          <span className="badge err">
                            {item.rejection_note
                              ? t('track.declinedNote', { note: item.rejection_note })
                              : t('track.declined')}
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
                        {t('track.requestReturn')}
                      </button>
                    )}
                    {open && (
                      <div className="return-form">
                        <label>
                          {t('track.qtyMax', { max: remaining })}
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
                          {t('track.reason')}
                          <input
                            value={returnReason}
                            onChange={(e) => setReturnReason(e.target.value)}
                            placeholder={t('track.reasonPlaceholder')}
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
                            {returnBusy ? t('track.submitting') : t('track.submit')}
                          </button>
                          <button type="button" className="btn ghost" onClick={() => setReturnFor(null)}>
                            {t('track.cancel')}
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
