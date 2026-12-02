import { useCallback, useEffect, useRef, useState } from 'react';
import OrderDetailDrawer from '../components/OrderDetailDrawer';
import ReadOnlyBanner from '../components/ReadOnlyBanner';
import { api, formatPaisa, getActiveTenantId, getStoredUserPhone } from '../lib/api';
import type { Order } from '../lib/api';
import { Ltr } from '../lib/bidi';
import { toHundredths } from '../lib/decimal';
import { useI18n } from '../lib/i18n';
import { sourceLabel } from '../lib/labels';
import { getSessionRole } from '../lib/role';
import { usePrompts } from '../lib/usePrompts';
import { useRequest } from '../lib/useRequest';
// F-12: Use DIRECT_ORDER_TRANSITIONS so generic 'delivered' button is not rendered;
// 'delivered' is reached via COD Delivered reconciliation.
import { DIRECT_ORDER_TRANSITIONS } from '@clothmarket/shared';

export default function OrdersScreen() {
  const { t } = useI18n();
  // AUD-C1-037: status transitions, courier fulfillment, pickup OTP and COD
  // reconciliation are mutations. They are hidden for a scoped read-only
  // support session. NOTE: the gate is the `scoped` claim, not canMutate —
  // order endpoints are NOT OwnerGuard (SRS: staff may view/fulfill orders),
  // so canMutate (owner/admin only) would wrongly hide them from staff.
  const { isOwner, canMutate, scoped } = getSessionRole();
  // AUD-C1-044: in-app replacements for the blocking native prompt/alert.
  const { prompt, alert, dialogs } = usePrompts();
  const [orders, setOrders] = useState<Order[]>([]);
  const [statusFilter, setStatusFilter] = useState('');
  // dash-10: applied list filters. Search applies on submit (Enter/button);
  // date filters apply immediately, mirroring the status select. The effect
  // refires on any filters object change, so repeat clicks on Search still
  // refetch (no stale-closure hand-rolled fetch).
  const [filters, setFilters] = useState({ q: '', from: '', to: '' });
  const [qInput, setQInput] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  // dash-11: shared loading/error/data state (sequence-guarded; the error
  // banner clears at the start of every run and on success).
  const { loading, error, run, reportError } = useRequest<{ data: Order[]; meta?: { total: number } }>();
  const [detailId, setDetailId] = useState<string | null>(null);
  // shp-03 review fix: courier booking warnings render inline through a live
  // region (never a blocking window.alert).
  const [bookingWarning, setBookingWarning] = useState('');
  const pageSize = 20;
  // dash-10 review fix: focus return for the drawer (the View button that
  // opened it gets focus back on close).
  const detailTriggerRef = useRef<HTMLButtonElement | null>(null);

  const refresh = useCallback(() => {
    const qs = new URLSearchParams({ page: String(page), page_size: String(pageSize) });
    if (statusFilter) qs.set('status', statusFilter);
    if (filters.q) qs.set('q', filters.q);
    // UX-004: date inputs are deliberately sent as bare YYYY-MM-DD — the API
    // owns the Asia/Karachi (PKT) day-boundary expansion (getPktDayRange).
    // Converting them here with UTC parsing would shift the window by +5h.
    if (filters.from) qs.set('from', filters.from);
    if (filters.to) qs.set('to', filters.to);
    run(() => api<{ data: Order[]; meta?: { total: number } }>('/orders?' + qs.toString())).then((r) => {
      if (r) {
        setOrders(r.data);
        setTotal(r.meta?.total ?? r.data.length);
      }
    });
  }, [page, statusFilter, filters, run]);

  const applySearch = () => {
    setPage(1);
    setFilters((f) => ({ ...f, q: qInput.trim() }));
  };

  useEffect(() => refresh(), [refresh]);

  const statusLabel = (status: string): string => {
    switch (status) {
      case 'pending':
        return t('status.pending');
      case 'confirmed':
        return t('status.confirmed');
      case 'processing':
        return t('status.processing');
      case 'shipped':
        return t('status.shipped');
      case 'delivered':
        return t('status.delivered');
      case 'returned':
        return t('status.returned');
      case 'cancelled':
        return t('status.cancelled');
      case 'dispute_refund':
        return t('status.dispute_refund');
      case 'refunded':
        return t('status.refunded');
      default:
        return status;
    }
  };

  const act = async (id: string, to: string) => {
    try {
      await api('/orders/' + id + '/status', 'POST', { to });
      refresh();
    } catch (e) {
      reportError(e);
    }
  };

  const fulfill = async (id: string) => {
    const courier = await prompt(t('orders.courierPrompt'), 'tcs');
    if (!courier) return;
    const tracking = await prompt(t('orders.trackingPrompt'), '');
    if (!tracking) return;
    try {
      // shp-03 (2.16): surface courier gateway failures instead of failing silently.
      const res = await api<{ courierBooking?: { booked: boolean; warning?: string } }>(
        '/orders/' + id + '/fulfill',
        'POST',
        { courier, tracking_no: tracking }
      );
      if (res.courierBooking && !res.courierBooking.booked && res.courierBooking.warning) {
        setBookingWarning(t('orders.courierBookingWarning', { message: res.courierBooking.warning }));
      } else {
        setBookingWarning('');
      }
      refresh();
    } catch (e) {
      reportError(e);
    }
  };

  const codDelivered = async (id: string, totalPaisa: number, codFlag = true) => {
    let codAmountPaisa = 0;
    if (codFlag) {
      const amount = await prompt(t('orders.codCollectedPrompt'), String(totalPaisa / 100));
      if (amount === null) return;
      // AUD-C3-025: parse the typed rupee text straight to paisa (no float multiply).
      codAmountPaisa = toHundredths(amount);
      // SYS4-DSH-002: a cleared/non-numeric/3-decimal input makes toHundredths
      // return NaN, which JSON.stringify serializes to null and the server
      // rejects with a raw COD_AMOUNT_REQUIRED. Surface inline guidance instead,
      // matching the refund/stock-adjust validation in ReportsTab.
      if (!Number.isFinite(codAmountPaisa) || codAmountPaisa <= 0) {
        reportError(new Error(t('orders.codInvalidAmount')));
        return;
      }
    }
    try {
      try {
        await api('/orders/' + id + '/cod-delivered', 'POST', { cod_amount_paisa: codAmountPaisa });
      } catch (e) {
        // SYS2-SEC-002: the endpoint is money-path gated (owner/manager pass
        // directly; staff get 403 PIN_REQUIRED). Elevate once and retry.
        const code = e instanceof Error && 'code' in (e as object) ? String((e as { code?: unknown }).code ?? '') : '';
        if (code !== 'PIN_REQUIRED') throw e;
        const phone = await prompt(t('common.managerPhonePrompt'), getStoredUserPhone());
        if (phone === null) return;
        const pin = await prompt(t('common.managerPinPrompt'), '');
        if (!pin) return;
        const v = await api<{ elevation_token: string }>('/auth/pin/verify', 'POST', {
          phone,
          pin,
          purpose: 'pos_sensitive',
          tenant_id: getActiveTenantId()
        });
        await api('/orders/' + id + '/cod-delivered', 'POST', { cod_amount_paisa: codAmountPaisa }, {
          'x-elevation-token': v.elevation_token
        });
      }
      refresh();
    } catch (e) {
      reportError(e);
    }
  };

  const pickupCode = async (id: string) => {
    try {
      const res = await api<{ code: string }>('/orders/' + id + '/pickup-code', 'POST', {});
      await alert(t('orders.pickupOtp'), t('orders.pickupIssued', { code: res.code }));
    } catch (e) {
      reportError(e);
    }
  };

  const verifyPickup = async (id: string) => {
    const code = await prompt(t('orders.enterPickupCode'));
    if (!code) return;
    try {
      await api('/orders/' + id + '/pickup-code', 'POST', { code });
      refresh();
    } catch (e) {
      reportError(e);
    }
  };

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div>
      <h2>{t('orders.title')}</h2>
      {isOwner && !canMutate && <ReadOnlyBanner />}
      <div className="search-row" style={{ marginBottom: 12 }}>
        <input
          type="text"
          aria-label={t('orders.search')}
          placeholder={t('orders.searchPlaceholder')}
          value={qInput}
          onChange={(e) => setQInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') applySearch(); }}
        />
        <button className="btn small" onClick={applySearch}>{t('orders.search')}</button>
        <label>
          {t('orders.fromDate')}
          <input
            type="date"
            value={filters.from}
            onChange={(e) => { setPage(1); setFilters((f) => ({ ...f, from: e.target.value })); }}
          />
        </label>
        <label>
          {t('orders.toDate')}
          <input
            type="date"
            value={filters.to}
            onChange={(e) => { setPage(1); setFilters((f) => ({ ...f, to: e.target.value })); }}
          />
        </label>
        <select value={statusFilter} onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}>
          <option value="">{t('common.allStatuses')}</option>
          <option value="pending">{t('status.pending')}</option>
          <option value="confirmed">{t('status.confirmed')}</option>
          <option value="processing">{t('status.processing')}</option>
          <option value="shipped">{t('status.shipped')}</option>
          <option value="delivered">{t('status.delivered')}</option>
          <option value="returned">{t('status.returned')}</option>
          <option value="cancelled">{t('status.cancelled')}</option>
          {/* SYS4-DSH-003: refunded / dispute_refund are rendered in rows and the
              drawer but were missing from the filter dropdown — expose them so a
              shop can filter orders by the dispute-remedy statuses. */}
          <option value="refunded">{t('status.refunded')}</option>
          <option value="dispute_refund">{t('status.dispute_refund')}</option>
        </select>
        <button className="btn small" onClick={refresh}>{t('common.refresh')}</button>
      </div>
      {error && (
        <p className="error" role="alert">
          {error.code === 'TIMEOUT'
            ? t('common.requestTimeout')
            : error.code === 'NETWORK'
              ? t('common.networkError')
              : error.message}
        </p>
      )}
      {bookingWarning && <p className="ok" role="status">{bookingWarning}</p>}
      <div className="table-wrap">
      <table>
        <thead>
          <tr><th>{t('orders.colNumber')}</th><th>{t('orders.colSource')}</th><th>{t('orders.colStatus')}</th><th>{t('orders.colTotal')}</th><th>{t('orders.colPaid')}</th><th>{t('orders.colActions')}</th></tr>
        </thead>
        <tbody>
          {loading && orders.length === 0 && [0, 1, 2, 3, 4].map((i) => (
            <tr key={i}>
              <td colSpan={6}>
                <div className="sk" style={{ height: 18 }} />
              </td>
            </tr>
          ))}
          {!loading && orders.length === 0 && (
            <tr>
              <td colSpan={6} className="muted">{t('orders.noOrders')}</td>
            </tr>
          )}
          {orders.map((o) => (
            <tr key={o.id}>
              <td><Ltr>{o.number}</Ltr></td>
              <td>{sourceLabel(t, o.source)}</td>
              <td><span className="badge info">{statusLabel(o.status)}</span></td>
              <td><Ltr>{formatPaisa(o.totalPaisa)}</Ltr></td>
              <td><Ltr>{formatPaisa(o.paidPaisa)}</Ltr></td>
              <td>
                <button
                  className="btn small ghost"
                  ref={o.id === detailId ? detailTriggerRef : undefined}
                  onClick={(e) => {
                    // dash-10 review fix: capture the trigger so focus returns
                    // here when the drawer closes.
                    detailTriggerRef.current = e.currentTarget;
                    setDetailId(o.id);
                  }}
                >
                  {t('orders.view')}
                </button>{' '}
                {!scoped && (
                  <>
                    {(DIRECT_ORDER_TRANSITIONS[o.status] ?? []).map((to) => (
                      <button key={to} className="btn small" onClick={() => void act(o.id, to)}>{statusLabel(to)}</button>
                    ))}
                    {o.status === 'processing' && (
                      <button className="btn small" onClick={() => void fulfill(o.id)}>{t('orders.fulfill')}</button>
                    )}{' '}
                    {(o.status === 'confirmed' || o.status === 'processing') && (
                      <>
                        <button className="btn small ghost" onClick={() => void pickupCode(o.id)}>{t('orders.pickupOtp')}</button>{' '}
                        <button className="btn small ghost" onClick={() => void verifyPickup(o.id)}>{t('orders.verifyPickup')}</button>
                      </>
                    )}
                    {o.status === 'shipped' && (
                      <button className="btn small" onClick={() => void codDelivered(o.id, o.totalPaisa, o.codFlag ?? o.paidPaisa < o.totalPaisa)}>
                        {(o.codFlag ?? o.paidPaisa < o.totalPaisa) ? t('orders.codDelivered') : t('orders.markDelivered')}
                      </button>
                    )}
                  </>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
      <div className="row" style={{ marginTop: 12 }}>
        <button className="btn small" disabled={page <= 1} onClick={() => setPage(page - 1)}>{t('common.previous')}</button>
        <span className="muted">{t('orders.pageInfo', { page: String(page), pages: String(totalPages), total: String(total) })}</span>
        <button className="btn small" disabled={page >= totalPages} onClick={() => setPage(page + 1)}>{t('common.next')}</button>
      </div>
      {detailId && (
        <OrderDetailDrawer
          orderId={detailId}
          statusLabel={statusLabel}
          onClose={() => {
            setDetailId(null);
            // dash-10 review fix: return focus to the View button that opened
            // the drawer.
            requestAnimationFrame(() => detailTriggerRef.current?.focus());
          }}
        />
      )}
      {dialogs}
    </div>
  );
}
