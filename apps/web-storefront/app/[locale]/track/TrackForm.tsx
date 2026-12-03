'use client';

import Notice from '@/app/components/Notice';
import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Ltr, statusLabel, useI18n } from '@/lib/i18n';
import {
  API_BASE,
  createDispute,
  formatPaisa,
  formatPktDateTime,
  isTimeoutError,
  normalizePhone,
  requestReturn,
  requestReturnByToken,
  timeoutSignal,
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
  // SYS-UX-003: a ?t= link is token mode from the first render, so the
  // number+phone form never flashes before the auto-track effect runs.
  const [tokenMode, setTokenMode] = useState(() => (search.get('t') ?? '').trim() !== '');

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
  // SYS-SF-003: token links identify via the session cookie. If the BFF says
  // neither a session nor a phone is present (guest token link), reveal the
  // phone field rather than leaving a dead button.
  const [disputeNeedsPhone, setDisputeNeedsPhone] = useState(false);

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
        API_BASE + '/track/' + encodeURIComponent(cleanNumber) + '?' + qs.toString(),
        { signal: timeoutSignal() }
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
        API_BASE + '/track/by-token/' + encodeURIComponent(token.trim()),
        { signal: timeoutSignal() }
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
      setReturnError(
        isTimeoutError(e) ? t('track.unreachable') : e instanceof Error ? e.message : String(e)
      );
    } finally {
      setReturnBusy(false);
    }
  };

  // E14 (CM-076): order-level dispute. SYS-SF-003: the token flow never
  // collects a phone (cms-002), so in token mode the BFF's httpOnly session
  // cookie is the identity. Only the guest path sends the typed phone; if the
  // BFF reports no session either, reveal the phone field and retry.
  const submitDispute = async () => {
    if (!result) return;
    const normPhone = phone.trim() ? normalizePhone(phone) : '';
    const usePhone = !tokenMode || disputeNeedsPhone;
    if (usePhone && !normPhone) {
      setDisputeError(t('track.disputePhoneRequired'));
      return;
    }
    setDisputeBusy(true);
    setDisputeError('');
    setDisputeMsg('');
    try {
      await createDispute({
        order_number: result.number,
        reason: disputeReason.trim(),
        ...(normPhone && usePhone ? { phone: normPhone } : {}),
        ...(slug.trim() ? { slug: slug.trim() } : {})
      });
      setDisputeMsg(t('track.disputeSubmitted'));
      setDisputeOpen(false);
      setDisputeReason('');
      setDisputeNeedsPhone(false);
    } catch (e) {
      const msg = isTimeoutError(e) ? t('track.unreachable') : e instanceof Error ? e.message : String(e);
      // A guest token link with no session: ask for the phone used at checkout.
      if (tokenMode && !normPhone && /(session|phone|identity)/i.test(msg)) {
        setDisputeNeedsPhone(true);
        setDisputeError(t('track.disputePhoneRequired'));
      } else {
        setDisputeError(msg);
      }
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
      {tokenMode ? (
        // SYS-UX-003: token mode has no phone form — give it an explicit refresh
        // control instead of the permanently-disabled number+phone submit.
        <div className="row" style={{ marginBottom: 8 }}>
          <button type="button" className="btn" disabled={busy} onClick={() => void trackByToken()}>
            {busy ? t('track.tracking') : t('common.retry')}
          </button>
        </div>
      ) : (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            void track();
          }}
        >
          <label>
            {t('track.orderNumber')}
            <input
              value={number}
              onChange={(e) => setNumber(e.target.value)}
              placeholder={t('track.orderPh')}
              aria-invalid={!!error}
              aria-describedby={error ? 'track-error' : undefined}
              required
            />
          </label>
          <label>
            {t('track.phoneUsed')}
            <input
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder={t('track.phonePh')}
              inputMode="tel"
              autoComplete="tel"
              aria-invalid={!!error}
              aria-describedby={error ? 'track-error' : undefined}
              required
            />
          </label>
          <button type="submit" className="btn" disabled={busy || !number.trim() || !phone.trim()}>
            {busy ? t('track.tracking') : t('track.track')}
          </button>
        </form>
      )}
      {error && (
        <Notice kind="warn" role="alert" id="track-error" style={{ marginTop: 12 }}>
          <span>{error}</span>
        </Notice>
      )}
      {result && (
        <div style={{ marginTop: 24 }}>
          <p>
            <span
              className={
                'badge ' +
                (result.status === 'delivered' ? 'ok' : result.status === 'cancelled' ? 'warn' : 'info')
              }
            >
              {statusLabel(t, result.status)}
            </span>
            {result.trackingNo ? (
              <>
                {/* SYS5-WEB-003: the tracking number is bidi-isolated LTR. */}
                {' · ' + t('track.trackingNo')} <Ltr>{result.trackingNo}</Ltr>
              </>
            ) : ''}
          </p>
          <ol className="timeline">
            {result.timeline.map((ev, i) => (
              <li key={ev.status + '-' + ev.at + '-' + i}>
                <span>{statusLabel(t, ev.status)}</span>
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
                setDisputeNeedsPhone(false);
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
              {/* SYS-SF-003: guest token links (no session) fall back to the
                  checkout phone only after the BFF asks for it. */}
              {tokenMode && disputeNeedsPhone && (
                <label>
                  {t('track.phoneUsed')}
                  <input
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder={t('track.phonePh')}
                    inputMode="tel"
                    autoComplete="tel"
                    aria-invalid={!!disputeError}
                  />
                </label>
              )}
              {disputeError && (
                <Notice kind="err" role="alert" style={{ marginTop: 8 }}>
                  {disputeError}
                </Notice>
              )}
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
            <Notice kind="ok" role="status" style={{ marginTop: 16 }}>
              <span>{disputeMsg}</span>
            </Notice>
          )}
          {/* F-030: Render return submission confirmation outside the collapsible form so it remains visible after closing. */}
          {returnMsg && (
            <Notice kind="ok" role="status" style={{ marginTop: 16 }}>
              <span>{returnMsg}</span>
            </Notice>
          )}
          {result.status === 'delivered' && result.returnEligible === false && (
            <div className="notice warn" style={{ marginTop: 16 }}>
              <span>{t('track.returnExpired')}</span>
            </div>
          )}
          {result.items && result.items.length > 0 && (
            <div className="items">
              <h2>{t('track.items')}</h2>
              {result.items.map((item) => {
                const remaining = Math.max(item.qty - item.returnedQty - item.pendingQty, 0);
                const open = returnFor === item.orderItemId;
                // cms-002: number+phone mode cannot submit without the phone;
                // token mode identifies the order by the token instead.
                const canRequestReturn =
                  result.status === 'delivered' &&
                  result.returnEligible !== false &&
                  remaining > 0 &&
                  (tokenMode || phone.trim() !== '');
                return (
                  <div className="item-row" key={item.orderItemId}>
                    <div>
                      <strong>{item.name}</strong>
                      <span className="muted">
                        {' '}
                        · {item.sku} · {item.qty} × <Ltr>{formatPaisa(item.unitPricePaisa)}</Ltr>
                      </span>
                      <div>
                        {item.returnedQty > 0 && (
                          <span className="badge ok">{t('track.returnedCount', { count: item.returnedQty })}</span>
                        )}
                        {item.pendingQty > 0 && (
                          <span className="badge info">{t('track.pendingCount', { count: item.pendingQty })}</span>
                        )}
                        {item.requestStatus === 'rejected' && item.pendingQty === 0 && (
                          <span className="badge err">
                            {item.rejectionNote
                              ? t('track.declinedNote', { note: item.rejectionNote })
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
                          setReturnFor(item.orderItemId);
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
                        {returnError && (
                          <Notice kind="err" role="alert" style={{ marginTop: 8 }}>
                            {returnError}
                          </Notice>
                        )}
                        <div className="row">
                          <button
                            type="button"
                            className="btn"
                            disabled={returnBusy || !returnReason.trim()}
                            onClick={() => void submitReturn(item.orderItemId, remaining)}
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
