import { useCallback, useEffect, useState } from 'react';
import { api, formatPaisa } from '../lib/api';
import { Ltr } from '../lib/bidi';
import { useI18n } from '../lib/i18n';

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
  const { t } = useI18n();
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
      <h2>{t('customers.title')}</h2>
      {error && <p className="error">{error}</p>}
      <div className="row">
        <input
          placeholder={t('customers.searchPlaceholder')}
          value={q}
          onChange={(e) => { setQ(e.target.value); setPage(1); }}
        />
        <button
          className="btn"
          disabled={selected.length !== 2 || busy}
          onClick={() => void merge()}
        >
          {t('customers.merge', { selected: String(selected.length) })}
        </button>
      </div>
      {busy && <p className="muted">{t('common.loading')}</p>}
      <table>
        <thead>
          <tr>
            <th>{t('customers.colSelect')}</th>
            <th>{t('customers.colName')}</th>
            <th>{t('customers.colPhone')}</th>
            <th>{t('customers.colEmail')}</th>
            <th>{t('customers.colAddresses')}</th>
            <th>{t('customers.colOrders')}</th>
            <th>{t('customers.colTotalSpent')}</th>
            <th>{t('customers.colLastOrder')}</th>
          </tr>
        </thead>
        <tbody>
          {customers.map((c) => (
            <tr key={c.id} className={selected.includes(c.id) ? 'selected' : ''}>
              <td>
                <input
                  type="checkbox"
                  aria-label={t('customers.selectRow', { name: c.name || c.phone })}
                  checked={selected.includes(c.id)}
                  onChange={() => toggle(c.id)}
                />
              </td>
              <td>{c.name || '—'}</td>
              <td><Ltr>{c.phone}</Ltr></td>
              <td>{c.email || '—'}</td>
              <td><Ltr>{(c.addresses ?? []).length}</Ltr></td>
              <td><Ltr>{c.totalOrders}</Ltr></td>
              <td><Ltr>{formatPaisa(c.totalSpentPaisa)}</Ltr></td>
              <td><Ltr>{c.lastOrderAt ? new Date(c.lastOrderAt).toLocaleDateString('en-PK') : '—'}</Ltr></td>
            </tr>
          ))}
          {customers.length === 0 && !busy && (
            <tr><td colSpan={8} className="muted">{t('customers.noCustomers')}</td></tr>
          )}
        </tbody>
      </table>
      <div className="row">
        <button className="btn small" disabled={page <= 1} onClick={() => setPage(page - 1)}>{t('common.previous')}</button>
        <span className="muted">{t('customers.pageInfo', { page: String(meta.page), pages: String(totalPages), total: String(meta.total) })}</span>
        <button className="btn small" disabled={page >= totalPages} onClick={() => setPage(page + 1)}>{t('common.next')}</button>
      </div>
    </div>
  );
}
