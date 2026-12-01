import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import NotificationBell from './components/NotificationBell';
import PlanPill from './components/PlanPill';
import { API, boundedFetch, clearSupportToken, decodeJwtPayload, getStoredUser, getSupportToken, isSessionValid, logoutSession, onSessionExpired, refreshAccessToken, setSupportToken, switchTenant, type SessionUser } from './lib/api';
import { useI18n } from './lib/i18n';
import { getSessionRole } from './lib/role';
import { safeStorageGet, safeStorageSet } from './lib/safeStorage';
import { useTabRoute, type DashboardTab } from './lib/useTabRoute';
import LoginScreen from './screens/LoginScreen'; // eager: first screen for anon users

// dash-20: screens are lazy so the shell loads without the POS/catalog
// payload; each chunk resolves on first navigation and stays cached.
const CatalogScreen = lazy(() => import('./screens/CatalogScreen'));
const CustomersScreen = lazy(() => import('./screens/CustomersScreen'));
const OrdersScreen = lazy(() => import('./screens/OrdersScreen'));
const PosScreen = lazy(() => import('./screens/PosScreen'));
const ReturnsScreen = lazy(() => import('./screens/ReturnsScreen'));
const SecurityScreen = lazy(() => import('./screens/SecurityScreen'));
const SettingsScreen = lazy(() => import('./screens/SettingsScreen'));
const ShippingScreen = lazy(() => import('./screens/ShippingScreen'));
const TodayScreen = lazy(() => import('./screens/TodayScreen'));

