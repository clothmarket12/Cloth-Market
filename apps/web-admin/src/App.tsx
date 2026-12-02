// Platform-admin console shell (ARCH-008): session/workspace/tab state plus
// the shared list refresh; each tab lives in src/tabs/* and the dialogs in
// src/modals/* so no single file carries the whole console.
import { useCallback, useEffect, useRef, useState } from 'react';
import { logoutAdminSession, setSessionExpiredHandler } from './lib/session';
import { api } from './lib/api';
import { runShopLifecycleAction } from './lib/shop-lifecycle';
import { openSupportDashboardTab } from './lib/support-session';
import { dateInputToPktIso } from './lib/dates';
import { safeStorageGet, safeStorageSet } from './lib/safeStorage';
import LoginCard from './components/LoginCard';
import ShopsTab from './tabs/ShopsTab';
import BillingTab from './tabs/BillingTab';
import OutboxTab from './tabs/OutboxTab';
import UsersTab from './tabs/UsersTab';
import ReportsTab from './tabs/ReportsTab';
import OpsTab from './tabs/OpsTab';
import SettingsTab from './tabs/SettingsTab';
import ConfirmModal from './modals/ConfirmModal';
import PromptModal from './modals/PromptModal';
import type {
  AdminShopDetail,
  AuditEntry,
  AuditListResponse,
  ConfirmRequest,
  OutboxData,
  PageMeta,
  Plan,
  PlatformKpis,
  PromptRequest,
  Shop,
  ShopLifecycleAction,
  ShopListResponse,
  SupportLink,
  Tab
} from './types';

