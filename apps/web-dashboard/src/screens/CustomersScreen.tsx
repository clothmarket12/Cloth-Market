import { useCallback, useEffect, useState } from 'react';
import { formatPktDateTime } from '@clothmarket/shared';
import { api, formatPaisa } from '../lib/api';
import { Ltr } from '../lib/bidi';
import { useI18n } from '../lib/i18n';
import ConfirmDialog from '../components/ConfirmDialog';
import ReadOnlyBanner from '../components/ReadOnlyBanner';
import { getSessionRole } from '../lib/role';
import { useModalA11y } from '../lib/useModalA11y';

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

/**
 * SYS3-DSH-001: the customer-detail dialog is a real modal — initial focus on
 * the close button, Escape closes, Tab is trapped inside, and focus returns to
 * the "View" button that opened it. Reuses the same shared useModalA11y the
 * other dashboard dialogs (ConfirmDialog, PlanPill) use.
 */
function CustomerDetailDialog({ detail, onClose }: { detail: Customer; onClose: () => void }) {
  const { t } = useI18n();
  const dialogRef = useModalA11y<HTMLDivElement>(onClose);
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t('customers.detailTitle')}
        ref={dialogRef}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="dialog-head">
          <span className="dialog-title">{detail.name || detail.phone}</span>
          <button className="btn small" onClick={onClose}>{t('customers.detailClose')}</button>
        </div>
        <p className="muted">{t('customers.detailPhone')}: <Ltr>{detail.phone}</Ltr></p>
        <p className="muted">{t('customers.detailEmail')}: {detail.email || '—'}</p>
        <p className="muted">{t('customers.detailNotes')}: {detail.notes || '—'}</p>
        <div>
          <b>{t('customers.detailAddresses')}</b>
          {detail.addresses.length === 0 ? (
            <p className="muted">{t('customers.detailNoAddresses')}</p>
          ) : (
            <ul>{detail.addresses.map((a, i) => <li key={i}><Ltr>{a}</Ltr></li>)}</ul>
          )}
        </div>
        <p className="muted">
          {t('customers.detailOrders')}: <Ltr>{detail.totalOrders}</Ltr> · {t('customers.detailTotalSpent')}: <Ltr>{formatPaisa(detail.totalSpentPaisa)}</Ltr>
        </p>
        <p className="muted">
          {t('customers.detailLastOrder')}: <Ltr>{detail.lastOrderAt ? formatPktDateTime(detail.lastOrderAt) : '—'}</Ltr>
        </p>
        <p className="muted">
          {t('customers.detailCreated')}: <Ltr>{formatPktDateTime(detail.createdAt)}</Ltr>
        </p>
      </div>
    </div>
  );
}