export default function App() {
  const { t, lang, setLang } = useI18n();
  // dash-20: tab state is synced to ?tab= (see lib/useTabRoute.ts). The
  // adm-25 support flow deep-links with ?tab= and ?shop=.
  const [tab, navigate] = useTabRoute();
  // AUD-C3-027: boot-path storage reads are guarded — a browser that blocks
  // localStorage must still reach first paint (login screen).
  const [dark, setDark] = useState(() => safeStorageGet('cm-theme') === 'dark');
  const [supportActive, setSupportActive] = useState(false);
  const [supportShopSlug, setSupportShopSlug] = useState('');
  // adm-06: the scoped support token expires in 15 minutes — a 30s tick clears
  // it and reloads (the stored owner session, if any, resumes).
  const [supportExpiresAt, setSupportExpiresAt] = useState<number | null>(null);
  const [session, setSession] = useState<'loading' | 'authed' | 'anon'>('loading');
  const [reauthNotice, setReauthNotice] = useState(false);
  // dash-21: the active session user (name + memberships) drives the sidebar
  // shop name and the shop switcher. Review fix: a support-session URL
  // (legacy support_token OR the adm-06 support_code) never picks up a
  // previously stored owner identity — not even on the first render.
  const [user, setUser] = useState<SessionUser | null>(() => {
    const bootParams = new URLSearchParams(window.location.search);
    return bootParams.get('support_token') || bootParams.get('support_code') ? null : getStoredUser();
  });
  const [switchErr, setSwitchErr] = useState('');
  // dash-21 review fix: single-flight switch — two rapid <select> changes
  // must not fire concurrent rotations on the same refresh token.
  const switchInFlightRef = { current: null as Promise<SessionUser | null> | null };
  // AUD-C4-025: the support-code exchange is consume-once server-side and
  // StrictMode's dev double-invoke runs the mount effect twice. One shared
  // promise per component instance makes the second run await the first
  // request instead of re-posting a code the server already deleted.
  const supportExchangeRef = useRef<Promise<{ ok: boolean; token: string | null; expiresAt: number | null }> | null>(null);

  // dash-15/dash-20: a staff deep link to ?tab=settings must not render an
  // empty content pane — treat it as Today (the sidebar link is hidden anyway).
  // NOTE (rules-of-hooks): everything from here down lives BEFORE the early
  // returns so loading/anon renders run the same hook count as the authed one.
  const { isOwner, canMutate } = getSessionRole();
  const effectiveTab = tab === 'settings' && !isOwner ? 'today' : tab;

  // PERF-008: once a screen has been opened it stays mounted behind a hidden
  // pane, so switching tabs preserves its state (filters, scroll, cart) and a
  // revisit no longer refetches KPIs/trend/COD from scratch. The active pane is
  // the only one in the a11y tree; hidden panes are display:none.
  const [mountedTabs, setMountedTabs] = useState<DashboardTab[]>(() => [effectiveTab]);
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- PERF-008: remember the visited pane so it stays mounted
    setMountedTabs((prev) => (prev.includes(effectiveTab) ? prev : [...prev, effectiveTab]));
  }, [effectiveTab]);
  const screensToRender = mountedTabs.includes(effectiveTab)
    ? mountedTabs
    : [...mountedTabs, effectiveTab];

  // dash-20 a11y: after a tab change, move focus into the content region so
  // keyboard/back-forward navigation lands on the new screen. Review fixes:
  // (a) never yank focus from a screen that manages its own initial focus
  // (CatalogScreen's autoFocus SKU input); (b) a previous-tab ref makes the
  // effect idempotent under StrictMode's double-invoke.
  const contentRef = useRef<HTMLElement | null>(null);
  const prevTabRef = useRef<DashboardTab | null>(null);
  useEffect(() => {
    if (prevTabRef.current === effectiveTab) return;
    prevTabRef.current = effectiveTab;
    if (!contentRef.current?.contains(document.activeElement)) {
      contentRef.current?.focus({ preventScroll: true });
    }
  }, [effectiveTab]);

  useEffect(() => {
    // dash-01: the shell is gated on a valid session. A valid (unexpired) JWT
    // goes straight in; an expired access token is transparently exchanged via
    // POST /auth/refresh; otherwise the login screen is shown. Read-only
    // support sessions (support_token param) are admitted on token validity.
    let cancelled = false;
    const params = new URLSearchParams(window.location.search);
    const legacySupportToken = params.get('support_token');
    const supportCode = params.get('support_code');
    // adm-25: ?shop= slug (validated against the tenants CHECK pattern)
    // names the shop in the support banner.
    const supportSlug = params.get('shop');

    // The normal session gate (stored JWT → refresh → login). Reused by the
    // support-code path on exchange failure so an invalid code falls through
    // to the owner's stored session instead of racing it.
    const runGate = async () => {
      if (isSessionValid()) {
        if (!cancelled) setSession('authed');
        return;
      }
      if (await refreshAccessToken()) {
        if (!cancelled) setSession('authed');
        return;
      }
      if (!cancelled) setSession('anon');
    };

    // Shared result handler for the consume-once support-code exchange.
    const applyExchange = (result: { ok: boolean; token: string | null; expiresAt: number | null }) => {
      if (cancelled) return;
      if (result.ok && result.token) {
        setSupportToken(result.token);
        setSupportExpiresAt(result.expiresAt);
        setSession('authed');
        return;
      }
      // Invalid/expired code (or network failure) — fall through to the
      // normal session gate instead of racing it.
      setSupportActive(false);
      void runGate();
    };

    // AUD-C4-025: React StrictMode re-runs this mount effect in development.
    // The first run already started the consume-once exchange and scrubbed
    // support_code from the URL, so a re-run must attach to that in-flight
    // exchange instead of treating the boot as an ordinary session gate (which
    // would strand the support view on the login screen).
    if (supportExchangeRef.current) {
      void supportExchangeRef.current.then(applyExchange);
      return () => {
        cancelled = true;
      };
    }

    if (legacySupportToken) {
      // AUD-C4-024: register the legacy scoped token as the in-memory support
      // token — never in the owner's cm-dashboard-token slot — so every adm-06
      // guard (sign-out, refresh, tenant resolution, expiry) applies to it.
      setSupportToken(legacySupportToken);
      const legacyExp = decodeJwtPayload(legacySupportToken)?.exp;
      setSupportExpiresAt(
        typeof legacyExp === 'number' ? legacyExp * 1000 : Date.now() + 15 * 60_000
      );
      setSupportActive(true);
      // dash-21 review fix: a support session must never render a stored
      // owner identity or switcher from a previous login on this browser.
      setUser(null);
      if (supportSlug && /^[a-z0-9-]{3,30}$/.test(supportSlug)) setSupportShopSlug(supportSlug);
      // dash-20: scrub only the support params; keep ?tab= so the deep-linked
      // screen stays in the address bar after the token is removed.
      params.delete('support_token');
      params.delete('shop');
      const query = params.toString();
      window.history.replaceState({}, '', window.location.pathname + (query ? '?' + query : ''));
    }
    if (supportCode) {
      // adm-06: exchange the one-time support code for a scoped read-only
      // JWT held in MODULE MEMORY only — the owner's stored session is never
      // read, written or rotated while support mode is active.
      setSupportActive(true);
      setUser(null);
      if (supportSlug && /^[a-z0-9-]{3,30}$/.test(supportSlug)) setSupportShopSlug(supportSlug);
      params.delete('support_code');
      params.delete('shop');
      const query = params.toString();
      window.history.replaceState({}, '', window.location.pathname + (query ? '?' + query : ''));
      // AUD-C4-025: ONE in-flight exchange per component instance — a re-run
      // reuses it (see the early return above) instead of re-posting a code
      // the server has already consumed.
      const exchange =
        supportExchangeRef.current ??
        (supportExchangeRef.current = (async () => {
          try {
            const res = await boundedFetch(API + '/admin/support-session/exchange', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ code: supportCode })
            });
            if (!res.ok) return { ok: false, token: null, expiresAt: null };
            const s = (await res.json()) as { scoped_token?: string; expires_in?: number };
            if (typeof s.scoped_token !== 'string') return { ok: false, token: null, expiresAt: null };
            // AUD-C4-023 belt-and-braces: trust the JWT's own exp over the
            // constant expires_in so the 30s tick clears the token before the
            // server starts rejecting it (mint→exchange delay + clock skew).
            const exp = decodeJwtPayload(s.scoped_token)?.exp;
            return {
              ok: true,
              token: s.scoped_token,
              expiresAt:
                typeof exp === 'number' ? exp * 1000 : Date.now() + (s.expires_in ?? 900) * 1000
            };
          } catch {
            return { ok: false, token: null, expiresAt: null };
          }
        })());
      void exchange.then(applyExchange);
    } else {
      void runGate();
    }
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (supportExpiresAt === null) return;
    const timer = window.setInterval(() => {
      if (Date.now() > supportExpiresAt) {
        clearSupportToken();
        window.location.reload();
      }
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [supportExpiresAt]);

  // dash-03: any in-flight request whose session cannot be recovered (a 401
  // after a failed refresh, or a revocation/block 403) lands back on the login
  // screen with a one-time notice instead of a dead shell.
  useEffect(() => onSessionExpired(() => {
    // adm-06: an expired support token must not land the owner on the login
    // screen — clear the in-memory token and reload so the stored owner
    // session (if any) resumes on the next boot.
    if (getSupportToken()) {
      clearSupportToken();
      window.location.reload();
      return;
    }
    setSupportActive(false);
    setSupportShopSlug('');
    setReauthNotice(true);
    setUser(null);
    setSession('anon');
  }), []);

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    safeStorageSet('cm-theme', dark ? 'dark' : 'light');
  }, [dark]);

  const exitSupportSession = () => {
    // adm-06: exiting a support session NEVER touches the owner's stored
    // session — the support token lives in module memory only.
    clearSupportToken();
    setSupportActive(false);
    window.location.reload();
  };

  const signOut = () => {
    // AUD-C3-028: sign-out during a support session must only end the support
    // view. logoutSession() reads + revokes the stored OWNER token pair, which
    // would break this module's invariant that support never touches it, so
    // route a support-scoped sign-out through exitSupportSession instead.
    if (getSupportToken()) {
      exitSupportSession();
      return;
    }
    void logoutSession();
    window.location.reload();
  };

  if (session === 'loading') {
    return (
      <div className="shell">
        <main className="content">{t('common.loading')}</main>
      </div>
    );
  }

  if (session === 'anon') {
    return (
      <LoginScreen
        onAuthed={() => {
          setUser(getStoredUser());
          setSession('authed');
        }}
        notice={reauthNotice ? t('login.sessionExpired') : undefined}
      />
    );
  }

  // dash-21: the active membership drives the sidebar shop name.
  const activeMembership =
    user && user.memberships.length > 0
      ? user.memberships.find((m) => m.tenantId === (user.tenant_id ?? '')) ?? user.memberships[0]
      : undefined;

  const switchShop = async (nextTenantId: string) => {
    setSwitchErr('');
    if (!switchInFlightRef.current) {
      switchInFlightRef.current = switchTenant(nextTenantId).finally(() => {
        switchInFlightRef.current = null;
      });
    }
    const nextUser = await switchInFlightRef.current;
    if (nextUser) setUser(nextUser);
    else setSwitchErr(t('app.switchFailed'));
  };

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="sbrand"><span className="mark">C</span> {t('app.brand')}</div>
        <nav className="side-links" aria-label={t('nav.primary')}>
          <button className={'side-link' + (effectiveTab === 'today' ? ' active' : '')} aria-current={effectiveTab === 'today' ? 'page' : undefined} onClick={() => navigate('today')}>⌂ {t('nav.today')}</button>
          <button className={'side-link' + (effectiveTab === 'pos' ? ' active' : '')} aria-current={effectiveTab === 'pos' ? 'page' : undefined} onClick={() => navigate('pos')}>＋ {t('nav.pos')}</button>
          <button className={'side-link' + (effectiveTab === 'catalog' ? ' active' : '')} aria-current={effectiveTab === 'catalog' ? 'page' : undefined} onClick={() => navigate('catalog')}>▦ {t('nav.catalog')}</button>
          <button className={'side-link' + (effectiveTab === 'orders' ? ' active' : '')} aria-current={effectiveTab === 'orders' ? 'page' : undefined} onClick={() => navigate('orders')}>▤ {t('nav.orders')}</button>
          <button className={'side-link' + (effectiveTab === 'returns' ? ' active' : '')} aria-current={effectiveTab === 'returns' ? 'page' : undefined} onClick={() => navigate('returns')}>↩ {t('nav.returns')}</button>
          <button className={'side-link' + (effectiveTab === 'customers' ? ' active' : '')} aria-current={effectiveTab === 'customers' ? 'page' : undefined} onClick={() => navigate('customers')}>👥 {t('nav.customers')}</button>
          <button className={'side-link' + (effectiveTab === 'shipping' ? ' active' : '')} aria-current={effectiveTab === 'shipping' ? 'page' : undefined} onClick={() => navigate('shipping')}>🚚 {t('nav.shipping')}</button>
          <button className={'side-link' + (effectiveTab === 'security' ? ' active' : '')} aria-current={effectiveTab === 'security' ? 'page' : undefined} onClick={() => navigate('security')}>⚙ {t('nav.security')}</button>
          {isOwner && (
            <button className={'side-link' + (effectiveTab === 'settings' ? ' active' : '')} aria-current={effectiveTab === 'settings' ? 'page' : undefined} onClick={() => navigate('settings')}>🛠 {t('nav.settings')}</button>
          )}
        </nav>
        <div className="side-foot" key={'foot-' + (user?.tenant_id ?? 'none')}>
          <PlanPill />
          <div className="lang-toggle" role="group" aria-label={t('nav.language')}>
            <button
              type="button"
              className={lang === 'en' ? 'on' : ''}
              aria-pressed={lang === 'en'}
              onClick={() => setLang('en')}
            >
              {t('nav.languageEn')}
            </button>
            <button
              type="button"
              className={lang === 'ur' ? 'on' : ''}
              aria-pressed={lang === 'ur'}
              onClick={() => setLang('ur')}
            >
              {t('nav.languageUr')}
            </button>
          </div>
          <button className="side-link" onClick={() => setDark(!dark)}>
            {dark ? '☀️ ' : '🌙 '}
            {dark ? t('nav.lightMode') : t('nav.darkMode')}
          </button>
          <NotificationBell />
          {supportActive && (
            <div className="notice warn">
              <span>⚠</span>
              <span className="small"><b>{t('app.supportSession')}</b><br/>{t('app.readOnlyJwt')}</span>
            </div>
          )}
          <button className="side-link" onClick={signOut}>
            {t('app.signOut')}
          </button>
          {user && user.memberships.length > 1 && (
            <div className="form" style={{ marginTop: 8 }}>
              <select
                value={user.tenant_id ?? ''}
                aria-label={t('app.switchShop')}
                onChange={(e) => void switchShop(e.target.value)}
              >
                {user.memberships.map((m) => (
                  <option key={m.tenantId} value={m.tenantId}>
                    {m.tenantName ?? m.tenantSlug ?? m.tenantId}
                  </option>
                ))}
              </select>
              {switchErr && <p className="error small" style={{ marginTop: 4 }}>{switchErr}</p>}
            </div>
          )}
          <div className="row2 side-user">
            <span className="avatar">{(user?.name || 'A').charAt(0).toUpperCase()}</span>
            <span>
              <b className="side-name">{user?.name?.trim() || t('app.ownerName')}</b>
              <span className="small">{activeMembership?.tenantName ?? t('app.demoShopName')}</span>
            </span>
          </div>
        </div>
      </aside>
      <main className="content" key={user?.tenant_id ?? 'no-tenant'} ref={contentRef} tabIndex={-1}>
        {/* SYS2-UX-004: page-level heading for the outline; each screen keeps
            its own h2 subheading. */}
        <h1 className="sr-only">{t('app.pageTitle')}</h1>
        {supportActive && (
          <div className="notice info" style={{ marginBottom: 14, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="small">
              {supportShopSlug ? t('app.supportBannerForShop', { shop: supportShopSlug }) : t('app.supportBanner')}
              {supportExpiresAt !== null &&
                ' · ' +
                  t('app.supportExpires', {
                    minutes: String(Math.max(1, Math.ceil((supportExpiresAt - Date.now()) / 60000)))
                  })}
            </span>
            <button className="btn small" onClick={exitSupportSession}>{t('app.exitSupportSession')}</button>
          </div>
        )}
        <Suspense fallback={<div className="content-loading" role="status">{t('common.loading')}</div>}>
          {screensToRender.map((screenTab) => (
            <div key={screenTab} hidden={screenTab !== effectiveTab}>
              {screenTab === 'pos' && <PosScreen />}
              {screenTab === 'catalog' && <CatalogScreen />}
              {screenTab === 'customers' && <CustomersScreen />}
              {screenTab === 'today' && <TodayScreen onNavigate={navigate} />}
              {screenTab === 'orders' && <OrdersScreen />}
              {screenTab === 'shipping' && <ShippingScreen />}
              {screenTab === 'returns' && <ReturnsScreen />}
              {screenTab === 'security' && <SecurityScreen />}
              {screenTab === 'settings' && isOwner && <SettingsScreen canMutate={canMutate} />}
            </div>
          ))}
        </Suspense>
      </main>
    </div>
  );
}
