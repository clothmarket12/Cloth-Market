import { useCallback, useEffect, useState } from 'react';
import { api, formatPaisa } from '../lib/api';
import type { Order } from '../lib/api';
// Single source of truth for BR-11 transitions (shared with the API).
import { ORDER_TRANSITIONS } from '@clothmarket/shared';

export default function OrdersScreen() {
  const [orders, setOrders] = useState<Order[]>([]);
  const [error, setError] = useState('');

  const refresh = useCallback(() => {
    api<{ data: Order[] }>('/orders')
      .then((r) => setOrders(r.data))
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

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

  const codDelivered = async (id: string, totalPaisa: number) => {
    const amount = window.prompt('COD collected (Rs):', String(totalPaisa / 100));
    if (amount === null) return;
    try {
      await api('/orders/' + id + '/cod-delivered', 'POST', { cod_amount_paisa: Math.round(Number(amount) * 100) });
      refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div>
      <h2>Orders</h2>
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
                {(ORDER_TRANSITIONS[o.status] ?? []).map((to) => (
                  <button key={to} className="btn small" onClick={() => void act(o.id, to)}>{to}</button>
                ))}
                {o.status === 'processing' && (
                  <button className="btn small" onClick={() => void fulfill(o.id)}>Fulfill</button>
                )}
                {o.status === 'shipped' && (
                  <button className="btn small" onClick={() => void codDelivered(o.id, o.totalPaisa)}>COD delivered</button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
