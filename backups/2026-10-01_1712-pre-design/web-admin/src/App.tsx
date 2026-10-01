import { useCallback, useEffect, useState } from 'react';

const API = 'http://localhost:3000/api/v1';
// Dev admin identity (see tenant.middleware.ts). Production uses JWT + 2FA.
const HEADERS = { 'Content-Type': 'application/json', 'X-Dev-User-Id': 'admin-1' };

interface Shop {
  id: string;
  slug: string;
  name: string;
  city: string;
  status: 'pending' | 'approved' | 'suspended' | 'deleted';
  planName: string;
  createdAt: string;
}

interface AuditEntry {
  actor: string;
  tenantId: string | null;
  action: string;
  resource: string;
  reason?: string;
  at: string;
}

interface Plan {
  id: string;
  name: string;
  monthly_price_paisa: number;
  yearly_price_paisa: number;
  commission_bps: number;
  active: boolean;
}

async function api(path: string, method = 'GET', body?: unknown): Promise<unknown> {
  const res = await fetch(API + path, {
    method,
    headers: HEADERS,
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const json = await res.json();
  if (!res.ok) throw new Error(JSON.stringify(json));
  return json;
}

export default function App() {
  const [tab, setTab] = useState<'shops' | 'billing'>('shops');
  const [shops, setShops] = useState<Shop[]>([]);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [session, setSession] = useState<{ scoped_token: string; expires_in: number } | null>(null);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    try {
      setShops((await api('/admin/shops')) as Shop[]);
      setPlans((await api('/plans')) as Plan[]);
      setAudit((await api('/admin/audit-log')) as AuditEntry[]);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const act = async (id: string, action: 'approve' | 'suspend' | 'reactivate') => {
    try {
      await api('/admin/shops/' + id + '/' + action, 'POST');
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const support = async (id: string) => {
    const reason = window.prompt('Reason for support access (recorded in the audit log):');
    if (!reason) return;
    try {
      const res = (await api('/admin/shops/' + id + '/support-session', 'POST', { reason })) as {
        scoped_token: string;
        expires_in: number;
      };
      setSession(res);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const subscribe = async (id: string) => {
    const name = window.prompt('Plan name:', plans[0]?.name ?? '');
    if (!name) return;
    const plan = plans.find((p) => p.name === name);
    if (!plan) {
      setError('Unknown plan: ' + name);
      return;
    }
    const cycle = window.prompt('Cycle (monthly / yearly):', 'monthly');
    if (cycle !== 'monthly' && cycle !== 'yearly') return;
    try {
      await api('/admin/shops/' + id + '/subscribe', 'POST', { plan_id: plan.id, cycle });
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="page">
      <header className="top">
        <span className="brand">ClothMarket · Admin</span>
        <nav className="tabs">
          <button className={'tab' + (tab === 'shops' ? ' active' : '')} onClick={() => setTab('shops')}>Shops</button>
          <button className={'tab' + (tab === 'billing' ? ' active' : '')} onClick={() => setTab('billing')}>Billing</button>
        </nav>
        <button className="btn" onClick={() => void refresh()}>Refresh</button>
      </header>
      {error && <p className="error">API error: {error} — is the API running on port 3000?</p>}
      {session && (
        <p className="session">
          Support session issued (15 min): <code>{session.scoped_token}</code>
        </p>
      )}
      {tab === 'billing' && (
        <>
          <h2>Plans</h2>
          <table>
            <thead>
              <tr><th>Plan</th><th>Monthly</th><th>Yearly</th><th>Commission</th><th>Status</th></tr>
            </thead>
            <tbody>
              {plans.map((p) => (
                <tr key={p.id}>
                  <td>{p.name}</td>
                  <td>Rs {p.monthly_price_paisa / 100}</td>
                  <td>Rs {p.yearly_price_paisa / 100}</td>
                  <td>{(p.commission_bps / 100).toFixed(2)}%</td>
                  <td><span className={'badge ' + (p.active ? 'ok' : 'warn')}>{p.active ? 'active' : 'inactive'}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
          <h2>Shop subscriptions</h2>
          <table>
            <thead>
              <tr><th>Shop</th><th>Current plan</th><th>Action</th></tr>
            </thead>
            <tbody>
              {shops.map((s) => (
                <tr key={s.id}>
                  <td>{s.name}</td>
                  <td>{s.planName}</td>
                  <td><button className="btn small" onClick={() => void subscribe(s.id)}>Subscribe / change plan</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {tab === 'shops' && (
      <>
      <h2>Shops</h2>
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
          {shops.map((s) => (
            <tr key={s.id}>
              <td>{s.name}</td>
              <td>/{s.slug}</td>
              <td>{s.city}</td>
              <td>{s.planName}</td>
              <td>
                <span className={'badge ' + (s.status === 'approved' ? 'ok' : s.status === 'suspended' ? 'warn' : 'info')}>
                  {s.status}
                </span>
              </td>
              <td>
                <button className="btn small" disabled={s.status === 'approved'} onClick={() => void act(s.id, 'approve')}>
                  Approve
                </button>{' '}
                <button className="btn small warn" disabled={s.status === 'suspended'} onClick={() => void act(s.id, 'suspend')}>
                  Suspend
                </button>{' '}
                <button className="btn small" disabled={s.status !== 'suspended'} onClick={() => void act(s.id, 'reactivate')}>
                  Reactivate
                </button>{' '}
                <button className="btn small" onClick={() => void support(s.id)}>
                  Support session
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <h2>Audit log (newest first)</h2>
      <table>
        <thead>
          <tr>
            <th>At</th>
            <th>Actor</th>
            <th>Action</th>
            <th>Resource</th>
            <th>Reason</th>
          </tr>
        </thead>
        <tbody>
          {audit.slice(0, 25).map((a, i) => (
            <tr key={i}>
              <td>{new Date(a.at).toLocaleString()}</td>
              <td>{a.actor}</td>
              <td>{a.action}</td>
              <td>{a.resource}</td>
              <td>{a.reason ?? ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
      </>
      )}
    </div>
  );
}
