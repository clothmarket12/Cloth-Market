import { useState } from 'react';
import { formatPaisa, formatPktDateTime } from '@clothmarket/shared';
import { authenticatedBlobFetch } from '../lib/session';
import { Bdi } from '../lib/bidi';
import { shopStatusLabel, subscriptionStatusLabel } from '../lib/shop-status';
import SubscribeFormModal from '../modals/SubscribeFormModal';
import { SupportLinkNotice } from './SupportLinkNotice';
import { ShopRowActions } from './ShopRowActions';
import type {
  AdminShopDetail,
  AuditEntry,
  PageMeta,
  Plan,
  PlatformKpis,
  Shop,
  ShopLifecycleAction,
  SupportLink,
  Workspace
} from '../types';

/** ADM-007: live seconds until a one-time support link expires. */
// Shops tab (ARCH-008): shop list + lifecycle actions + audit log, plus the
// in-console shop workspace (adm-25). List/filter/workspace state stays in
// the shell because refresh() and billing read the same shops/plans lists.
export default function ShopsTab(props: {
  shops: Shop[];
  plans: Plan[];
  kpis: PlatformKpis | null;
  audit: AuditEntry[];
  listLoading: boolean;
  shopBusy: string | null;
  shopDetail: AdminShopDetail | null;
  detailLoading: boolean;
  workspace: Workspace | null;
  shopsLoadingMore: boolean;
  shopMeta: PageMeta;
  auditMeta: PageMeta;
  auditLoadingMore: boolean;
  csvBusy: boolean;
  setCsvBusy: (value: boolean) => void;
  // adm-12: the subscribe flow lives in the shell so the open workspace stays
  // in sync after a subscription change.
  saveSubscribe: (
    shop: Shop,
    body: { plan_id: string; cycle: 'monthly' | 'yearly'; reason?: string }
  ) => Promise<string | null>;
  shopSearch: string;
  setShopSearch: (value: string) => void;
  shopStatus: '' | Shop['status'];
  setShopStatus: (value: '' | Shop['status']) => void;
  shopPlan: string;
  setShopPlan: (value: string) => void;
  auditActionInput: string;
  setAuditActionInput: (value: string) => void;
  auditActorInput: string;
  setAuditActorInput: (value: string) => void;
  auditTenantInput: string;
  setAuditTenantInput: (value: string) => void;
  auditFromInput: string; setAuditFromInput: (value: string) => void;
  auditToInput: string; setAuditToInput: (value: string) => void;
  applyAuditFilters: () => void; clearAuditFilters: () => void;
  loadMoreShops: () => Promise<void>; loadMoreAudit: () => Promise<void>;
  buildAuditPath: (cursor?: string | null, format?: 'json' | 'csv') => string;
  loadShopDetail: (id: string) => Promise<void>;
  act: (id: string, action: ShopLifecycleAction, name: string) => Promise<void>;
  openWorkspace: (shop: Shop) => Promise<void>;
  closeWorkspace: () => void;
  openDashboardTab: (shop: Shop, tab: string) => Promise<void>;
  supportLink: SupportLink | null;
  clearSupportLink: () => void;
  setError: (message: string) => void;
}) {
  const workspace = props.workspace;
  const [subscribeModal, setSubscribeModal] = useState<{ shop: Shop } | null>(null); // F-E16: CSV via authenticated blob
  const exportAuditCsv = async () => {

    props.setCsvBusy(true); props.setError('');
    try {
      // adm-15: the export honours the currently applied filters.
      const res = await authenticatedBlobFetch(props.buildAuditPath(null, 'csv'));
      if (!res.ok) {
        let detail = 'HTTP ' + res.status;
        try {
          const j = (await res.json()) as { message?: string };
          if (j.message) detail = j.message;
        } catch {
          /* non-JSON error body */
        }
        throw new Error(detail);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'audit-log.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      props.setError(e instanceof Error ? e.message : String(e));
    } finally {
      props.setCsvBusy(false);
    }
  };

  const mrrPaisa = props.kpis?.mrr_paisa ?? null;

  return (
    <>
    {workspace && (
    <>
    <div className="notice info" style={{ marginBottom: 14, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
      <span className="small">
        <b>Support session</b> for <Bdi>{workspace.shop.name}</Bdi> — reason: “<Bdi>{workspace.reason}</Bdi>” · read-only support access · every dashboard tab is a new audited session · each link's one-time code expires in{' '}
        {Math.max(1, Math.round(workspace.session.expires_in / 60))} minute(s); dashboard access lasts 15 minutes
      </span>
      <button className="btn small" onClick={() => void props.openDashboardTab(workspace.shop, 'today')}>
        Open Shop Dashboard (Read-only)
      </button>
    </div>
    {props.detailLoading && <p className="muted" role="status">Loading…</p>}
    {!props.detailLoading && props.shopDetail && (
    <>
    <div className="kpis">
      <div className="kpi-card"><span className="label">Products</span><span className="num">{props.shopDetail.counts.products}</span></div>
      <div className="kpi-card"><span className="label">Orders</span><span className="num">{props.shopDetail.counts.orders}</span></div>
      <div className="kpi-card"><span className="label">Invoices</span><span className="num">{props.shopDetail.counts.invoices}</span></div>
      <div className="kpi-card"><span className="label">Customers</span><span className="num">{props.shopDetail.counts.customers}</span></div>
    </div>
    <div className="card" style={{ marginBottom: 16 }}>
      <div className="row2" style={{ marginBottom: 12 }}>
        <button className="btn small ghost" onClick={props.closeWorkspace}>← Back to shops</button>
        <span className={'badge ' + ((props.shopDetail?.status ?? workspace.shop.status) === 'approved' ? 'ok' : (props.shopDetail?.status ?? workspace.shop.status) === 'suspended' ? 'warn' : 'info')}>{shopStatusLabel(props.shopDetail?.status ?? workspace.shop.status)}</span>
        <span className="small muted">/<Bdi>{props.shopDetail.slug}</Bdi> · created {formatPktDateTime(props.shopDetail.createdAt)}</span>
      </div>
      <h3>Owner</h3>
      {props.shopDetail.owner ? (
        <p className="small"><Bdi>{props.shopDetail.owner.name}</Bdi> · <Bdi>{props.shopDetail.owner.phone}</Bdi>{props.shopDetail.owner.email ? ' · ' + props.shopDetail.owner.email : ''}</p>
      ) : (
        <p className="small muted">No active owner role assignment for this shop.</p>
      )}
      <h3>Settings</h3>
      <p className="small">
        City: <Bdi>{props.shopDetail.settings.city || '—'}</Bdi> · Phone: <Bdi>{props.shopDetail.settings.phone || '—'}</Bdi> · Address: <Bdi>{props.shopDetail.settings.address || '—'}</Bdi> · Invoice prefix: <Bdi>{props.shopDetail.settings.invoice_prefix}</Bdi>
      </p>
      <h3>Subscription</h3>
      <p className="small">{props.shopDetail.planName}{props.shopDetail.subscriptionCycle ? ' · ' + props.shopDetail.subscriptionCycle : ''}{props.shopDetail.subscriptionStatus ? ' · ' + subscriptionStatusLabel(props.shopDetail.subscriptionStatus) : ''}</p>
      {/* SYS2-ADM-002: a pending payment must show WHAT is being verified so
          "Verify payment" is not a blind activation. */}
      {props.shopDetail.subscriptionStatus === 'pending_payment' && (
        <p className="small">
          Payment ref: <b><Bdi>{props.shopDetail.subscriptionPaymentRef ?? '—'}</Bdi></b> · Requested:{' '}
          {props.shopDetail.subscriptionRequestedAt ? formatPktDateTime(props.shopDetail.subscriptionRequestedAt) : '—'}
        </p>
      )}
      <div className="search-row" style={{ marginTop: 8 }}>
        <button className="btn small" disabled={props.shopBusy !== null || (props.shopDetail?.status ?? workspace.shop.status) !== 'pending'} onClick={() => void props.act(workspace.shop.id, 'approve', workspace.shop.name)}>{props.shopBusy === workspace.shop.id ? 'Working…' : 'Approve'}</button>{' '}
        {(props.shopDetail?.status ?? workspace.shop.status) === 'pending' && <button className="btn small warn" disabled={props.shopBusy !== null} onClick={() => void props.act(workspace.shop.id, 'reject', workspace.shop.name)}>{props.shopBusy === workspace.shop.id ? 'Working…' : 'Reject'}</button>}{' '}
        <button className="btn small warn" disabled={props.shopBusy !== null || (props.shopDetail?.status ?? workspace.shop.status) !== 'approved'} onClick={() => void props.act(workspace.shop.id, 'suspend', workspace.shop.name)}>{props.shopBusy === workspace.shop.id ? 'Working…' : 'Suspend'}</button>{' '}
        <button className="btn small" disabled={props.shopBusy !== null || (props.shopDetail?.status ?? workspace.shop.status) !== 'suspended'} onClick={() => void props.act(workspace.shop.id, 'reactivate', workspace.shop.name)}>{props.shopBusy === workspace.shop.id ? 'Working…' : 'Reactivate'}</button>{' '}
        {(props.shopDetail?.status ?? workspace.shop.status) === 'deleted' && <button className="btn small" disabled={props.shopBusy !== null} onClick={() => void props.act(workspace.shop.id, 'restore', workspace.shop.name)}>{props.shopBusy === workspace.shop.id ? 'Working…' : 'Restore'}</button>}{' '}
        <button className="btn small" disabled={props.shopBusy !== null} onClick={() => setSubscribeModal({ shop: workspace.shop })}>Subscribe / change plan</button>
      </div>
    </div>
    <h2>Open in shop dashboard (read-only)</h2>
    <div className="row2" style={{ flexWrap: 'wrap', gap: 8, marginBottom: 28 }}>
      {(([
        ['Products', 'catalog'],
        ['Orders & invoices', 'orders'],
        ['Customers', 'customers'],
        ['Today / KPIs', 'today'],
        // SYS5-ADM-003: label the actual destination — ?tab=security opens the
        // dashboard security tab, so the label says so instead of 'Settings'.
        ['Security & shop settings', 'security']
      ]) as const).map(([label, dashTab]) => (
        <button
          key={label}
          className="btn small"
          onClick={() => void props.openDashboardTab(workspace.shop, dashTab)}
        >
          {label} →
        </button>
      ))}
    </div>
    {props.supportLink && props.supportLink.shopId === workspace.shop.id && (
      <SupportLinkNotice link={props.supportLink} onDismiss={props.clearSupportLink} />
    )}
    </>
    )}
    {!props.detailLoading && !props.shopDetail && (
      <p className="error" role="alert">
        Could not load shop details.{' '}
        <button
          className="btn small ghost"
          onClick={() => void props.loadShopDetail(workspace.shop.id)}
        >
          Retry
        </button>
      </p>
    )}
    </>
    )}
    {!workspace && (
    <>
    <div className="kpis">
      <div className="kpi-card"><span className="label">Total shops</span><span className="num">{props.kpis ? props.kpis.total_shops : '—'}</span></div>
      <div className="kpi-card"><span className="label">Pending approval</span><span className={'num' + (props.kpis && props.kpis.pending_shops > 0 ? ' warn' : '')}>{props.kpis ? props.kpis.pending_shops : '—'}{props.kpis && props.kpis.pending_shops > 0 && <span className="sr-only"> (warning)</span>}</span></div>
      <div className="kpi-card"><span className="label">Suspended</span><span className="num">{props.kpis ? props.kpis.suspended_shops : '—'}</span></div>
      <div className="kpi-card"><span className="label">Subscription MRR</span><span className="num">{mrrPaisa !== null ? formatPaisa(mrrPaisa) : '—'}</span></div>
    </div>
    {/* adm-09: server-side search + status tabs + plan filter (newest first). */}
    <div className="search-row" style={{ marginBottom: 10, flexWrap: 'wrap' }}>
      <input
        aria-label="Search shops"
        placeholder="Search name, slug or city"
        value={props.shopSearch}
        onChange={(e) => props.setShopSearch(e.target.value)}
      />
      <select aria-label="Filter by plan" value={props.shopPlan} onChange={(e) => props.setShopPlan(e.target.value)}>
        <option value="">All plans</option>
        {props.plans.map((p) => (
          <option key={p.id} value={p.name}>{p.name}</option>
        ))}
      </select>
    </div>
    <div className="search-row" style={{ marginBottom: 10, flexWrap: 'wrap' }}>
      {([['', 'All'], ['pending', 'Pending'], ['approved', 'Approved'], ['suspended', 'Suspended'], ['deleted', 'Deleted']] as const).map(([value, label]) => (
        <button
          key={label}
          className={'btn small' + (props.shopStatus === value ? '' : ' ghost')}
          aria-pressed={props.shopStatus === value}
          onClick={() => props.setShopStatus(value)}
        >
          {label}
          {value === 'pending' && props.kpis ? ' (' + props.kpis.pending_shops + ')' : ''}
          {value === 'suspended' && props.kpis ? ' (' + props.kpis.suspended_shops + ')' : ''}
        </button>
      ))}
    </div>
    {props.listLoading && <p className="muted" role="status">Loading shops…</p>}
    {!props.listLoading && props.shops.length === 0 && <p className="muted">No shops yet.</p>}
    {!props.listLoading && props.shops.length > 0 && (
    <div className="tablewrap">
    <table>
      <thead>
        <tr>
          <th>Shop</th>
          <th>Slug</th>
          <th>City</th>
          <th>Plan</th>
          <th>Status</th>
          <th>Actions</th>
        </tr>
      </thead>
      <tbody>
        {props.shops.map((s) => (
          <tr key={s.id}>
            <td><Bdi>{s.name}</Bdi></td>
            <td><Bdi>/{s.slug}</Bdi></td>
            <td><Bdi>{s.city}</Bdi></td>
            <td><Bdi>{s.planName}</Bdi></td>
            <td>
              <span className={'badge ' + (s.status === 'approved' ? 'ok' : s.status === 'suspended' ? 'warn' : 'info')}>
                {shopStatusLabel(s.status)}
              </span>
              {s.status === 'suspended' && s.suspendedReason && (
                <div className="small" style={{ color: 'var(--muted)', marginTop: 4 }}>
                  “<Bdi>{s.suspendedReason}</Bdi>”
                </div>
              )}
            </td>
            <td>
              <ShopRowActions s={s} shopBusy={props.shopBusy} act={props.act} />
              <button className="btn small" disabled={props.shopBusy !== null} onClick={() => void props.openWorkspace(s)}>Open workspace</button>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
    </div>
    )}
    {props.shopMeta.has_more && (
      <p className="small muted" style={{ marginTop: 8 }}>
        Showing first {props.shops.length} of {props.shopMeta.total} — narrow the filters or load more.
      </p>
    )}
    {props.shopMeta.has_more && props.shopMeta.next_cursor && (
      <button className="btn small" disabled={props.shopsLoadingMore} onClick={() => void props.loadMoreShops()}>
        {props.shopsLoadingMore ? 'Loading…' : 'Load more'}
      </button>
    )}
    </>
    )}
    <h2>Audit log (newest first)</h2>
    {/* adm-15: server-side filters, applied explicitly so typing does not
        fire a request per keystroke. */}
    <div className="search-row" style={{ marginBottom: 8, flexWrap: 'wrap' }}>
      <input
        aria-label="Audit action filter"
        placeholder="Action (e.g. shop.approve)"
        value={props.auditActionInput}
        onChange={(e) => props.setAuditActionInput(e.target.value)}
      />
      <input
        aria-label="Audit actor filter"
        placeholder="Actor UUID"
        value={props.auditActorInput}
        onChange={(e) => props.setAuditActorInput(e.target.value)}
      />
      <input
        aria-label="Audit tenant filter"
        placeholder="Tenant UUID"
        value={props.auditTenantInput}
        onChange={(e) => props.setAuditTenantInput(e.target.value)}
      />
      <input
        aria-label="Audit from date"
        type="date"
        value={props.auditFromInput}
        onChange={(e) => props.setAuditFromInput(e.target.value)}
      />
      <input
        aria-label="Audit to date"
        type="date"
        value={props.auditToInput}
        onChange={(e) => props.setAuditToInput(e.target.value)}
      />
      <button className="btn small" onClick={props.applyAuditFilters}>Apply filters</button>
      <button className="btn small ghost" onClick={props.clearAuditFilters}>Clear filters</button>
    </div>
    <div className="row2" style={{ marginBottom: 10 }}>
      <button className="btn small ghost" disabled={props.csvBusy} onClick={() => void exportAuditCsv()}>
        {props.csvBusy ? 'Exporting…' : 'Export CSV'}
      </button>
    </div>
    {!props.listLoading && props.audit.length === 0 && <p className="muted">No audit entries.</p>}
    {props.audit.length > 0 && (
    <div className="tablewrap">
    <table>
      <thead>
        <tr>
          <th>At</th>
          <th>Actor</th>
          <th>Action</th>
          <th>Resource</th>
          <th>Reason</th>
          <th>Details</th>
        </tr>
      </thead>
      <tbody>
        {props.audit.map((a, i) => (
          <tr key={a.at + '|' + a.action + '|' + i}>
            <td>{formatPktDateTime(a.at)}</td>
            <td>
              {a.actorLabel ?? a.actor}
              {a.tenantName && <div className="small muted"><Bdi>{a.tenantName}</Bdi></div>}
            </td>
            <td>{a.action}</td>
            <td>{a.resource}</td>
            <td>{a.reason ?? ''}</td>
            <td>
              <details>
                <summary className="small">Diff</summary>
                <pre className="small" style={{ whiteSpace: 'pre-wrap', maxWidth: 360 }}>
                  {JSON.stringify({ before: a.before ?? null, after: a.after ?? null }, null, 2)}
                </pre>
              </details>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
    </div>
    )}
    {props.auditMeta.has_more && (
      <p className="small muted" style={{ marginTop: 8 }}>
        Showing first {props.audit.length} of {props.auditMeta.total} — narrow the filters or export CSV for the full range.
      </p>
    )}
    {props.auditMeta.has_more && props.auditMeta.next_cursor && (
      <button className="btn small" disabled={props.auditLoadingMore} onClick={() => void props.loadMoreAudit()}>
        {props.auditLoadingMore ? 'Loading…' : 'Load more'}
      </button>
    )}
    {subscribeModal && (
      <SubscribeFormModal
        shop={subscribeModal.shop}
        plans={props.plans}
        onSave={async (body) => {
          const err = await props.saveSubscribe(subscribeModal.shop, body);
          if (!err) setSubscribeModal(null);
          return err;
        }}
        onCancel={() => setSubscribeModal(null)}
      />
    )}
    </>
  );
}