// ADM-004 / UX-004: date filters are PKT calendar days — see lib/dates.ts.
export default function App() {
  const [tab, setTab] = useState<Tab>('shops');
  const [shops, setShops] = useState<Shop[]>([]);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  // adm-09: shops filters + keyset envelope state.
  const [shopSearch, setShopSearch] = useState('');
  const [shopQuery, setShopQuery] = useState('');
  const [shopStatus, setShopStatus] = useState<'' | Shop['status']>('');
  const [shopPlan, setShopPlan] = useState('');
  const [shopMeta, setShopMeta] = useState<PageMeta>({ next_cursor: null, has_more: false, total: 0 });
  const [shopsLoadingMore, setShopsLoadingMore] = useState(false);
  // adm-15: audit filters (applied via Apply) + keyset envelope state.
  const [auditActionInput, setAuditActionInput] = useState('');
  const [auditActorInput, setAuditActorInput] = useState('');
  const [auditTenantInput, setAuditTenantInput] = useState('');
  const [auditFromInput, setAuditFromInput] = useState('');
  const [auditToInput, setAuditToInput] = useState('');
  const [auditFilters, setAuditFilters] = useState({ action: '', actor: '', tenant: '', from: '', to: '' });
  const [auditMeta, setAuditMeta] = useState<PageMeta>({ next_cursor: null, has_more: false, total: 0 });
  const [auditLoadingMore, setAuditLoadingMore] = useState(false);
  const [outbox, setOutbox] = useState<OutboxData | null>(null);
  // adm-25: in-console shop workspace. adm-06: every dashboard deep link
  // re-mints a fresh single-use support code — the scoped token is NEVER
  // stored or rendered in the console, so the workspace keeps only the
  // code TTL from the initial (audited) mint.
  const [workspace, setWorkspace] = useState<{
    shop: Shop;
    reason: string;
    session: { expires_in: number };
  } | null>(null);
  // ADM-007: when a popup blocker swallows the pre-opened tab, the minted
  // one-time link is kept here so the operator can copy/open it manually
  // (the code lives for workspace.session.expires_in seconds).
  const [supportLink, setSupportLink] = useState<SupportLink | null>(null);
  // adm-13: outbox load failures get their own inline error + Retry instead
  // of silently pretending the tab is still loading.
  const [outboxError, setOutboxError] = useState('');
  // adm-13: the shops/billing/audit list refresh is tracked separately so
  // empty states only render AFTER the first load settles.
  const [listLoading, setListLoading] = useState(true);
  // adm-14: per-shop in-flight guard for lifecycle actions (disables all
  // action buttons while a POST is pending and shows a Working… label).
  const [shopBusy, setShopBusy] = useState<string | null>(null);
  const [shopDetail, setShopDetail] = useState<AdminShopDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState('');
  // AUD-C3-027: boot-path storage reads are guarded so a browser that blocks
  // localStorage still reaches first paint (the login card).
  const [dark, setDark] = useState(() => safeStorageGet('cm-theme') === 'dark');
  const [hasToken, setHasToken] = useState(() => Boolean(safeStorageGet('cm-admin-token')));
  const [showLogin, setShowLogin] = useState(false);
  const [kpis, setKpis] = useState<PlatformKpis | null>(null);
  const [csvBusy, setCsvBusy] = useState(false);
  const [confirmReq, setConfirmReq] = useState<ConfirmRequest | null>(null);
  const [promptReq, setPromptReq] = useState<PromptRequest | null>(null);

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    safeStorageSet('cm-theme', dark ? 'dark' : 'light');
  }, [dark]);

  // adm-03: an unrecoverable 401 (refresh rejected) re-auths — the shell
  // flips back to the login card instead of a dead 15-minute session.
  useEffect(() => {
    setSessionExpiredHandler(() => {
      setHasToken(false);
      setShowLogin(true);
      setError('Your session expired — please sign in again.');
    });
    return () => setSessionExpiredHandler(null);
  }, []);

  // Promise-based confirm/prompt backed by the in-app modals above.
  const askConfirm = useCallback((message: string) => {
    return new Promise<boolean>((resolve) => setConfirmReq({ message, resolve }));
  }, []);
  const askPrompt = useCallback((message: string, defaultValue = '') => {
    return new Promise<string | null>((resolve) => setPromptReq({ message, defaultValue, resolve }));
  }, []);

  // PERF-023: a single shared outbox loader. refresh() and the Ops tab join
  // the same in-flight request instead of issuing two concurrent
  // /admin/outbox calls when Refresh is clicked on the Ops tab.
  const outboxReq = useRef<Promise<OutboxData | null> | null>(null);
  const loadOutbox = useCallback((): Promise<OutboxData | null> => {
    if (!outboxReq.current) {
      outboxReq.current = (api('/admin/outbox') as Promise<OutboxData>)
        .then((data) => {
          setOutboxError('');
          return data;
        })
        .catch(() => {
          // adm-13: the Outbox/Ops tabs get an inline error + Retry instead
          // of an indefinite "Loading…".
          setOutboxError('Could not load outbox events.');
          return null;
        })
        .finally(() => {
          outboxReq.current = null;
        });
    }
    return outboxReq.current;
  }, []);

  // adm-09: /admin/shops query string from the active filters.
  const buildShopsPath = useCallback(
    (cursor?: string | null) => {
      const p = new URLSearchParams();
      if (shopQuery.trim()) p.set('q', shopQuery.trim());
      if (shopStatus) p.set('status', shopStatus);
      if (shopPlan) p.set('plan', shopPlan);
      if (shopStatus === 'deleted') p.set('include_deleted', 'true');
      p.set('limit', '25');
      if (cursor) p.set('cursor', cursor);
      return '/admin/shops?' + p.toString();
    },
    [shopQuery, shopStatus, shopPlan]
  );

  // adm-15: /admin/audit-log query string from the applied filters.
  const buildAuditPath = useCallback(
    (cursor?: string | null, format?: 'json' | 'csv') => {
      const p = new URLSearchParams();
      p.set('limit', '25');
      if (auditFilters.action.trim()) p.set('action', auditFilters.action.trim());
      if (auditFilters.actor.trim()) p.set('actor', auditFilters.actor.trim());
      if (auditFilters.tenant.trim()) p.set('tenant_id', auditFilters.tenant.trim());
      const from = dateInputToPktIso(auditFilters.from, false);
      const to = dateInputToPktIso(auditFilters.to, true);
      if (from) p.set('from', from);
      if (to) p.set('to', to);
      if (format) p.set('format', format);
      if (cursor) p.set('cursor', cursor);
      return '/admin/audit-log?' + p.toString();
    },
    [auditFilters]
  );

  const refresh = useCallback(async () => {
    // adm-13: track the list load so empty states only render once settled.
    setListLoading(true);
    try {
      // PERF-023: independent reads fire together; per-call error isolation is
      // preserved by allSettled. A failed shops call no longer skips plans/
      // audit-log, and the first failure still lands in the error banner.
      const [shopsR, plansR, auditR] = await Promise.allSettled([
        api(buildShopsPath()) as Promise<ShopListResponse>,
        // adm-10: the ADMIN catalogue — inactive plans are visible and
        // editable; the public /plans stays active-only for subscribers.
        api('/admin/plans') as Promise<Plan[]>,
        api(buildAuditPath()) as Promise<AuditListResponse>
      ]);
      if (shopsR.status === 'fulfilled') {
        setShops(shopsR.value.data);
        setShopMeta(shopsR.value.meta);
      }
      if (plansR.status === 'fulfilled') setPlans(plansR.value);
      if (auditR.status === 'fulfilled') {
        setAudit(auditR.value.data);
        setAuditMeta(auditR.value.meta);
      }
      const failed = [shopsR, plansR, auditR].find((r): r is PromiseRejectedResult => r.status === 'rejected');
      setError(failed ? (failed.reason instanceof Error ? failed.reason.message : String(failed.reason)) : '');
      // Outbox metrics are best-effort (endpoint ships with migration 021).
      const nextOutbox = await loadOutbox();
      if (nextOutbox) setOutbox(nextOutbox);
      // adm-09: KPI cards read the SQL aggregate; best-effort so a KPI hiccup
      // never blocks the shops list (or pollutes the error banner).
      try {
        setKpis((await api('/admin/kpis')) as PlatformKpis);
      } catch {
        /* KPI card renders '—' */
      }
    } finally {
      setListLoading(false);
    }
  }, [buildShopsPath, buildAuditPath, loadOutbox]);

  // Initial data load — fetch-on-mount pattern. SYS3-ADM-001: skip the burst
  // while unauthenticated — with no token the five /admin reads would all 401
  // and paint a spurious error banner. The login card runs refresh() itself
  // after a successful sign-in. Reads storage directly so this stays a
  // mount-only gate (not a hasToken-change effect, which would double-fire
  // alongside the login card's own refresh).
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- async fetch kicked off on mount
    if (!safeStorageGet('cm-admin-token')) return;
    void refresh();
  }, [refresh]);

  // adm-09: debounce the shops search (~300ms) so each keystroke does not
  // re-query; applying a status/plan tab resets the search page immediately.
  useEffect(() => {
    const t = window.setTimeout(() => setShopQuery(shopSearch), 300);
    return () => window.clearTimeout(t);
  }, [shopSearch]);

  // adm-09: append the next keyset page (Load more).
  const loadMoreShops = async () => {
    const cursor = shopMeta.next_cursor;
    if (!cursor || shopsLoadingMore) return;
    setShopsLoadingMore(true);
    try {
      const res = (await api(buildShopsPath(cursor))) as ShopListResponse;
      setShops((prev) => [...prev, ...res.data]);
      setShopMeta(res.meta);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setShopsLoadingMore(false);
    }
  };

  // adm-15: apply the audit filter inputs (reset to page 1 via refresh()).
  const applyAuditFilters = () => {
    setAuditFilters({
      action: auditActionInput,
      actor: auditActorInput,
      tenant: auditTenantInput,
      from: auditFromInput,
      to: auditToInput
    });
  };

  const clearAuditFilters = () => {
    setAuditActionInput('');
    setAuditActorInput('');
    setAuditTenantInput('');
    setAuditFromInput('');
    setAuditToInput('');
    setAuditFilters({ action: '', actor: '', tenant: '', from: '', to: '' });
  };

  const loadMoreAudit = async () => {
    const cursor = auditMeta.next_cursor;
    if (!cursor || auditLoadingMore) return;
    setAuditLoadingMore(true);
    try {
      const res = (await api(buildAuditPath(cursor))) as AuditListResponse;
      setAudit((prev) => [...prev, ...res.data]);
      setAuditMeta(res.meta);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setAuditLoadingMore(false);
    }
  };

  // adm-14: lifecycle actions are confirmed (naming the shop and the
  // consequence), a suspension reason is REQUIRED, and the in-flight action
  // disables every other action button (single-flight via shopBusy).
  // SYS2-ADM-001: action names map 1:1 to the six server endpoints, each of
  // which is guarded to ONE source state (INVALID_TRANSITION otherwise) — the
  // tab only enables a button when the shop is in that source state.
  const act = (id: string, action: ShopLifecycleAction, name: string) =>
    runShopLifecycleAction({
      id,
      action,
      name,
      askConfirm,
      askPrompt,
      setShopBusy,
      setError,
      onSuccess: refresh
    });

  const loadShopDetail = useCallback(async (id: string) => {
    setDetailLoading(true);
    try {
      setShopDetail((await api('/admin/shops/' + id)) as AdminShopDetail);
      setError('');
    } catch (e) {
      setShopDetail(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setDetailLoading(false);
    }
  }, []);

  // adm-25: the workspace IS the support view — the reason prompt and the
  // audited support-session mint (BR-03, admin.support_session) happen once
  // here (the audit record is the value; the returned one-time code is
  // deliberately discarded — adm-06). Deep-link clicks re-mint per tab.
  const openWorkspace = async (shop: Shop) => {
    const reason = await askPrompt('Reason for support access (recorded in the audit log):');
    if (!reason) return;
    try {
      const res = (await api('/admin/shops/' + shop.id + '/support-session', 'POST', { reason })) as {
        code: string;
        expires_in: number;
      };
      setWorkspace({ shop, reason, session: { expires_in: res.expires_in } });
      setSupportLink(null);
      setShopDetail(null);
      void loadShopDetail(shop.id);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const closeWorkspace = () => {
    setWorkspace(null);
    setShopDetail(null);
    setSupportLink(null);
  };

  // adm-06: every dashboard deep link re-mints (re-audits) a fresh
  // single-use support code; the scoped token never enters the console DOM.
  // ADM-007: window.open MUST happen synchronously inside the click gesture —
  // after an awaited POST the gesture context is gone and popup blockers may
  // silently drop the tab (while the mint was already audited). Pre-open a
  // blank tab, then navigate it once the code arrives. If the browser blocks
  // even that, keep the link in console as a copyable fallback.
  const openDashboardTab = async (shop: Shop, tab: string) => {
    await openSupportDashboardTab({
      shop,
      tab,
      workspaceReason: workspace?.reason,
      clearSupportLink: () => setSupportLink(null),
      setSupportLink,
      setError
    });
  };

  // adm-12: the subscribe flow runs through a form modal (plan select of
  // ACTIVE plans + cycle select + required cancellation reason when an
  // effective subscription is being replaced). The server error keeps the
  // modal open.
  const saveSubscribe = async (
    shop: Shop,
    body: { plan_id: string; cycle: 'monthly' | 'yearly'; reason?: string }
  ): Promise<string | null> => {
    try {
      await api('/admin/shops/' + shop.id + '/subscribe', 'POST', body);
      await refresh();
      // adm-25: keep the open workspace in sync with subscription changes.
      if (workspace && workspace.shop.id === shop.id) void loadShopDetail(shop.id);
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  };

  const logoutAdmin = () => {
    // adm-03: revoke the refresh token server-side (best effort) and clear
    // both tokens so the next boot lands on the login screen.
    // AUD-C1-039: do NOT re-run refresh() against the now-tokenless session —
    // its 401s painted a bogus "API error: HTTP 401" banner and never opened
    // the login card. Show the login card immediately and clear the error.
    void logoutAdminSession();
    setHasToken(false);
    setShowLogin(true);
    setError('');
  };

  // Each tab that owns a loader registers it here so the shell's Refresh
  // button can re-run the ACTIVE tab's loader after refresh() — the exact
  // per-tab Refresh behavior of the pre-split App.
  const reloadRef = useRef<(() => void) | null>(null);
  const registerReload = useCallback((fn: () => void | Promise<void>) => {
    reloadRef.current = () => {
      void fn();
    };
    return () => {
      reloadRef.current = null;
    };
  }, []);

  // SYS3-ADM-001: boot session gate — an unauthenticated boot renders ONLY the
  // login card (no shell, no empty-tab flash, no 401 burst). The login card
  // flips hasToken on success; the session-expired handler flips it back to the
  // login card when a refresh fails mid-session.
  if (!hasToken) {
    return (
      <div className="shell">
        <main className="content">
          <h1 className="sr-only">ClothMarket — Platform admin</h1>
          <LoginCard setError={setError} setHasToken={setHasToken} setShowLogin={setShowLogin} refresh={refresh} />
        </main>
      </div>
    );
  }

  return (
    <>
      <div className="shell">
      <aside className="sidebar">
        <div className="sbrand"><span className="mark">C</span> ClothMarket · Admin</div>
        {/* adm-21: a nav landmark names the section list; aria-current marks
            the active tab for assistive tech (the CSS class stays visual). */}
        <nav aria-label="Admin sections" className="side-links">
          <button className={'side-link' + (tab === 'shops' ? ' active' : '')} aria-current={tab === 'shops' ? 'page' : undefined} onClick={() => setTab('shops')}>⌂ Shops</button>
          <button className={'side-link' + (tab === 'billing' ? ' active' : '')} aria-current={tab === 'billing' ? 'page' : undefined} onClick={() => setTab('billing')}>💳 Billing</button>
          <button className={'side-link' + (tab === 'outbox' ? ' active' : '')} aria-current={tab === 'outbox' ? 'page' : undefined} onClick={() => { setTab('outbox'); void refresh(); }}>📤 Outbox</button>
          <button className={'side-link' + (tab === 'users' ? ' active' : '')} aria-current={tab === 'users' ? 'page' : undefined} onClick={() => setTab('users')}>👥 Users</button>
          <button className={'side-link' + (tab === 'reports' ? ' active' : '')} aria-current={tab === 'reports' ? 'page' : undefined} onClick={() => setTab('reports')}>⚖️ Reports</button>
          <button className={'side-link' + (tab === 'ops' ? ' active' : '')} aria-current={tab === 'ops' ? 'page' : undefined} onClick={() => setTab('ops')}>📈 Ops</button>
          <button className={'side-link' + (tab === 'settings' ? ' active' : '')} aria-current={tab === 'settings' ? 'page' : undefined} onClick={() => setTab('settings')}>⚙️ Settings</button>
        </nav>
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
        {/* SYS2-UX-004: the document outline needs a page-level heading; the
            tab title below stays an h2 so section headings keep their level. */}
        <h1 className="sr-only">ClothMarket — Platform admin</h1>
        <div className="page-head">
          <h2>{tab === 'shops' ? (workspace ? 'Shop workspace — ' + workspace.shop.name : 'Shops') : tab === 'billing' ? 'Billing' : tab === 'outbox' ? 'Outbox' : tab === 'users' ? 'Users' : tab === 'reports' ? 'Reports' : tab === 'ops' ? 'Ops' : 'Settings'}</h2>
          <button className="btn ghost" onClick={() => { void refresh(); if (workspace) void loadShopDetail(workspace.shop.id); reloadRef.current?.(); }}>Refresh</button>
        </div>
        {/* UX-019: no developer-facing "API error:" prefix — the message is
            accompanied by the same Retry action used by the per-tab errors. */}
        {error && (
          <p className="error" role="alert">
            {error}{' '}
            <button
              className="btn small ghost"
              onClick={() => {
                void refresh();
                if (workspace) void loadShopDetail(workspace.shop.id);
                reloadRef.current?.();
              }}
            >
              Retry
            </button>
          </p>
        )}
        {tab === 'shops' && (
          <ShopsTab
            shops={shops} plans={plans}
            kpis={kpis} audit={audit}
            listLoading={listLoading} shopBusy={shopBusy}
            shopDetail={shopDetail} detailLoading={detailLoading}
            workspace={workspace} shopsLoadingMore={shopsLoadingMore}
            shopMeta={shopMeta} auditMeta={auditMeta}
            auditLoadingMore={auditLoadingMore} csvBusy={csvBusy}
            setCsvBusy={setCsvBusy} saveSubscribe={saveSubscribe}
            shopSearch={shopSearch} setShopSearch={setShopSearch}
            shopStatus={shopStatus} setShopStatus={setShopStatus}
            shopPlan={shopPlan} setShopPlan={setShopPlan}
            auditActionInput={auditActionInput} setAuditActionInput={setAuditActionInput}
            auditActorInput={auditActorInput} setAuditActorInput={setAuditActorInput}
            auditTenantInput={auditTenantInput} setAuditTenantInput={setAuditTenantInput}
            auditFromInput={auditFromInput} setAuditFromInput={setAuditFromInput}
            auditToInput={auditToInput} setAuditToInput={setAuditToInput}
            applyAuditFilters={applyAuditFilters} clearAuditFilters={clearAuditFilters}
            loadMoreShops={loadMoreShops} loadMoreAudit={loadMoreAudit}
            buildAuditPath={buildAuditPath}
            loadShopDetail={loadShopDetail}
            act={act}
            openWorkspace={openWorkspace}
            closeWorkspace={closeWorkspace}
            openDashboardTab={openDashboardTab}
            supportLink={supportLink} clearSupportLink={() => setSupportLink(null)}
            setError={setError}
          />
        )}
        {tab === 'billing' && (
          <BillingTab
            shops={shops}
            plans={plans}
            kpis={kpis}
            listLoading={listLoading}
            shopBusy={shopBusy}
            refresh={refresh}
            setError={setError}
            askConfirm={askConfirm}
            askPrompt={askPrompt}
            saveSubscribe={saveSubscribe}
          />
        )}
        {tab === 'outbox' && (
          <OutboxTab
            outbox={outbox}
            shops={shops}
            outboxError={outboxError}
            setOutboxError={setOutboxError}
            refresh={refresh}
            setError={setError}
          />
        )}
        {tab === 'users' && <UsersTab setError={setError} askConfirm={askConfirm} registerReload={registerReload} />}
        {tab === 'reports' && (
          <ReportsTab setError={setError} askConfirm={askConfirm} askPrompt={askPrompt} registerReload={registerReload} />
        )}
        {tab === 'ops' && (
          <OpsTab
            kpis={kpis}
            setKpis={setKpis}
            shops={shops}
            outbox={outbox}
            setOutbox={setOutbox}
            outboxError={outboxError}
            setOutboxError={setOutboxError}
            loadOutbox={loadOutbox}
            setError={setError}
            refresh={refresh}
            registerReload={registerReload}
          />
        )}
        {tab === 'settings' && <SettingsTab setError={setError} askConfirm={askConfirm} registerReload={registerReload} />}
      </main>
      </div>
      {confirmReq && (
        <ConfirmModal
          message={confirmReq.message}
          onConfirm={() => {
            const r = confirmReq.resolve;
            setConfirmReq(null);
            r(true);
          }}
          onCancel={() => {
            const r = confirmReq.resolve;
            setConfirmReq(null);
            r(false);
          }}
        />
      )}
      {promptReq && (
        <PromptModal
          message={promptReq.message}
          defaultValue={promptReq.defaultValue}
          onSubmit={(v) => {
            const r = promptReq.resolve;
            setPromptReq(null);
            r(v);
          }}
          onCancel={() => {
            const r = promptReq.resolve;
            setPromptReq(null);
            r(null);
          }}
        />
      )}
    </>
  );
}
