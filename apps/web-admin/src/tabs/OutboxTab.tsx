import { formatPktDateTime } from '@clothmarket/shared';
import { api } from '../lib/api';
import type { OutboxData } from '../types';

// Outbox tab (ARCH-008): delivery-queue stats + recent events with retry.
// Outbox state stays in the shell (shared with the Ops tab + refresh()).
export default function OutboxTab(props: {
  outbox: OutboxData | null;
  outboxError: string;
  setOutboxError: (value: string) => void;
  refresh: () => Promise<void>;
  setError: (message: string) => void;
}) {
  const retryOutbox = async (id: string) => {
    try {
      await api('/admin/outbox/' + id + '/retry', 'POST');
      await props.refresh();
    } catch (e) {
      props.setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <>
    {props.outbox && props.outbox.stuck > 0 && (
      <div className="notice warn" style={{ marginBottom: 14 }}>
        <span>⚠</span>
        <span className="small">
          {props.outbox.stuck} event(s) stuck in <b>processing</b> for over 5 minutes — the worker may be down.
        </span>
      </div>
    )}
    <div className="kpis">
      {['pending', 'processing', 'done', 'failed'].map((st) => (
        <div className="kpi-card" key={st}>
          <span className="label">{st}</span>
          <span className={'num' + (st === 'failed' ? ' warn' : '')}>
            {props.outbox?.stats.find((s) => s.status === st)?.n ?? 0}
            {st === 'failed' && <span className="sr-only"> (warning)</span>}
          </span>
        </div>
      ))}
    </div>
    <h2>Recent events</h2>
    {!props.outbox && !props.outboxError && <p className="muted" role="status">Loading…</p>}
    {!props.outbox && props.outboxError && (
      <p className="error" role="alert">
        {props.outboxError}{' '}
        <button className="btn small ghost" onClick={() => { props.setOutboxError(''); void props.refresh(); }}>Retry</button>
      </p>
    )}
    {props.outbox && (
    <div className="tablewrap">
    <table>
      <thead>
        <tr><th>Kind</th><th>Tenant</th><th>Status</th><th>Attempts</th><th>Last error</th><th>Created</th><th>Action</th></tr>
      </thead>
      <tbody>
        {props.outbox.recent.map((e) => (
          <tr key={e.id}>
            <td>{e.kind}</td>
            <td className="small">{e.tenantId ? e.tenantId.slice(0, 8) + '…' : '—'}</td>
            <td>
              <span className={'badge ' + (e.status === 'done' ? 'ok' : e.status === 'failed' ? 'warn' : e.status === 'processing' ? 'info' : '')}>
                {e.status}
              </span>
            </td>
            <td>{e.attempts}</td>
            <td className="small">{e.lastError ?? '—'}</td>
            <td className="small">{formatPktDateTime(e.createdAt)}</td>
            <td>
              {(e.status === 'failed' || e.status === 'dead' || e.status === 'processing') && (
                <button className="btn small" onClick={() => void retryOutbox(e.id)}>Retry</button>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
    </div>
    )}
    </>
  );
}
