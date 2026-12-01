import { useCallback, useEffect, useState } from 'react';
import { formatPktDateTime } from '@clothmarket/shared';
import ReadOnlyBanner from '../components/ReadOnlyBanner';
import { api, getActiveTenantId, getStoredUserPhone } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { getSessionRole } from '../lib/role';
import { usePrompts } from '../lib/usePrompts';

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
  const { t } = useI18n();
  // AUD-C1-037: approve/reject (PIN-elevated) are hidden in a scoped read-only
  // support session; the request list stays visible. Gate on `scoped` rather
  // than canMutate — refunds are a staff permission (not OwnerGuard), so
  // canMutate would wrongly hide them from staff/manager sessions.
  const { isOwner, canMutate, scoped } = getSessionRole();
  // AUD-C1-044: in-app replacement for the blocking native prompts.
  const { prompt, dialogs } = usePrompts();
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

  const statusLabel = (status: string): string => {
    switch (status) {
      case 'pending':
        return t('status.pending');
      case 'approved':
        return t('status.approved');
      case 'rejected':
        return t('status.rejected');
      case 'refund':
        return t('status.refund');
      case 'replace':
        return t('status.replace');
      default:
        return status;
    }
  };

  const resolve = async (id: string, action: 'refund' | 'replace' | 'restock' | 'reject') => {
    setNotice('');
    setError('');
    try {
      let note = '';
      if (action === 'reject') {
        const prompted = await prompt(t('returns.rejectionPrompt'), '');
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
          const phone = await prompt(t('common.managerPhonePrompt'), getStoredUserPhone());
          if (!phone) throw e;
          const pin = await prompt(t('common.managerPinPrompt'), '');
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
      setNotice(action === 'reject' ? t('returns.rejectedNotice') : t('returns.approvedNotice'));
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div>
      {/* SYS2-UX-004: this screen previously had no heading at all; match the
          sibling screens' h2 titles. */}
      <h2>{t('returns.title')}</h2>
      {isOwner && !canMutate && <ReadOnlyBanner />}
      <div className="search-row" style={{ marginBottom: 14 }}>
        {/* SYS2-UX-005: like the sibling filters, the select needs an
            accessible name. */}
        <select aria-label={t('returns.statusFilter')} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="pending">{t('returns.pending')}</option>
          <option value="approved">{t('returns.approved')}</option>
          <option value="rejected">{t('returns.rejected')}</option>
          <option value="">{t('returns.all')}</option>
        </select>
        <button className="btn" onClick={() => void load()}>{busy ? t('common.loading') : t('common.refresh')}</button>
      </div>
      {/* SYS2-UX-005: return-resolution failures/confirmations are announced
          live, matching CatalogScreen's role=alert/status convention. */}
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="ok" role="status">{notice}</p>}
      {rows.length === 0 && !busy && <p className="muted">{t('returns.noRequests')}</p>}
      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))' }}>
        {rows.map((r) => (
          <div className="card" key={r.id}>
            <p>
              <strong>{r.item_name}</strong> <span className="muted">({r.sku})</span>
            </p>
            <p className="muted">
              {t('returns.orderLine', { order: r.order_number, phone: r.customer_phone, date: formatPktDateTime(r.created_at) })}
            </p>
            <p>{t('returns.qtyLine', { qty: String(r.requested_qty), reason: r.reason })}</p>
            <span className={'badge ' + (r.status === 'pending' ? '' : r.status === 'approved' ? 'ok' : 'warn')}>{statusLabel(r.status)}</span>
            {r.resolution && <span className="muted"> · {statusLabel(r.resolution)}</span>}
            {r.status === 'pending' && !scoped && (
              <div className="search-row" style={{ marginTop: 10 }}>
                <button className="btn small" onClick={() => void resolve(r.id, 'refund')}>{t('returns.approveRefund')}</button>
                <button className="btn small" onClick={() => void resolve(r.id, 'restock')}>{t('returns.refundRestock')}</button>
                <button className="btn small" onClick={() => void resolve(r.id, 'replace')}>{t('returns.replaceRestock')}</button>
                <button className="btn small warn" onClick={() => void resolve(r.id, 'reject')}>{t('returns.reject')}</button>
              </div>
            )}
          </div>
        ))}
      </div>
      {dialogs}
    </div>
  );
}
