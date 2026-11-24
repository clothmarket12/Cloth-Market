import { useCallback, useEffect, useState } from 'react';

const metaEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};
const API = metaEnv.VITE_API_URL ?? 'http://localhost:3000/api/v1';
const DASHBOARD_URL = (metaEnv.VITE_DASHBOARD_URL ?? 'http://localhost:3003').replace(/\/$/, '');

function buildAdminHeaders(): Record<string, string> {
  const token = typeof window !== 'undefined' ? localStorage.getItem('cm-admin-token') : null;
  if (token) {
    return { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token };
  }
  return { 'Content-Type': 'application/json', 'X-Dev-User-Id': 'admin-1' };
}

interface Shop {
  id: string;
  slug: string;
  name: string;
  city: string;
  status: 'pending' | 'approved' | 'suspended' | 'deleted';
  planName: string;
  subscriptionCycle?: string;
  subscriptionStatus?: string;
  suspendedReason: string | null;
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
  monthlyPricePaisa: number;
  yearlyPricePaisa: number;
  commissionBps: number;
  active: boolean;
}

interface OutboxEventRow {
  id: string;
  tenantId: string;
  kind: string;
  status: string;
  attempts: number;
  lastError: string | null;
  nextAttemptAt: string;
  createdAt: string;
}

interface OutboxData {
  stats: { status: string; n: number }[];
  stuck: number;
  recent: OutboxEventRow[];
}

interface UserTenant {
  tenantId: string;
  tenantName: string;
  role: string;
}

interface AdminUser {
  id: string;
  phone: string;
  email: string;
  name: string;
  status: 'active' | 'blocked';
  locale: string;
  createdAt: string;
  tenants: UserTenant[];
}

interface AdminUsersMeta {
  page: number;
  page_size: number;
  total: number;
}

interface AdminUsersResponse {
  data: AdminUser[];
  meta: AdminUsersMeta;
}

interface PlatformSetting {
  key: string;
  set: boolean;
  preview: string;
}

