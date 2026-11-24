import { useCallback, useEffect, useState } from 'react';
import { api, formatPaisa } from '../lib/api';
import type { Order } from '../lib/api';
import { Ltr } from '../lib/bidi';
import { useI18n } from '../lib/i18n';
// F-12: Use DIRECT_ORDER_TRANSITIONS so generic 'delivered' button is not rendered;
// 'delivered' is reached via COD Delivered reconciliation.
import { DIRECT_ORDER_TRANSITIONS } from '@clothmarket/shared';

export default function OrdersScreen() {
  const { t } = useI18n();
  const [orders, setOrders] = useState<Order[]>([]);
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState('');
  const pageSize = 20;

  const refresh = useCallback(() => {
    const qs = new URLSearchParams({ page: String(page), page_size: String(pageSize) });
    if (statusFilter) qs.set('status', statusFilter);
    api<{ data: Order[]; meta?: { total: number } }>('/orders?' + qs.toString())
      .then((r) => {
        setOrders(r.data);
        setTotal(r.meta?.total ?? r.data.length);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, [page, statusFilter]);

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
      default:
        return status;
    }
  };

  const act = async (id: string, to: string) => {
    try {
      await api('/orders/' + id + '/status', 'POST', { to });
      refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const fulfill = async (id: string) => {
    const courier = window.prompt(t('orders.courierPrompt'), 'tcs');
    if (!courier) return;
    const tracking = window.prompt(t('orders.trackingPrompt'), '');
    if (!tracking) return;
    try {
      await api('/orders/' + id + '/fulfill', 'POST', { courier, tracking_no: tracking });
      refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const codDelivered = async (id: string, totalPaisa: number, codFlag = true) => {
    let codAmountPaisa = 0;
    if (codFlag) {
      const amount = window.prompt(t('orders.codCollectedPrompt'), String(totalPaisa / 100));
      if (amount === null) return;
      codAmountPaisa = Math.round(Number(amount) * 100);
    }
    try {
      await api('/orders/' + id + '/cod-delivered', 'POST', { cod_amount_paisa: codAmountPaisa });
      refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const pickupCode = async (id: string) => {
    try {
      const res = await api<{ code: string }>('/orders/' + id + '/pickup-code', 'POST', {});
      window.alert(t('orders.pickupIssued', { code: res.code }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const verifyPickup = async (id: string) => {
    const code = window.prompt(t('orders.enterPickupCode'));
    if (!code) return;
    try {
      await api('/orders/' + id + '/pickup-code', 'POST', { code });
      refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div>
      <h2>{t('orders.title')}</h2>
      <div className="search-row" style={{ marginBottom: 12 }}>
        <select value={statusFilter} onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}>
          <option value="">{t('common.allStatuses')}</option>
          <option value="pending">{t('status.pending')}</option>
          <option value="confirmed">{t('status.confirmed')}</option>
          <option value="processing">{t('status.processing')}</option>
          <option value="shipped">{t('status.shipped')}</option>
          <option value="delivered">{t('status.delivered')}</option>
          <option value="returned">{t('status.returned')}</option>
          <option value="cancelled">{t('status.cancelled')}</option>
        </select>
        <button className="btn small" onClick={refresh}>{t('common.refresh')}</button>
      </div>
      {error && <p className="error">{error}</p>}
      <table>
        <thead>
          <tr><th>{t('orders.colNumber')}</th><th>{t('orders.colSource')}</th><th>{t('orders.colStatus')}</th><th>{t('orders.colTotal')}</th><th>{t('orders.colPaid')}</th><th>{t('orders.colActions')}</th></tr>
        </thead>
        <tbody>
          {orders.map((o) => (
            <tr key={o.id}>
              <td><Ltr>{o.number}</Ltr></td>
              <td>{o.source}</td>
              <td><span className="badge info">{statusLabel(o.status)}</span></td>
              <td><Ltr>{formatPaisa(o.totalPaisa)}</Ltr></td>
              <td><Ltr>{formatPaisa(o.paidPaisa)}</Ltr></td>
              <td>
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
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="row" style={{ marginTop: 12 }}>
        <button className="btn small" disabled={page <= 1} onClick={() => setPage(page - 1)}>{t('common.previous')}</button>
        <span className="muted">{t('orders.pageInfo', { page: String(page), pages: String(totalPages), total: String(total) })}</span>
        <button className="btn small" disabled={page >= totalPages} onClick={() => setPage(page + 1)}>{t('common.next')}</button>
      </div>
    </div>
  );
}
