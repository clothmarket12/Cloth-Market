import { useCallback, useEffect, useState } from 'react';
import { api, getActiveTenantId } from '../lib/api';

// FR-ORD-008: shop-side view of customer return requests with approve/reject.
interface ReturnRequest {
  id: string;
  order_item_id: string;
  customer_phone: string;
  reason: string;
  requested_qty: number;
  status: string;
  resolution: string | null;
  created_at: string;
  order_number: string;
  item_name: string;
  sku: string;
}

export default function ReturnsScreen() {
  const [statusFilter, setStatusFilter] = useState('pending');
  const [rows, setRows] = useState<ReturnRequest[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      const qs = statusFilter ? '?status=' + statusFilter : '';
      const res = await api<{ data: ReturnRequest[] }>('/returns' + qs);
      setRows(res.data);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- async fetch kicked off on mount
    void load();
  }, [load]);

  const resolve = async (id: string, action: 'refund' | 'replace' | 'restock' | 'reject') => {
    setNotice('');
    setError('');
    try {
      let note = '';
      if (action === 'reject') {
        const prompted = window.prompt('Rejection note (optional):', '');
        if (prompted === null) return;
        note = prompted;
      }
      let elevationToken = '';
      for (let attempt = 0; ; attempt += 1) {
        try {
          const headers: Record<string, string> = elevationToken ? { 'X-Elevation-Token': elevationToken } : {};
          if (action === 'reject') {
            await api('/returns/' + id + '/reject', 'POST', { note: note.trim() || undefined }, headers);
          } else {
            await api(
              '/returns/' + id + '/approve',
              'POST',
              {
                restock: action === 'restock' || action === 'replace',
                resolution: action === 'replace' ? 'replace' : 'refund'
              },
              headers
            );
          }
          break;
        } catch (e) {
          const err = e as { code?: string };
          if (err.code !== 'PIN_REQUIRED' || attempt >= 2) throw e;
          const phone = window.prompt('Manager phone for PIN verification:', '03007778888');
          if (!phone) throw e;
          const pin = window.prompt('Enter 4–6 digit Manager PIN:', '');
          if (!pin) throw e;
          const v = await api<{ elevation_token: string }>('/auth/pin/verify', 'POST', {
            phone,
            pin,
            purpose: 'pos_sensitive',
            tenant_id: getActiveTenantId()
          });
          elevationToken = v.elevation_token;
        }
      }
      setNotice(action === 'reject' ? 'Return rejected.' : 'Return approved.');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div>
      <div className="search-row" style={{ marginBottom: 14 }}>
        <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="pending">Pending</option>
          <option value="approved">Approved</option>
          <option value="rejected">Rejected</option>
          <option value="">All</option>
        </select>
        <button className="btn" onClick={() => void load()}>{busy ? 'Loading…' : 'Refresh'}</button>
      </div>
      {error && <p className="error">{error}</p>}
      {notice && <p className="ok">{notice}</p>}
      {rows.length === 0 && !busy && <p className="muted">No return requests.</p>}
      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))' }}>
        {rows.map((r) => (
          <div className="card" key={r.id}>
            <p>
              <strong>{r.item_name}</strong> <span className="muted">({r.sku})</span>
            </p>
            <p className="muted">
              Order {r.order_number} · {r.customer_phone} · {new Date(r.created_at).toLocaleString()}
            </p>
            <p>Qty: <strong>{r.requested_qty}</strong> — {r.reason}</p>
            <span className={'badge ' + (r.status === 'pending' ? '' : r.status === 'approved' ? 'ok' : 'warn')}>{r.status}</span>
            {r.resolution && <span className="muted"> · {r.resolution}</span>}
            {r.status === 'pending' && (
              <div className="search-row" style={{ marginTop: 10 }}>
                <button className="btn small" onClick={() => void resolve(r.id, 'refund')}>Approve (refund)</button>
                <button className="btn small" onClick={() => void resolve(r.id, 'restock')}>Refund + restock</button>
                <button className="btn small" onClick={() => void resolve(r.id, 'replace')}>Replace + restock</button>
                <button className="btn small warn" onClick={() => void resolve(r.id, 'reject')}>Reject</button>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
