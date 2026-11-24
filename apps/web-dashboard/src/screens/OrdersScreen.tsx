import { useCallback, useEffect, useState } from 'react';
import { api, formatPaisa } from '../lib/api';
import type { Order } from '../lib/api';
// F-12: Use DIRECT_ORDER_TRANSITIONS so generic 'delivered' button is not rendered;
// 'delivered' is reached via COD Delivered reconciliation.
import { DIRECT_ORDER_TRANSITIONS } from '@clothmarket/shared';

export default function OrdersScreen() {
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

  const act = async (id: string, to: string) => {
    try {
      await api('/orders/' + id + '/status', 'POST', { to });
      refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const fulfill = async (id: string) => {
    const courier = window.prompt('Courier (tcs / leopard / self):', 'tcs');
    if (!courier) return;
    const tracking = window.prompt('Tracking number:', '');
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
      const amount = window.prompt('COD collected (Rs):', String(totalPaisa / 100));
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
      window.alert('Pickup code issued: ' + res.code + '. Share with customer and click Verify Pickup.');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const verifyPickup = async (id: string) => {
    const code = window.prompt('Enter 4-digit pickup code:');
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
      <h2>Orders</h2>
      <div className="search-row" style={{ marginBottom: 12 }}>
        <select value={statusFilter} onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}>
          <option value="">All statuses</option>
          <option value="pending">pending</option>
          <option value="confirmed">confirmed</option>
          <option value="processing">processing</option>
          <option value="shipped">shipped</option>
          <option value="delivered">delivered</option>
          <option value="returned">returned</option>
          <option value="cancelled">cancelled</option>
        </select>
        <button className="btn small" onClick={refresh}>Refresh</button>
      </div>
      {error && <p className="error">{error}</p>}
      <table>
        <thead>
          <tr><th>Number</th><th>Source</th><th>Status</th><th>Total</th><th>Paid</th><th>Actions</th></tr>
        </thead>
        <tbody>
          {orders.map((o) => (
            <tr key={o.id}>
              <td>{o.number}</td>
              <td>{o.source}</td>
              <td><span className="badge info">{o.status}</span></td>
              <td>{formatPaisa(o.totalPaisa)}</td>
              <td>{formatPaisa(o.paidPaisa)}</td>
              <td>
                {(DIRECT_ORDER_TRANSITIONS[o.status] ?? []).map((to) => (
                  <button key={to} className="btn small" onClick={() => void act(o.id, to)}>{to}</button>
                ))}
                {o.status === 'processing' && (
                  <button className="btn small" onClick={() => void fulfill(o.id)}>Fulfill</button>
                )}{' '}
                {(o.status === 'confirmed' || o.status === 'processing') && (
                  <>
                    <button className="btn small ghost" onClick={() => void pickupCode(o.id)}>Pickup OTP</button>{' '}
                    <button className="btn small ghost" onClick={() => void verifyPickup(o.id)}>Verify Pickup</button>
                  </>
                )}
                {o.status === 'shipped' && (
                  <button className="btn small" onClick={() => void codDelivered(o.id, o.totalPaisa, o.codFlag ?? o.paidPaisa < o.totalPaisa)}>
                    {(o.codFlag ?? o.paidPaisa < o.totalPaisa) ? 'COD delivered' : 'Mark delivered'}
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="row" style={{ marginTop: 12 }}>
        <button className="btn small" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
        <span className="muted">Page {page} of {totalPages} · {total} orders</span>
        <button className="btn small" disabled={page >= totalPages} onClick={() => setPage(page + 1)}>Next</button>
      </div>
    </div>
  );
}
