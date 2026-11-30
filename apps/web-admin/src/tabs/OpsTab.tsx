import { useCallback, useEffect, useState } from 'react';
import { formatPaisa, formatPktDateTime } from '@clothmarket/shared';
import { API, boundedFetch } from '../lib/session';
import { api } from '../lib/api';
import { findShopByTenant } from '../lib/shopLabel';
import type { ApiHealth, OutboxData, PlatformKpis, Shop } from '../types';

// Compact number formatting for KPI cards: 999 → "999", 1200 → "1.2k", 3.4 L, 5.6 Cr.
function compact(n: number): string {
  if (!Number.isFinite(n)) return '—';
  const abs = Math.abs(n);
  if (abs >= 10000000) return (n / 10000000).toFixed(1) + ' Cr';
  if (abs >= 100000) return (n / 100000).toFixed(1) + ' L';
  if (abs >= 1000) return (n / 1000).toFixed(1) + 'k';
  return String(n);
}

// Ops tab (ARCH-008): platform KPIs, outbox health, API health. Owns the
// ops loader; kpis/outbox stay in the shell because billing/shops share them.
export default function OpsTab(props: {
  kpis: PlatformKpis | null;
  setKpis: (value: PlatformKpis | null) => void;
  shops: Shop[];
  outbox: OutboxData | null;
  setOutbox: (value: OutboxData | null) => void;
  outboxError: string;
  setOutboxError: (value: string) => void;
  loadOutbox: () => Promise<OutboxData | null>;
  setError: (message: string) => void;
  refresh: () => Promise<void>;
  registerReload: (fn: () => void | Promise<void>) => () => void;
}) {
  const { setError, setKpis, setOutbox, setOutboxError, loadOutbox, registerReload } = props;
  const [opsLoading, setOpsLoading] = useState(false);
  const [health, setHealth] = useState<{ data: ApiHealth | null; ok: boolean } | null>(null);

  // Ops tab — loads KPIs, outbox and health on mount and on Refresh. The
  // outbox read goes through the shared loader (PERF-023): Refresh while on
  // this tab joins refresh()'s in-flight request instead of doubling it.
  const loadOps = useCallback(async () => {
    setOpsLoading(true);
    try {
      setKpis((await api('/admin/kpis')) as PlatformKpis);
      setError('');
    } catch (e) {
      setKpis(null);
      setError(e instanceof Error ? e.message : String(e));
    }
    const nextOutbox = await loadOutbox();
    if (nextOutbox) setOutbox(nextOutbox);
    // API health is best-effort: a degraded DB should render as a badge, not a hard error.
    try {
      const res = await boundedFetch(API + '/health');
      const h = (await res.json()) as ApiHealth;
      setHealth({ data: h, ok: res.ok });
    } catch {
      setHealth({ data: null, ok: false });
    }
    setOpsLoading(false);
  }, [loadOutbox, setError, setKpis, setOutbox]);

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- async fetch kicked off on tab mount
    void loadOps();
  }, [loadOps]);

  useEffect(() => registerReload(loadOps), [registerReload, loadOps]);

  return (
    <>
    {opsLoading && <p className="muted" role="status">Loading…</p>}
    <div className="kpis">
      <div className="kpi-card"><span className="label">Total shops</span><span className="num">{props.kpis ? compact(props.kpis.total_shops) : '—'}</span></div>
      <div className="kpi-card"><span className="label">Approved</span><span className="num">{props.kpis ? compact(props.kpis.approved_shops) : '—'}</span></div>
      <div className="kpi-card"><span className="label">Pending approval</span><span className={'num' + (props.kpis && props.kpis.pending_shops > 0 ? ' warn' : '')}>{props.kpis ? compact(props.kpis.pending_shops) : '—'}{props.kpis && props.kpis.pending_shops > 0 && <span className="sr-only"> (warning)</span>}</span></div>
      <div className="kpi-card"><span className="label">Suspended</span><span className="num">{props.kpis ? compact(props.kpis.suspended_shops) : '—'}</span></div>
      <div className="kpi-card"><span className="label">Deleted</span><span className="num">{props.kpis ? compact(props.kpis.deleted_shops) : '—'}</span></div>
      <div className="kpi-card"><span className="label">Active subscriptions</span><span className="num">{props.kpis ? compact(props.kpis.active_subscriptions) : '—'}</span></div>
      <div className="kpi-card"><span className="label">Platform MRR</span><span className="num">{props.kpis ? formatPaisa(props.kpis.mrr_paisa) : '—'}</span></div>
    </div>
    <h2>Outbox health</h2>
    {props.outbox && props.outbox.stuck > 0 && (
      <div className="notice warn" style={{ marginBottom: 14 }}>
        <span>⚠</span>
        <span className="small">
          {props.outbox.stuck} event(s) stuck in <b>processing</b> for over 5 minutes — the worker may be down.
        </span>
      </div>
    )}
    <div className="kpis">
      <div className="kpi-card"><span className="label">Pending</span><span className="num">{props.outbox?.stats.find((s) => s.status === 'pending')?.n ?? 0}</span></div>
      <div className="kpi-card"><span className="label">Failed</span><span className={'num' + ((props.outbox?.stats.find((s) => s.status === 'failed')?.n ?? 0) > 0 ? ' warn' : '')}>{props.outbox?.stats.find((s) => s.status === 'failed')?.n ?? 0}{(props.outbox?.stats.find((s) => s.status === 'failed')?.n ?? 0) > 0 && <span className="sr-only"> (warning)</span>}</span></div>
      <div className="kpi-card"><span className="label">Stuck in processing</span><span className={'num' + ((props.outbox?.stuck ?? 0) > 0 ? ' warn' : '')}>{props.outbox?.stuck ?? 0}{(props.outbox?.stuck ?? 0) > 0 && <span className="sr-only"> (warning)</span>}</span></div>
    </div>
    {!props.outbox && !props.outboxError && <p className="muted" role="status">Loading…</p>}
    {!props.outbox && props.outboxError && (
      <p className="error" role="alert">
        {props.outboxError}{' '}
        <button className="btn small ghost" onClick={() => { setOutboxError(''); void props.refresh(); }}>Retry</button>
      </p>
    )}
    {props.outbox && (
    <div className="tablewrap">
    <table>
      <thead>
        <tr><th>Kind</th><th>Tenant</th><th>Status</th><th>Attempts</th><th>Last error</th><th>Next attempt</th></tr>
      </thead>
      <tbody>
        {props.outbox.recent.slice(0, 8).map((e) => {
          // UX-019: identify the shop by name/slug, not a truncated UUID.
          const shop = findShopByTenant(props.shops, e.tenantId);
          const shopName = e.tenantName ?? shop?.name ?? e.tenantSlug ?? shop?.slug;
          return (
          <tr key={e.id}>
            <td>{e.kind}</td>
            <td className="small">
              {shopName ? (
                <>
                  {shopName}
                  {shop && <div className="muted">/{shop.slug}</div>}
                </>
              ) : e.tenantId ? e.tenantId.slice(0, 8) + '…' : '—'}
            </td>
            <td>
              <span className={'badge ' + (e.status === 'done' ? 'ok' : e.status === 'failed' ? 'warn' : e.status === 'processing' ? 'info' : '')}>
                {e.status}
              </span>
            </td>
            <td>{e.attempts}</td>
            <td className="small">{e.lastError ?? '—'}</td>
            <td className="small">{formatPktDateTime(e.nextAttemptAt)}</td>
          </tr>
          );
        })}
      </tbody>
    </table>
    </div>
    )}
    <h2>API health</h2>
    {health ? (
      health.ok ? (
        <div className="row2" style={{ flexWrap: 'wrap', gap: 12, marginBottom: 28 }}>
          <span className={'badge ' + (health.data?.status === 'ok' ? 'ok' : 'warn')}>
            status: {health.data?.status ?? 'ok'}
          </span>
          <span className={'badge ' + (health.data?.db === 'ok' ? 'ok' : 'warn')}>
            db: {health.data?.db ?? 'unknown'}
          </span>
          {health.data?.uptime !== undefined && (
            <span className="small" style={{ color: 'var(--muted)' }}>
              uptime {Math.floor(health.data.uptime)}s · env {health.data.env ?? '—'}
            </span>
          )}
        </div>
      ) : (
        <p className="error" role="alert">
          API health is unreachable.{' '}
          <button className="btn small ghost" onClick={() => void loadOps()}>Retry</button>
        </p>
      )
    ) : (
      <p className="muted" role="status">Loading…</p>
    )}
    </>
  );
}
