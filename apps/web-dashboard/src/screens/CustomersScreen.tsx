import { useCallback, useEffect, useState } from 'react';
import { api, formatPaisa } from '../lib/api';

interface Customer {
  id: string;
  name: string;
  phone: string;
  email?: string;
  addresses: string[];
  notes?: string;
  totalOrders: number;
  totalSpentPaisa: number;
  lastOrderAt?: string;
  createdAt: string;
}

interface CustomerPage {
  data: Customer[];
  meta: { page: number; page_size: number; total: number };
}

export default function CustomersScreen() {
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [meta, setMeta] = useState({ page: 1, page_size: 20, total: 0 });
  const [selected, setSelected] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const refresh = useCallback((qry: string, p: number) => {
    setBusy(true);
    api<CustomerPage>('/customers?q=' + encodeURIComponent(qry) + '&page=' + p + '&page_size=20')
      .then((r) => {
        setCustomers(r.data);
        setMeta(r.meta);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false));
  }, []);

  // oxlint-disable-next-line react/set-state-in-effect -- fetch-on-mount + refetch on filter change
  useEffect(() => refresh(q, page), [refresh, q, page]);

  const toggle = (id: string) =>
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id].slice(0, 2)));

  const merge = async () => {
    if (selected.length !== 2) return;
    setBusy(true);
    try {
      await api('/customers/merge', 'POST', { keep_id: selected[0], merge_id: selected[1] });
      setSelected([]);
      refresh(q, page);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const totalPages = Math.max(1, Math.ceil(meta.total / meta.page_size));

  return (
    <div>
      <h2>Customers</h2>
      {error && <p className="error">{error}</p>}
      <div className="row">
        <input
          placeholder="Search name / phone"
          value={q}
          onChange={(e) => { setQ(e.target.value); setPage(1); }}
        />
        <button
          className="btn"
          disabled={selected.length !== 2 || busy}
          onClick={() => void merge()}
        >
          Merge ({selected.length}/2)
        </button>
      </div>
      {busy && <p className="muted">Loading…</p>}
      <table>
        <thead>
          <tr>
            <th>Select</th>
            <th>Name</th>
            <th>Phone</th>
            <th>Email</th>
            <th>Addresses</th>
            <th>Orders</th>
            <th>Total spent</th>
            <th>Last order</th>
          </tr>
        </thead>
        <tbody>
          {customers.map((c) => (
            <tr key={c.id} className={selected.includes(c.id) ? 'selected' : ''}>
              <td>
                <input
                  type="checkbox"
                  checked={selected.includes(c.id)}
                  onChange={() => toggle(c.id)}
                />
              </td>
              <td>{c.name || '—'}</td>
              <td>{c.phone}</td>
              <td>{c.email || '—'}</td>
              <td>{(c.addresses ?? []).length}</td>
              <td>{c.totalOrders}</td>
              <td>{formatPaisa(c.totalSpentPaisa)}</td>
              <td>{c.lastOrderAt ? new Date(c.lastOrderAt).toLocaleDateString('en-PK') : '—'}</td>
            </tr>
          ))}
          {customers.length === 0 && !busy && (
            <tr><td colSpan={8} className="muted">No customers found.</td></tr>
          )}
        </tbody>
      </table>
      <div className="row">
        <button className="btn small" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
        <span className="muted">Page {meta.page} of {totalPages} · {meta.total} customers</span>
        <button className="btn small" disabled={page >= totalPages} onClick={() => setPage(page + 1)}>Next</button>
      </div>
    </div>
  );
}