async function api(path: string, method = 'GET', body?: unknown): Promise<unknown> {
  const res = await fetch(API + path, {
    method,
    headers: buildAdminHeaders(),
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const json = await res.json();
  if (!res.ok) throw new Error(JSON.stringify(json));
  return json;
}

export default function App() {
  const [tab, setTab] = useState<'shops' | 'billing' | 'outbox' | 'users' | 'settings'>('shops');
  const [shops, setShops] = useState<Shop[]>([]);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [outbox, setOutbox] = useState<OutboxData | null>(null);
  const [session, setSession] = useState<{ scoped_token: string; expires_in: number } | null>(null);
  const [error, setError] = useState('');
  const [dark, setDark] = useState(() => localStorage.getItem('cm-theme') === 'dark');
  const [hasToken, setHasToken] = useState(() => Boolean(localStorage.getItem('cm-admin-token')));
  const [showLogin, setShowLogin] = useState(false);
  const [loginPhone, setLoginPhone] = useState('03009999999');
  const [loginOtp, setLoginOtp] = useState('');
  const [loginTotp, setLoginTotp] = useState('');
  const [devOtpHint, setDevOtpHint] = useState('');
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [usersMeta, setUsersMeta] = useState<AdminUsersMeta>({ page: 1, page_size: 20, total: 0 });
  const [usersLoading, setUsersLoading] = useState(false);
  const [userInput, setUserInput] = useState('');
  const [userQuery, setUserQuery] = useState('');
  const [userPage, setUserPage] = useState(1);
  const [settings, setSettings] = useState<PlatformSetting[] | null>(null);
  const [settingsLoading, setSettingsLoading] = useState(false);
  const [settingKey, setSettingKey] = useState('');
  const [settingValue, setSettingValue] = useState('');
  const [settingSaving, setSettingSaving] = useState(false);

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    localStorage.setItem('cm-theme', dark ? 'dark' : 'light');
  }, [dark]);

  const refresh = useCallback(async () => {
    try {
      setShops((await api('/admin/shops')) as Shop[]);
      setPlans((await api('/plans')) as Plan[]);
      setAudit((await api('/admin/audit-log')) as AuditEntry[]);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    // Outbox metrics are best-effort (endpoint ships with migration 021).
    try {
      setOutbox((await api('/admin/outbox')) as OutboxData);
    } catch {
      /* ignore */
    }
  }, []);

  // Initial data load — fetch-on-mount pattern.
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- async fetch kicked off on mount
    void refresh();
  }, [refresh]);

  // Users tab — debounced search (~300ms) or Enter applies immediately; both reset to page 1.
  useEffect(() => {
    const t = window.setTimeout(() => {
      setUserQuery(userInput);
      setUserPage(1);
    }, 300);
    return () => window.clearTimeout(t);
  }, [userInput]);

  const applyUserSearch = () => {
    setUserQuery(userInput);
    setUserPage(1);
  };

  const loadUsers = useCallback(async () => {
    setUsersLoading(true);
    try {
      const qs = '?search=' + encodeURIComponent(userQuery) + '&page=' + userPage + '&page_size=20';
      const res = (await api('/admin/users' + qs)) as AdminUsersResponse;
      setUsers(res.data);
      setUsersMeta(res.meta);
      setError('');
    } catch (e) {
      setUsers(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setUsersLoading(false);
    }
  }, [userQuery, userPage]);

  useEffect(() => {
    if (tab === 'users') {
      // oxlint-disable-next-line react/set-state-in-effect -- async fetch kicked off on tab switch
      void loadUsers();
    }
  }, [tab, loadUsers]);

  const loadSettings = useCallback(async () => {
    setSettingsLoading(true);
    try {
      setSettings((await api('/admin/platform/settings')) as PlatformSetting[]);
      setError('');
    } catch (e) {
      setSettings(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSettingsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (tab === 'settings') {
      // oxlint-disable-next-line react/set-state-in-effect -- async fetch kicked off on tab switch
      void loadSettings();
    }
  }, [tab, loadSettings]);

  const setUserStatus = async (user: AdminUser, status: 'active' | 'blocked') => {
    const verb = status === 'blocked' ? 'Block' : 'Unblock';
    if (!window.confirm(verb + ' user ' + (user.name || user.phone) + ' (' + user.phone + ')?')) return;
    try {
      await api('/admin/users/' + user.id + '/status', 'POST', { status });
      setError('');
      await loadUsers();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const saveSetting = async () => {
    const key = settingKey.trim();
    if (!key) {
      setError('Setting key is required.');
      return;
    }
    if (!settingValue) {
      setError('Setting value is required.');
      return;
    }
    setSettingSaving(true);
    try {
      await api('/admin/platform/settings', 'PATCH', { key, value: settingValue });
      setSettingValue('');
      setError('');
      await loadSettings();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSettingSaving(false);
    }
  };

  const act = async (id: string, action: 'approve' | 'suspend' | 'reactivate') => {
    try {
      let body: unknown;
      if (action === 'suspend') {
        const rawReason = window.prompt('Suspension reason (recorded in the audit log):');
        // F-41: cancelling the prompt returns null — abort instead of suspending the shop!
        if (rawReason === null) return;
        body = { reason: rawReason.trim() || undefined };
      }
      await api('/admin/shops/' + id + '/' + action, 'POST', body);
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

  const retryOutbox = async (id: string) => {
    try {
      await api('/admin/outbox/' + id + '/retry', 'POST');
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const requestAdminOtp = async () => {
    setError('');
    try {
      const r = (await api('/auth/otp/request', 'POST', { phone: loginPhone, purpose: 'login' })) as { devCode?: string };
      if (r.devCode) {
        setDevOtpHint(r.devCode);
        setLoginOtp(r.devCode);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const verifyAdminOtp = async () => {
    setError('');
    try {
      const r = (await api('/auth/otp/verify', 'POST', {
        phone: loginPhone,
        purpose: 'login',
        code: loginOtp,
        totp: loginTotp.trim() || undefined
      })) as { accessToken?: string; access_token?: string };
      const tok = r.accessToken ?? r.access_token;
      if (tok) {
        localStorage.setItem('cm-admin-token', tok);
        setHasToken(true);
        setShowLogin(false);
        setDevOtpHint('');
        await refresh();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const logoutAdmin = () => {
    localStorage.removeItem('cm-admin-token');
    setHasToken(false);
    void refresh();
  };

  const pendingCount = shops.filter((s) => s.status === 'pending').length;
  const suspendedCount = shops.filter((s) => s.status === 'suspended').length;
  const totalPages = Math.max(1, Math.ceil(usersMeta.total / usersMeta.page_size));
  const blockedOnPage = users ? users.filter((u) => u.status === 'blocked').length : 0;
  // F-52 / M-12: Only count approved shops with active/trial/dunning subscriptions, amortized by cycle
  const mrr = shops
    .filter((s) => s.status === 'approved' && (!s.subscriptionStatus || ['active', 'trial', 'dunning'].includes(s.subscriptionStatus)))
    .reduce((sum, s) => {
      const plan = plans.find((p) => p.name === s.planName);
      if (!plan) return sum;
      return sum + (s.subscriptionCycle === 'yearly' ? Math.round(plan.yearlyPricePaisa / 12) : plan.monthlyPricePaisa);
    }, 0);

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="sbrand"><span className="mark">C</span> ClothMarket · Admin</div>
        <button className={'side-link' + (tab === 'shops' ? ' active' : '')} onClick={() => setTab('shops')}>⌂ Shops</button>
        <button className={'side-link' + (tab === 'billing' ? ' active' : '')} onClick={() => setTab('billing')}>💳 Billing</button>
        <button className={'side-link' + (tab === 'outbox' ? ' active' : '')} onClick={() => { setTab('outbox'); void refresh(); }}>📤 Outbox</button>
        <button className={'side-link' + (tab === 'users' ? ' active' : '')} onClick={() => setTab('users')}>👥 Users</button>
        <button className={'side-link' + (tab === 'settings' ? ' active' : '')} onClick={() => setTab('settings')}>⚙️ Settings</button>
        <div className="side-foot">
          <button className="side-link" onClick={() => setDark(!dark)}>
            {dark ? '☀️ Light mode' : '🌙 Dark mode'}
          </button>
          <button className="side-link" onClick={() => (hasToken ? logoutAdmin() : setShowLogin(!showLogin))}>
            {hasToken ? '🚪 Sign out (JWT)' : '🔑 Sign in (JWT + 2FA)'}
          </button>
          <div className="notice info">
            <span>🔒</span>
            <span className="small"><b>Platform owner</b><br/>{hasToken ? 'Authenticated via JWT' : 'JWT + 2FA enforced'}</span>
          </div>
          <div className="row2 side-user">
            <span className="avatar">O</span>
            <span><b className="side-name">Osman (owner)</b><span className="small">ClothMarket HQ</span></span>
          </div>
        </div>
      </aside>
      <main className="content">
        <div className="page-head">
          <h2>{tab === 'shops' ? 'Shops' : tab === 'billing' ? 'Billing' : tab === 'outbox' ? 'Outbox' : tab === 'users' ? 'Users' : 'Settings'}</h2>
          <button className="btn ghost" onClick={() => { void refresh(); if (tab === 'users') void loadUsers(); if (tab === 'settings') void loadSettings(); }}>Refresh</button>
        </div>
        {error && <p className="error">API error: {error} — is the API running on port 3000?</p>}
        {showLogin && (
          <div className="card" style={{ marginBottom: 16 }}>
            <h3>Admin OTP + 2FA Sign In</h3>
            <div className="search-row" style={{ marginTop: 8 }}>
              <input placeholder="Admin phone" value={loginPhone} onChange={(e) => setLoginPhone(e.target.value)} />
              <button className="btn small" onClick={() => void requestAdminOtp()}>Request OTP</button>
              <input placeholder="6-digit OTP" value={loginOtp} onChange={(e) => setLoginOtp(e.target.value)} />
              <input placeholder="TOTP 2FA code (if enrolled)" value={loginTotp} onChange={(e) => setLoginTotp(e.target.value)} />
              <button className="btn small" disabled={!loginOtp} onClick={() => void verifyAdminOtp()}>Verify & Sign In</button>
            </div>
            {devOtpHint && <p className="small muted">Dev OTP code: <code>{devOtpHint}</code></p>}
          </div>
        )}
        {session && (
          <p className="session">
            Support session issued (15 min): <code>{session.scoped_token}</code>{' '}
            <a
              className="btn small"
              href={DASHBOARD_URL + '/?support_token=' + encodeURIComponent(session.scoped_token)}
              target="_blank"
              rel="noreferrer"
            >
              Open Shop Dashboard (Read-only)
            </a>
          </p>
        )}
        {tab === 'billing' && (
        <>
          <div className="kpis">
            <div className="kpi-card"><span className="label">Plans active</span><span className="num">{plans.filter((p) => p.active).length}</span></div>
            <div className="kpi-card"><span className="label">Subscribed shops</span><span className="num">{shops.filter((s) => s.planName && s.planName !== 'None').length}</span></div>
            <div className="kpi-card"><span className="label">Subscription MRR</span><span className="num">Rs {Math.round(mrr / 100)}</span></div>
          </div>
          <h2>Plans</h2>
          <table>
            <thead>
              <tr><th>Plan</th><th>Monthly</th><th>Yearly</th><th>Commission</th><th>Status</th></tr>
            </thead>
            <tbody>
              {plans.map((p) => (
                <tr key={p.id}>
                  <td>{p.name}</td>
                  <td>Rs {p.monthlyPricePaisa / 100}</td>
                  <td>Rs {p.yearlyPricePaisa / 100}</td>
                  <td>{(p.commissionBps / 100).toFixed(2)}%</td>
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
        {tab === 'outbox' && (
        <>
          {outbox && outbox.stuck > 0 && (
            <div className="notice warn" style={{ marginBottom: 14 }}>
              <span>⚠</span>
              <span className="small">
                {outbox.stuck} event(s) stuck in <b>processing</b> for over 5 minutes — the worker may be down.
              </span>
            </div>
          )}
          <div className="kpis">
            {['pending', 'processing', 'done', 'failed'].map((st) => (
              <div className="kpi-card" key={st}>
                <span className="label">{st}</span>
                <span className={'num' + (st === 'failed' ? ' warn' : '')}>
                  {outbox?.stats.find((s) => s.status === st)?.n ?? 0}
                </span>
              </div>
            ))}
          </div>
          <h2>Recent events</h2>
          {!outbox && <p className="muted">Loading…</p>}
          {outbox && (
          <table>
            <thead>
              <tr><th>Kind</th><th>Tenant</th><th>Status</th><th>Attempts</th><th>Last error</th><th>Created</th><th>Action</th></tr>
            </thead>
            <tbody>
              {outbox.recent.map((e) => (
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
                  <td className="small">{new Date(e.createdAt).toLocaleString()}</td>
                  <td>
                    {(e.status === 'failed' || e.status === 'dead' || e.status === 'processing') && (
                      <button className="btn small" onClick={() => void retryOutbox(e.id)}>Retry</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          )}
        </>
      )}
      {tab === 'users' && (
      <>
      <div className="kpis">
        <div className="kpi-card"><span className="label">Total users</span><span className="num">{usersMeta.total}</span></div>
        <div className="kpi-card"><span className="label">Page</span><span className="num">{usersMeta.page} / {totalPages}</span></div>
        <div className="kpi-card"><span className="label">Blocked on page</span><span className={'num' + (blockedOnPage > 0 ? ' warn' : '')}>{blockedOnPage}</span></div>
      </div>
      <div className="search-row" style={{ marginBottom: 16 }}>
        <input
          placeholder="Search by name, phone or email"
          value={userInput}
          onChange={(e) => setUserInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') applyUserSearch(); }}
        />
        <button className="btn small" onClick={applyUserSearch}>Search</button>
      </div>
      {usersLoading && <p className="muted">Loading…</p>}
      {!usersLoading && users && users.length === 0 && (
        <p className="muted">No users found{userQuery ? ' matching “' + userQuery + '”' : ''}.</p>
      )}
      {!usersLoading && users && users.length > 0 && (
      <table>
        <thead>
          <tr>
            <th>Name</th>
            <th>Phone</th>
            <th>Email</th>
            <th>Status</th>
            <th>Tenants</th>
            <th>Created</th>
            <th>Action</th>
          </tr>
        </thead>
        <tbody>
          {users.map((u) => (
            <tr key={u.id}>
              <td>{u.name}</td>
              <td>{u.phone}</td>
              <td className="small">{u.email}</td>
              <td>
                <span className={'badge ' + (u.status === 'active' ? 'ok' : 'warn')}>{u.status}</span>
              </td>
              <td>
                {u.tenants.length === 0 && <span className="small">—</span>}
                {u.tenants.map((t) => (
                  <span className="badge info" key={t.tenantId} style={{ marginRight: 4 }}>{t.tenantName} · {t.role}</span>
                ))}
              </td>
              <td className="small">{new Date(u.createdAt).toLocaleDateString()}</td>
              <td>
                <button
                  className={'btn small' + (u.status === 'blocked' ? '' : ' warn')}
                  onClick={() => void setUserStatus(u, u.status === 'blocked' ? 'active' : 'blocked')}
                >
                  {u.status === 'blocked' ? 'Unblock' : 'Block'}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      )}
      <div className="row2" style={{ marginBottom: 28 }}>
        <button className="btn small ghost" disabled={usersMeta.page <= 1} onClick={() => setUserPage(usersMeta.page - 1)}>
          ← Prev
        </button>
        <span className="small">
          Page {usersMeta.page} of {totalPages} · {usersMeta.total} user{usersMeta.total === 1 ? '' : 's'}
        </span>
        <button className="btn small ghost" disabled={usersMeta.page >= totalPages} onClick={() => setUserPage(usersMeta.page + 1)}>
          Next →
        </button>
      </div>
      </>
      )}
      {tab === 'settings' && (
      <>
      <div className="card" style={{ marginBottom: 16 }}>
        <h3>Set platform setting</h3>
        <div className="search-row" style={{ marginTop: 8 }}>
          <input placeholder="Setting key" value={settingKey} onChange={(e) => setSettingKey(e.target.value)} />
          <input placeholder="Value" value={settingValue} onChange={(e) => setSettingValue(e.target.value)} />
          <button
            className="btn small"
            disabled={settingSaving || !settingKey.trim() || !settingValue}
            onClick={() => void saveSetting()}
          >
            {settingSaving ? 'Saving…' : 'Save'}
          </button>
        </div>
        <p className="small" style={{ margin: '10px 0 0' }}>
          Values are stored and shown masked. Never paste production secrets in this demo.
        </p>
      </div>
      {settingsLoading && <p className="muted">Loading…</p>}
      {!settingsLoading && settings && settings.length === 0 && (
        <p className="muted">No platform settings configured yet.</p>
      )}
      {!settingsLoading && settings && settings.length > 0 && (
      <table>
        <thead>
          <tr>
            <th>Key</th>
            <th>Value (masked)</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {settings.map((s) => (
            <tr key={s.key}>
              <td><code>{s.key}</code></td>
              <td className="small">{s.preview}</td>
              <td><span className={'badge ' + (s.set ? 'ok' : 'warn')}>{s.set ? 'set' : 'unset'}</span></td>
            </tr>
          ))}
        </tbody>
      </table>
      )}
      </>
      )}
      {tab === 'shops' && (
      <>
      <div className="kpis">
        <div className="kpi-card"><span className="label">Total shops</span><span className="num">{shops.length}</span></div>
        <div className="kpi-card"><span className="label">Pending approval</span><span className={'num' + (pendingCount > 0 ? ' warn' : '')}>{pendingCount}</span></div>
        <div className="kpi-card"><span className="label">Suspended</span><span className="num">{suspendedCount}</span></div>
        <div className="kpi-card"><span className="label">Subscription MRR</span><span className="num">Rs {Math.round(mrr / 100)}</span></div>
      </div>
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
                {s.status === 'suspended' && s.suspendedReason && (
                  <div className="small" style={{ color: 'var(--muted)', marginTop: 4 }}>
                    “{s.suspendedReason}”
                  </div>
                )}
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
      </main>
    </div>
  );
}
