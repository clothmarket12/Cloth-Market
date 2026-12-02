import { useEffect, useRef, useState } from 'react';
import { formatPktDateTime } from '@clothmarket/shared';
import { API, api, boundedFetch, formatPaisa, getAuthHeaders, isSessionValid, refreshAccessToken, type InvoiceLookup, type OrderDetail } from '../lib/api';
import { Ltr } from '../lib/bidi';
import { useI18n } from '../lib/i18n';
import { paymentMethodLabel, sourceLabel } from '../lib/labels';

interface Props {
  orderId: string;
  /** Screen-owned status translator (also used for timeline/line statuses). */
  statusLabel: (status: string) => string;
  onClose: () => void;
}

export default function OrderDetailDrawer({ orderId, statusLabel, onClose }: Props) {
  const { t } = useI18n();
  const [detail, setDetail] = useState<OrderDetail | null>(null);
  const [invoice, setInvoice] = useState<InvoiceLookup | null>(null);
  const [error, setError] = useState('');
  const [printBusy, setPrintBusy] = useState(false);
  // dash-10 review fixes: focus management + blob lifecycle.
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useRef<HTMLElement | null>(null);
  const blobUrlRef = useRef<string | null>(null);

  // dash-10: authoritative re-read of GET /orders/:orderId so the drawer shows
  // post-void/return state instead of a possibly stale list row. The invoice
  // lookup is best-effort — orders without one simply hide the reprint button.
  useEffect(() => {
    let cancelled = false;
    setDetail(null);
    setInvoice(null);
    setError('');
    api<OrderDetail>('/orders/' + encodeURIComponent(orderId))
      .then(async (d) => {
        if (cancelled) return;
        setDetail(d);
        try {
          const inv = await api<InvoiceLookup>('/orders/' + encodeURIComponent(orderId) + '/invoice');
          if (!cancelled) setInvoice(inv);
        } catch {
          /* no invoice for this order */
        }
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [orderId]);

  // dash-10 review fixes: initial focus on the close button, Escape closes,
  // Tab is trapped inside the drawer (a11y parity with PlanPill's dialog).
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      if (e.key === 'Tab' && dialogRef.current) {
        const focusables = dialogRef.current.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (e.shiftKey) {
          if (active === first || !dialogRef.current.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (active === last || !dialogRef.current.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    // Blob lifecycle: revoke any unreleased print URL when the drawer closes
    // (bounded by drawer lifetime; the 10-min fallback covers slow tabs).
    return () => {
      window.removeEventListener('keydown', onKey);
      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current);
        blobUrlRef.current = null;
      }
    };
  }, [onClose]);

  // E7/dash-10: reprint uses the same authenticated blob pattern as PosScreen
  // (a raw <a href> cannot attach JWT/dev headers). The tab is opened
  // synchronously with the click so pop-up blockers allow it.
  const printInvoice = async () => {
    if (!invoice) return;
    setPrintBusy(true);
    setError('');
    const win = window.open('', '_blank');
    try {
      // dash-10 review fix: same 401 → refresh → replay recovery the shared
      // api() helper gives every other call, so a refreshable session never
      // fails the reprint.
      if (!isSessionValid()) await refreshAccessToken();
      const fetchPdf = () =>
        boundedFetch(
          API + '/invoices/' + encodeURIComponent(invoice.number) + '/pdf?format=a4',
          { headers: getAuthHeaders() }
        );
      let res = await fetchPdf();
      if (res.status === 401 && (await refreshAccessToken())) {
        res = await fetchPdf();
      }
      if (!res.ok) {
        let serverMsg = String(res.status);
        try {
          const json = (await res.json()) as { message?: unknown };
          if (typeof json.message === 'string') serverMsg = json.message;
        } catch {
          // non-JSON error body
        }
        throw new Error(t('orders.invoicePrintError', { error: serverMsg }));
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      // dash-10 review fix: the URL lives until the drawer unmounts (effect
      // cleanup above); a 10-min fallback covers tabs that stay open longer.
      blobUrlRef.current = url;
      window.setTimeout(() => {
        if (blobUrlRef.current === url) {
          URL.revokeObjectURL(url);
          blobUrlRef.current = null;
        }
      }, 10 * 60_000);
      const tab = win ?? window.open(url, '_blank');
      if (!tab) {
        if (blobUrlRef.current === url) {
          URL.revokeObjectURL(url);
          blobUrlRef.current = null;
        }
        throw new Error(t('orders.printBlocked'));
      }
      tab.location.href = url;
    } catch (e) {
      if (win && !win.closed) win.close();
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPrintBusy(false);
    }
  };

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside
        className="drawer"
        role="dialog"
        aria-modal="true"
        aria-label={t('orders.detailTitle')}
        aria-busy={!detail && !error}
        ref={dialogRef}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="drawer-head">
          <span className="drawer-title">
            {t('orders.detailTitle')}
            {detail ? ' · ' + detail.number : ''}
          </span>
          <button className="drawer-close" onClick={onClose} aria-label={t('orders.detailClose')} ref={closeRef}>
            ×
          </button>
        </div>
        <div className="drawer-body">
          {/* dash-10 review fix: loading/error states are announced. */}
          <div role="status">
            {error && <p className="error">{error}</p>}
            {!detail && !error && <p className="muted">{t('common.loading')}</p>}
          </div>
          {detail && (
            <>
              <section className="drawer-section">
                <h4>{t('orders.detailOrder')}</h4>
                <div className="kv">
                  <span className="k">{t('orders.detailStatus')}</span>
                  <span className="v">
                    <span className="badge info">{statusLabel(detail.status)}</span>
                  </span>
                  <span className="k">{t('orders.detailSource')}</span>
                  <span className="v">{sourceLabel(t, detail.source)}</span>
                  <span className="k">{t('orders.detailCreated')}</span>
                  <span className="v">
                    <Ltr>{formatPktDateTime(detail.createdAt)}</Ltr>
                  </span>
                  {detail.trackingNo && (
                    <>
                      <span className="k">{t('orders.detailTracking')}</span>
                      <span className="v">
                        <Ltr>{detail.trackingNo}</Ltr>
                      </span>
                    </>
                  )}
                </div>
              </section>

              <section className="drawer-section">
                <h4>{t('orders.detailCustomer')}</h4>
                <div className="kv">
                  <span className="k">{t('orders.detailName')}</span>
                  <span className="v">{detail.customerSnapshot?.name ?? '—'}</span>
                  <span className="k">{t('orders.detailPhone')}</span>
                  <span className="v">
                    {detail.customerSnapshot?.phone ? <Ltr>{detail.customerSnapshot.phone}</Ltr> : '—'}
                  </span>
                  <span className="k">{t('orders.detailAddress')}</span>
                  <span className="v">{detail.customerSnapshot?.address ?? t('orders.detailNoAddress')}</span>
                </div>
              </section>

              <section className="drawer-section">
                <h4>{t('orders.detailItems')}</h4>
                <table>
                  <thead>
                    <tr>
                      <th>{t('orders.detailSku')}</th>
                      <th>{t('orders.detailItem')}</th>
                      <th>{t('orders.detailQty')}</th>
                      <th>{t('orders.detailUnit')}</th>
                      <th>{t('orders.detailLineStatus')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.items.map((i) => (
                      <tr key={i.variantId}>
                        <td><Ltr>{i.sku}</Ltr></td>
                        <td>{i.name}</td>
                        <td><Ltr>{String(i.qty)}</Ltr></td>
                        <td><Ltr>{formatPaisa(i.unitPricePaisa)}</Ltr></td>
                        <td>
                          <span className="badge info">{statusLabel(i.status)}</span>
                          {(i.returnedQty ?? 0) > 0 && (
                            <span className="muted"> · {t('orders.detailReturnedQty', { qty: String(i.returnedQty ?? 0) })}</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>

              <section className="drawer-section">
                <h4>{t('orders.detailPayments')}</h4>
                {detail.payments.length === 0 ? (
                  <p className="muted">{t('orders.detailNoPayments')}</p>
                ) : (
                  <table>
                    <thead>
                      <tr>
                        <th>{t('orders.detailPayments')}</th>
                        <th>{t('orders.colPaid')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.payments.map((p, idx) => (
                        <tr key={idx}>
                          <td>{paymentMethodLabel(t, p.method)}{p.gatewayRef ? ' · ' + p.gatewayRef : ''}</td>
                          <td><Ltr>{formatPaisa(p.amountPaisa)}</Ltr></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>

              <section className="drawer-section">
                <h4>{t('orders.detailTotals')}</h4>
                <div className="kv">
                  <span className="k">{t('orders.detailSubtotal')}</span>
                  <span className="v"><Ltr>{formatPaisa(detail.subtotalPaisa)}</Ltr></span>
                  <span className="k">{t('orders.detailDiscount')}</span>
                  <span className="v"><Ltr>{formatPaisa(detail.discountPaisa)}</Ltr></span>
                  <span className="k">{t('orders.detailTax')}</span>
                  <span className="v"><Ltr>{formatPaisa(detail.taxPaisa)}</Ltr></span>
                  <span className="k">{t('orders.detailShipping')}</span>
                  <span className="v"><Ltr>{formatPaisa(detail.shippingPaisa)}</Ltr></span>
                  {(detail.loyaltyRedeemedPaisa ?? 0) > 0 && (
                    <>
                      <span className="k">{t('orders.detailLoyalty')}</span>
                      <span className="v"><Ltr>− {formatPaisa(detail.loyaltyRedeemedPaisa ?? 0)}</Ltr></span>
                    </>
                  )}
                  <span className="k">{t('orders.colTotal')}</span>
                  <span className="v"><Ltr>{formatPaisa(detail.totalPaisa)}</Ltr></span>
                  <span className="k">{t('orders.colPaid')}</span>
                  <span className="v"><Ltr>{formatPaisa(detail.paidPaisa)}</Ltr></span>
                  {(detail.codFlag || detail.paidPaisa < detail.totalPaisa) && (
                    <>
                      <span className="k">{t('orders.detailDue')}</span>
                      <span className="v"><Ltr>{formatPaisa(detail.totalPaisa - detail.paidPaisa)}</Ltr></span>
                    </>
                  )}
                </div>
              </section>

              <section className="drawer-section">
                <h4>{t('orders.detailInvoice')}</h4>
                {invoice ? (
                  <div className="row2">
                    <span><Ltr>{invoice.number}</Ltr></span>
                    {invoice.voided && <span className="badge err">{t('orders.detailInvoiceVoided')}</span>}
                    <button className="btn small" disabled={printBusy} onClick={() => void printInvoice()}>
                      {t('orders.printInvoice')}
                    </button>
                  </div>
                ) : (
                  <p className="muted">{t('orders.detailNoInvoice')}</p>
                )}
              </section>

              <section className="drawer-section">
                <h4>{t('orders.detailTimeline')}</h4>
                {detail.timeline.length === 0 ? (
                  <p className="muted">{t('orders.detailNoTimeline')}</p>
                ) : (
                  <ul className="tl">
                    {detail.timeline.map((ev, idx) => (
                      <li key={idx}>
                        {statusLabel(ev.status)}
                        {/* SYS4-XSYS-002: legacy rows may carry a bare UUID
                            actor — mask it instead of leaking the identifier. */}
                        {ev.by && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ev.by)
                          ? <span className="tl-by"> · {ev.by}</span>
                          : null}
                        {/* dash-10 review fix: dates render LTR like the other kv dates. */}
                        <span className="tl-time"><Ltr>{formatPktDateTime(ev.at)}</Ltr></span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
