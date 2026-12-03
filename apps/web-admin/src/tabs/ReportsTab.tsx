import { useCallback, useEffect, useState } from 'react';
import { api, formatPaisa, formatPktDateTime, toHundredths } from '../lib/api';
import OrderCaseBlock from '../components/OrderCaseBlock';
import { Bdi } from '../lib/bidi';
import { shopStatusLabel } from '../lib/shop-status';
import type { AdminReport, AdminReportsMeta, AdminReportsResponse, ReportDetail } from '../types';
import { CaseHistoryTable } from './CaseHistoryTable';

// Reports tab (ARCH-008): dispute/content case queue with filters, bulk actions, case detail, remedies, moderation.
export default function ReportsTab(props: {
  setError: (message: string) => void;
  askConfirm: (message: string) => Promise<boolean>;
  askPrompt: (message: string, defaultValue?: string) => Promise<string | null>;
  registerReload: (fn: () => void | Promise<void>) => () => void;
}) {
  const { setError, askConfirm, askPrompt, registerReload } = props;
  const [reports, setReports] = useState<AdminReport[] | null>(null);
  const [reportsMeta, setReportsMeta] = useState<AdminReportsMeta>({ page: 1, page_size: 20, total: 0 });
  const [reportsLoading, setReportsLoading] = useState(false);
  const [reportKind, setReportKind] = useState<AdminReport['kind'] | ''>('');
  const [reportStatus, setReportStatus] = useState<AdminReport['status'] | ''>('');
  const [reportPage, setReportPage] = useState(1);
  // adm-16: case workflow — selection for bulk actions, detail panel state, and a per-report (or 'bulk') in-flight guard.
  const [reportSelection, setReportSelection] = useState<Set<string>>(new Set());
  const [reportDetail, setReportDetail] = useState<ReportDetail | null>(null);
  const [reportDetailLoading, setReportDetailLoading] = useState(false);
  const [reportBusy, setReportBusy] = useState<string | null>(null);
  // Reports tab — filters refetch automatically (loadReports depends on them) and reset to page 1.
  const loadReports = useCallback(async () => {
    setReportsLoading(true);
    try {
      const params = new URLSearchParams();
      if (reportKind) params.set('kind', reportKind);
      if (reportStatus) params.set('status', reportStatus);
      params.set('page', String(reportPage));
      params.set('page_size', '20');
      const res = (await api('/admin/reports?' + params.toString())) as AdminReportsResponse;
      setReports(res.data);
      setReportsMeta(res.meta);
      setError('');
    } catch (e) {
      setReports(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setReportsLoading(false);
    }
  }, [reportKind, reportStatus, reportPage, setError]);
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- async fetch kicked off on tab mount
    void loadReports();
  }, [loadReports]);
  useEffect(() => registerReload(loadReports), [registerReload, loadReports]);
  const onKindFilter = (value: string) => {
    setReportKind(value as AdminReport['kind'] | '');
    setReportPage(1);
    // SYS5-ADM-001: selection must not outlive the visible list — bulk actions
    // act on the rows shown, so stale ids are dropped on filter change.
    setReportSelection(new Set());
  };
  const onStatusFilter = (value: string) => {
    setReportStatus(value as AdminReport['status'] | '');
    setReportPage(1);
    setReportSelection(new Set());
  };
  const goToPage = (page: number) => {
    // SYS5-ADM-001: clear selection when leaving the page — selected ids must
    // not follow the operator across pages.
    setReportSelection(new Set());
    setReportPage(page);
  };
  const actOnReport = async (report: AdminReport, action: 'resolve' | 'dismiss') => {
    const verb = action === 'resolve' ? 'Resolve' : 'Dismiss';
    if (!(await askConfirm(verb + ' this report?'))) return;
    const note = await askPrompt(verb + ' this report — resolution note (optional):');
    // Cancelling the prompt returns null — abort instead of acting without a note.
    if (note === null) return;
    // SYS5-ADM-002: same in-flight guard as rule/remedy/moderate — buttons are
    // disabled while reportBusy === report.id, one action per report at a time.
    setReportBusy(report.id);
    try {
      await api('/admin/reports/' + report.id + '/resolve', 'POST', {
        action,
        resolution: note.trim() || undefined
      });
      setError('');
      await loadReports();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setReportBusy(null);
    }
  };
  // ---- adm-16: case detail + remedies + moderation + bulk ----
  const openReportDetail = async (id: string) => {
    setReportDetail(null);
    setReportDetailLoading(true);
    try {
      setReportDetail((await api('/admin/reports/' + id)) as ReportDetail);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setReportDetailLoading(false);
    }
  };
  const reloadAfterAction = async () => {
    await loadReports();
    if (reportDetail) await openReportDetail(reportDetail.id);
  };
  const ruleOnReport = async (ruling: 'ruled_buyer' | 'ruled_shop') => {
    const d = reportDetail;
    if (!d) return;
    const note = await askPrompt('Ruling note (recorded with the case):');
    if (note === null) return;
    setReportBusy(d.id);
    try {
      await api('/admin/reports/' + d.id + '/resolve', 'POST', { action: 'resolve', ruling, resolution: note.trim() || undefined });
      setError('');
      await reloadAfterAction();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setReportBusy(null);
    }
  };
  const remedyOnReport = async (action: 'refund' | 'cancel') => {
    const d = reportDetail;
    if (!d) return;
    let body: { action: 'refund' | 'cancel'; amount_paisa?: number; note?: string };
    if (action === 'refund') {
      const paid = d.target?.order?.paidPaisa ?? 0; // pre-fill: plain rupees parsed by toHundredths; display uses formatPaisa
      const raw = await askPrompt('Refund amount (PKR):', (paid / 100).toFixed(2));
      if (raw === null) return;
      // AUD-C3-026: parse rupee text straight to paisa (no float multiply) — '1.005' stores 101, not 100.
      const amountPaisa = toHundredths(raw);
      if (!Number.isFinite(amountPaisa) || amountPaisa <= 0) {
        setError('Enter a positive refund amount.');
        return;
      }
      if (amountPaisa > paid) {
        setError('Refund cannot exceed the collected amount (' + formatPaisa(paid) + ').');
        return;
      }
      if (!(await askConfirm('Refund ' + formatPaisa(amountPaisa) + ' for order ' + (d.target?.order?.number ?? '') + '?'))) return;
      body = { action, amount_paisa: amountPaisa, note: 'Admin dispute refund' };
    } else {
      if (!(await askConfirm('Cancel order ' + (d.target?.order?.number ?? '') + ' and restore its stock?'))) return;
      body = { action, note: 'Cancelled via dispute case' };
    }
    setReportBusy(d.id);
    try {
      await api('/admin/reports/' + d.id + '/remedy', 'POST', body);
      setError('');
      await reloadAfterAction();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setReportBusy(null);
    }
  };
  const moderateOnReport = async (action: 'approve' | 'remove' | 'ban') => {
    const d = reportDetail;
    if (!d) return;
    const verb = action === 'approve' ? 'Approve' : action === 'remove' ? 'Remove' : 'Ban';
    const warning =
      action === 'ban'
        ? ' Banning suspends the shop and blocks the owner account.'
        : action === 'remove'
          ? ' The reported content will be taken down (product archived / shop suspended).'
          : '';
    if (!(await askConfirm(verb + ' this report?' + warning))) return;
    setReportBusy(d.id);
    try {
      await api('/admin/reports/' + d.id + '/moderate', 'POST', { action, note: verb + ' — content moderation' });
      setError('');
      await reloadAfterAction();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setReportBusy(null);
    }
  };
  const bulkActOnReports = async (action: 'resolve' | 'dismiss') => {
    // SYS5-ADM-001: prune the payload to the visible OPEN rows — ids selected
    // on another page, or resolved since selection, are never sent.
    const ids = [...reportSelection].filter((id) => visibleOpenIds.includes(id));
    if (ids.length === 0) return;
    const verb = action === 'resolve' ? 'Resolve' : 'Dismiss';
    if (!(await askConfirm(verb + ' ' + ids.length + ' selected report(s)?'))) return;
    const note = await askPrompt(verb + ' note for the batch (optional):');
    if (note === null) return;
    setReportBusy('bulk');
    try {
      const res = (await api('/admin/reports/bulk', 'POST', { ids, action, resolution: note.trim() || undefined })) as {
        results: { id: string; ok: boolean; code?: string }[];
      };
      const failed = res.results.filter((r) => !r.ok);
      setError(failed.length > 0 ? failed.length + ' report(s) skipped (' + [...new Set(failed.map((f) => f.code))].join(', ') + ')' : '');
      setReportSelection(new Set());
      setReportDetail(null);
      await loadReports();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setReportBusy(null);
    }
  };
  // SYS5-ADM-001: the visible OPEN rows are the only valid bulk targets.
  const visibleOpenIds = (reports ?? []).filter((r) => r.status === 'open').map((r) => r.id);
  const visibleSelectedCount = [...reportSelection].filter((id) => visibleOpenIds.includes(id)).length;
  const offScreenCount = reportSelection.size - visibleSelectedCount;
  const reportTotalPages = Math.max(1, Math.ceil(reportsMeta.total / reportsMeta.page_size));
  return (
    <>
    <div className="filters" style={{ marginBottom: 16 }}>
      <label>
        Kind{' '}
        <select value={reportKind} onChange={(e) => onKindFilter(e.target.value)}>
          <option value="">All</option>
          <option value="dispute">Dispute</option>
          <option value="content">Content</option>
        </select>
      </label>
      <label>
        Status{' '}
        <select value={reportStatus} onChange={(e) => onStatusFilter(e.target.value)}>
          <option value="">All</option>
          <option value="open">Open</option>
          <option value="resolved">Resolved</option>
          <option value="dismissed">Dismissed</option>
        </select>
      </label>
    </div>
    {/* adm-16: bulk bar + case-detail panel render even when the list is
        empty (review fix — they must not sit inside the length>0 branch). */}
    {reportSelection.size > 0 && (
      <div className="card" style={{ marginBottom: 12, padding: 12 }}>
        <strong className="small">{visibleSelectedCount} selected</strong>{' '}
        <button className="btn small" disabled={reportBusy !== null || visibleSelectedCount === 0} onClick={() => void bulkActOnReports('resolve')}>Bulk resolve</button>{' '}
        <button className="btn small warn" disabled={reportBusy !== null || visibleSelectedCount === 0} onClick={() => void bulkActOnReports('dismiss')}>Bulk dismiss</button>{' '}
        <button className="btn small ghost" onClick={() => setReportSelection(new Set())}>Clear</button>
        {/* SYS5-ADM-001: surface ids that are not on the visible open list so
            the operator knows the bulk action covers fewer rows than selected. */}
        {offScreenCount > 0 && (
          <span className="small muted"> ({offScreenCount} selected row{offScreenCount === 1 ? '' : 's'} not in view — bulk actions apply to the visible open rows only)</span>
        )}
        {reportBusy === 'bulk' && <span className="small muted">Working…</span>}
      </div>
    )}
    {reportDetailLoading && <p className="muted" role="status">Loading case…</p>}
    {!reportDetailLoading && reportDetail && (
      <div className="card" style={{ marginBottom: 16 }}>
        <div className="row2" style={{ alignItems: 'center' }}>
          <h3>Case {reportDetail.id.slice(0, 8)} · {reportDetail.kind} · {reportDetail.targetType} #{reportDetail.targetId}</h3>
          <button className="btn small ghost" onClick={() => setReportDetail(null)}>Close</button>
        </div>
        <p className="small" style={{ margin: '0 0 8px' }}>
          Reporter: <Bdi>{reportDetail.reporterName || '—'}</Bdi>
          {reportDetail.reporterPhone && <> (<Bdi>{reportDetail.reporterPhone}</Bdi>)</>}
          {' · '}Tenant: <Bdi>{reportDetail.tenantName || reportDetail.tenantId.slice(0, 8)}</Bdi>
        </p>
        <p className="small" style={{ margin: '0 0 8px' }}>“<Bdi>{reportDetail.reason}</Bdi>”</p>
        <p className="small" style={{ margin: '0 0 8px' }}>
          <span className={'badge ' + (reportDetail.status === 'open' ? 'warn' : reportDetail.status === 'resolved' ? 'ok' : 'muted')}>{reportDetail.status}</span>{' '}
          {reportDetail.outcome && <span className="badge info">{reportDetail.outcome}</span>}{' '}
          {reportDetail.remedyPaisa != null && <span className="small">refunded {formatPaisa(reportDetail.remedyPaisa)}</span>}{' '}
          <span className="small" style={{ color: 'var(--muted)' }}>
            created {formatPktDateTime(reportDetail.createdAt)}
            {reportDetail.resolvedAt ? ' · resolved ' + formatPktDateTime(reportDetail.resolvedAt) + (reportDetail.resolvedByName ? ' by ' + reportDetail.resolvedByName : '') : ''}
          </span>
        </p>
        {reportDetail.resolution && <p className="small" style={{ margin: '0 0 8px' }}>Resolution: “<Bdi>{reportDetail.resolution}</Bdi>”</p>}
        {reportDetail.target?.order && <OrderCaseBlock order={reportDetail.target.order} />}
        {reportDetail.target?.product && (
          <div className="small">
            Product: <Bdi>{reportDetail.target.product.name}</Bdi> · status{' '}
            <span className={'badge ' + (reportDetail.target.product.status === 'active' ? 'ok' : 'muted')}>{reportDetail.target.product.status}</span>
            {' · '}variants: {reportDetail.target.product.variants.map((v) => <Bdi key={v.sku}>{v.sku}</Bdi> + ' (' + formatPaisa(v.pricePaisa) + ', stock ' + v.stock + ')').join('; ')}
            {' · '}shop: <Bdi>{reportDetail.target.product.shop?.name ?? '—'}</Bdi>
          </div>
        )}
        {reportDetail.target?.shop && (
          <div className="small">
            Shop: <Bdi>{reportDetail.target.shop.name}</Bdi> (<Bdi>/{reportDetail.target.shop.slug}</Bdi>) · status{' '}
            <span className={'badge ' + (reportDetail.target.shop.status === 'approved' ? 'ok' : 'warn')}>{shopStatusLabel(reportDetail.target.shop.status)}</span>
            {reportDetail.target.shop.suspendedReason && <span style={{ color: 'var(--muted)' }}> — “<Bdi>{reportDetail.target.shop.suspendedReason}</Bdi>”</span>}
          </div>
        )}
        {reportDetail.history.length > 0 && (
          <CaseHistoryTable history={reportDetail.history} />
        )}
        {reportDetail.status === 'open' && (
          <div className="row2" style={{ marginTop: 12 }}>
            {reportDetail.kind === 'dispute' && (
              <>
                <button className="btn small" disabled={reportBusy !== null} onClick={() => void actOnReport(reportDetail, 'resolve')}>Resolve</button>{' '}
                <button className="btn small" disabled={reportBusy !== null} onClick={() => void ruleOnReport('ruled_buyer')}>Rule for buyer</button>{' '}
                <button className="btn small" disabled={reportBusy !== null} onClick={() => void ruleOnReport('ruled_shop')}>Rule for shop</button>{' '}
                {/* SYS4-ADM-001: Refund/Cancel order are order-specific remedies;
                    a dispute can target a product or shop instead, so only offer
                    them when an order target actually exists. */}
                {reportDetail.target?.order ? (
                  <>
                    <button className="btn small" disabled={reportBusy !== null} onClick={() => void remedyOnReport('refund')}>Refund</button>{' '}
                    <button className="btn small warn" disabled={reportBusy !== null} onClick={() => void remedyOnReport('cancel')}>Cancel order</button>{' '}
                  </>
                ) : (
                  <span className="small muted">No order target — refund/cancel unavailable.</span>
                )}
              </>
            )}
            {reportDetail.kind === 'content' && (
              <>
                <button className="btn small" disabled={reportBusy !== null} onClick={() => void moderateOnReport('approve')}>Approve</button>{' '}
                <button className="btn small warn" disabled={reportBusy !== null} onClick={() => void moderateOnReport('remove')}>Remove</button>{' '}
                <button className="btn small warn" disabled={reportBusy !== null} onClick={() => void moderateOnReport('ban')}>Ban</button>{' '}
              </>
            )}
            <button className="btn small ghost" disabled={reportBusy !== null} onClick={() => void actOnReport(reportDetail, 'dismiss')}>Dismiss</button>
            {reportBusy === reportDetail.id && <span className="small muted">Working…</span>}
          </div>
        )}
      </div>
    )}
    {reportsLoading && <p className="muted" role="status">Loading…</p>}
    {!reportsLoading && reports && reports.length === 0 && (
      <p className="muted">No reports found{reportKind || reportStatus ? ' for the selected filters' : ''}.</p>
    )}
    {!reportsLoading && reports && reports.length > 0 && (
    <div className="tablewrap">
    <table>
      <thead>
        <tr>
          <th>
            <input
              type="checkbox"
              aria-label="Select all open reports"
              checked={reports.filter((r) => r.status === 'open').length > 0 && reports.filter((r) => r.status === 'open').every((r) => reportSelection.has(r.id))}
              onChange={(e) => {
                const open = reports.filter((r) => r.status === 'open');
                setReportSelection(e.target.checked ? new Set(open.map((r) => r.id)) : new Set());
              }}
            />
          </th>
          <th>Kind</th>
          <th>Target</th>
          <th>Tenant</th>
          <th>Reporter</th>
          <th>Reason</th>
          <th>Status</th>
          <th>Created</th>
          <th>Action</th>
        </tr>
      </thead>
      <tbody>
        {reports.map((r) => (
          <tr key={r.id}>
            <td><input
                type="checkbox"
                aria-label={'Select report ' + r.id}
                disabled={r.status !== 'open'}
                checked={reportSelection.has(r.id)}
                onChange={(e) => {
                  const next = new Set(reportSelection);
                  if (e.target.checked) next.add(r.id); else next.delete(r.id);
                  setReportSelection(next);
                }}
              /></td>
            <td>
              <span className={'badge ' + (r.kind === 'dispute' ? 'warn' : 'info')}>{r.kind}</span>
            </td>
            {/* AUD-C1-042: real button (not a row onClick) — keyboard-reachable case detail. */}
            <td className="small truncate" title={r.targetType + ' #' + r.targetId}><button type="button" className="link" onClick={() => void openReportDetail(r.id)}>{r.targetType} #{r.targetId}</button></td>
            <td><Bdi>{r.tenantName || r.tenantId.slice(0, 8)}</Bdi></td>
            <td className="small"><Bdi>{r.reporterName || '—'}</Bdi>{r.reporterPhone && <> (<Bdi>{r.reporterPhone}</Bdi>)</>}</td>
            <td className="small truncate" title={r.reason}><Bdi>{r.reason}</Bdi></td>
            <td>
              <span className={'badge ' + (r.status === 'open' ? 'warn' : r.status === 'resolved' ? 'ok' : 'muted')}>
                {r.status}
              </span>
              {r.outcome && (
                <div className="small" style={{ color: 'var(--muted)', marginTop: 4 }}>
                  {r.outcome}
                </div>
              )}
              {r.resolution && (
                <div className="small" style={{ color: 'var(--muted)', marginTop: 4 }}>
                  “{r.resolution}”
                </div>
              )}
            </td>
            <td className="small">{formatPktDateTime(r.createdAt)}</td>
            <td>
              {r.status === 'open' && (
                <>
                  {/* SYS5-ADM-002: disable while this row's resolve/dismiss is in flight. */}
                  <button className="btn small" disabled={reportBusy === r.id} onClick={() => void actOnReport(r, 'resolve')}>Resolve</button>{' '}
                  <button className="btn small warn" disabled={reportBusy === r.id} onClick={() => void actOnReport(r, 'dismiss')}>Dismiss</button>
                </>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
    </div>
    )}
    <div className="row2" style={{ marginBottom: 28 }}>
      <button className="btn small ghost" disabled={reportsMeta.page <= 1} onClick={() => goToPage(reportsMeta.page - 1)}>
        ← Prev
      </button>
      <span className="small">
        Page {reportsMeta.page} of {reportTotalPages} · {reportsMeta.total} report{reportsMeta.total === 1 ? '' : 's'}
      </span>
      <button className="btn small ghost" disabled={reportsMeta.page >= reportTotalPages} onClick={() => goToPage(reportsMeta.page + 1)}>
        Next →
      </button>
    </div>
    </>
  );
}