export default function CustomersScreen() {
  const { t } = useI18n();
  // cs-06: POST /customers/merge is OwnerGuard on the server.
  const { isOwner, canMutate } = getSessionRole();
  const [customers, setCustomers] = useState<Customer[]>([]);
  // SYS3-DSH-002: applied query vs live input — search applies on submit
  // (Enter/button) instead of refetching the full list on every keystroke.
  const [q, setQ] = useState('');
  const [qInput, setQInput] = useState('');
  const [page, setPage] = useState(1);
  const [meta, setMeta] = useState({ page: 1, page_size: 20, total: 0 });
  const [selected, setSelected] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // dash-14: direction-blind merge is confirmed first — the dialog names the
  // explicit direction (keep X, merge Y into it).
  const [mergeTargets, setMergeTargets] = useState<{ keep: Customer; merge: Customer } | null>(null);
  // dash-15: customer detail drawer over GET /customers/:customerId.
  const [detail, setDetail] = useState<Customer | null>(null);
  const [detailBusy, setDetailBusy] = useState(false);
  const [detailError, setDetailError] = useState('');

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

  // oxlint-disable-next-line react/set-state-in-effect -- fetch-on-mount + refetch on applied filter/page change
  useEffect(() => refresh(q, page), [refresh, q, page]);

  const applySearch = () => {
    setPage(1);
    setQ(qInput.trim());
  };

  const toggle = (id: string) =>
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id].slice(0, 2)));

  // dash-14: the dialog's confirm resolves the two selected rows by id and
  // merges in the stated direction. A refetch between selection and confirm
  // can drop a row — guard the find() so the dialog never fires on undefined.
  const openMergeDialog = () => {
    if (selected.length !== 2) return;
    const keep = customers.find((c) => c.id === selected[0]);
    const mergeInto = customers.find((c) => c.id === selected[1]);
    if (!keep || !mergeInto) {
      setError(t('customers.mergeReselect'));
      return;
    }
    setMergeTargets({ keep, merge: mergeInto });
  };

  const merge = async () => {
    if (!mergeTargets) return;
    setBusy(true);
    try {
      await api('/customers/merge', 'POST', { keep_id: mergeTargets.keep.id, merge_id: mergeTargets.merge.id });
      // dash-14 review fix: close on success AND failure so the page-level
      // error banner is visible instead of dimmed behind the dialog backdrop.
      setMergeTargets(null);
      setSelected([]);
      refresh(q, page);
    } catch (e) {
      setMergeTargets(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const openDetail = async (id: string) => {
    setDetail(null);
    setDetailError('');
    setDetailBusy(true);
    try {
      setDetail(await api<Customer>('/customers/' + encodeURIComponent(id)));
    } catch (e) {
      const message = e instanceof Error ? e.message : '';
      setDetailError(message || t('customers.detailLoadError'));
    } finally {
      setDetailBusy(false);
    }
  };

  const totalPages = Math.max(1, Math.ceil(meta.total / meta.page_size));

  return (
    <div>
      <h2>{t('customers.title')}</h2>
      {isOwner && !canMutate && <ReadOnlyBanner />}
      {error && <p className="error">{error}</p>}
      <div className="row">
        <input
          type="text"
          aria-label={t('common.search')}
          placeholder={t('customers.searchPlaceholder')}
          value={qInput}
          onChange={(e) => setQInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') applySearch(); }}
        />
        <button className="btn small" onClick={applySearch}>{t('common.search')}</button>
        {canMutate && (
          <button
            className="btn"
            disabled={selected.length !== 2 || busy}
            onClick={openMergeDialog}
          >
            {t('customers.merge', { selected: String(selected.length) })}
          </button>
        )}
      </div>
      {busy && <p className="muted">{t('common.loading')}</p>}
      <div className="table-wrap">
      <table>
        <thead>
          <tr>
            {canMutate && <th>{t('customers.colSelect')}</th>}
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
              {canMutate && (
                <td>
                  <input
                    type="checkbox"
                    aria-label={t('customers.selectRow', { name: c.name || c.phone })}
                    checked={selected.includes(c.id)}
                    onChange={() => toggle(c.id)}
                  />
                </td>
              )}
              <td>
                <button
                  className="link"
                  aria-label={t('customers.viewDetail', { name: c.name || c.phone })}
                  onClick={() => void openDetail(c.id)}
                >
                  {c.name || '—'}
                </button>
              </td>
              <td><Ltr>{c.phone}</Ltr></td>
              <td>{c.email || '—'}</td>
              <td><Ltr>{(c.addresses ?? []).length}</Ltr></td>
              <td><Ltr>{c.totalOrders}</Ltr></td>
              <td><Ltr>{formatPaisa(c.totalSpentPaisa)}</Ltr></td>
              {/* AUD-C1-045: PKT-fixed formatting, matching the order drawer. */}
              <td><Ltr>{c.lastOrderAt ? formatPktDateTime(c.lastOrderAt) : '—'}</Ltr></td>
            </tr>
          ))}
          {customers.length === 0 && !busy && (
            <tr><td colSpan={canMutate ? 8 : 7} className="muted">{t('customers.noCustomers')}</td></tr>
          )}
        </tbody>
      </table>
      </div>
      <div className="row">
        <button className="btn small" disabled={page <= 1} onClick={() => setPage(page - 1)}>{t('common.previous')}</button>
        <span className="muted">{t('customers.pageInfo', { page: String(meta.page), pages: String(totalPages), total: String(meta.total) })}</span>
        <button className="btn small" disabled={page >= totalPages} onClick={() => setPage(page + 1)}>{t('common.next')}</button>
      </div>
      {detailBusy && <p className="muted">{t('common.loading')}</p>}
      {detailError && !detail && <p className="error" role="alert">{detailError}</p>}
      {detail && <CustomerDetailDialog detail={detail} onClose={() => setDetail(null)} />}
      {mergeTargets && (
        <ConfirmDialog
          title={t('customers.mergeTitle')}
          message={t('customers.mergeBody', {
            keep: mergeTargets.keep.name || mergeTargets.keep.phone,
            merge: mergeTargets.merge.name || mergeTargets.merge.phone
          })}
          confirmLabel={t('customers.mergeConfirm', { selected: '2' })}
          busy={busy}
          onConfirm={() => void merge()}
          onCancel={() => setMergeTargets(null)}
        />
      )}
    </div>
  );
}
