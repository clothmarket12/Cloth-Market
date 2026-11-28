import { useEffect, useState } from 'react';
import NotificationBell from './components/NotificationBell';
import PlanPill from './components/PlanPill';
import { getStoredUser, isSessionValid, logoutSession, onSessionExpired, refreshAccessToken, setAuthToken, switchTenant, type SessionUser } from './lib/api';
import { useI18n } from './lib/i18n';
import { getSessionRole } from './lib/role';
import CatalogScreen from './screens/CatalogScreen';
import LoginScreen from './screens/LoginScreen';
import CustomersScreen from './screens/CustomersScreen';
import OrdersScreen from './screens/OrdersScreen';
import PosScreen from './screens/PosScreen';
import ReturnsScreen from './screens/ReturnsScreen';
import SecurityScreen from './screens/SecurityScreen';
import SettingsScreen from './screens/SettingsScreen';
import ShippingScreen from './screens/ShippingScreen';
import TodayScreen from './screens/TodayScreen';

export default function App() {
  const { t, lang, setLang } = useI18n();
  // adm-25: the admin console deep-links support sessions with ?tab= (and
  // ?shop= slug for banner context). Unknown values fall back to 'today'.
  const DASHBOARD_TABS = ['pos', 'catalog', 'customers', 'today', 'orders', 'shipping', 'returns', 'security', 'settings'] as const;
  const [tab, setTab] = useState<(typeof DASHBOARD_TABS)[number]>(() => {
    const requested = new URLSearchParams(window.location.search).get('tab');
    return DASHBOARD_TABS.includes(requested as (typeof DASHBOARD_TABS)[number])
      ? (requested as (typeof DASHBOARD_TABS)[number])
      : 'today';
  });
  const [dark, setDark] = useState(() => localStorage.getItem('cm-theme') === 'dark');
  const [supportActive, setSupportActive] = useState(false);
  const [supportShopSlug, setSupportShopSlug] = useState('');
  const [session, setSession] = useState<'loading' | 'authed' | 'anon'>('loading');
  const [reauthNotice, setReauthNotice] = useState(false);
  // dash-21: the active session user (name + memberships) drives the sidebar
  // shop name and the shop switcher. Review fix: a support-session URL never
  // picks up a previously stored owner identity.
  const [user, setUser] = useState<SessionUser | null>(() =>
    new URLSearchParams(window.location.search).get('support_token') ? null : getStoredUser()
  );
  const [switchErr, setSwitchErr] = useState('');
  // dash-21 review fix: single-flight switch — two rapid <select> changes
  // must not fire concurrent rotations on the same refresh token.
  const switchInFlightRef = { current: null as Promise<SessionUser | null> | null };

  useEffect(() => {
    // dash-01: the shell is gated on a valid session. A valid (unexpired) JWT
    // goes straight in; an expired access token is transparently exchanged via
    // POST /auth/refresh; otherwise the login screen is shown. Read-only
    // support sessions (support_token param) are admitted on token validity.
    let cancelled = false;
    const params = new URLSearchParams(window.location.search);
    const supportToken = params.get('support_token');
    if (supportToken) {
      setAuthToken(supportToken);
      setSupportActive(true);
      // dash-21 review fix: a support session must never render a stored
      // owner identity or switcher from a previous login on this browser.
      setUser(null);
      // adm-25: ?shop= slug (validated against the tenants CHECK pattern)
      // names the shop in the support banner.
      const slug = params.get('shop');
      if (slug && /^[a-z0-9-]{3,30}$/.test(slug)) setSupportShopSlug(slug);
      window.history.replaceState({}, '', window.location.pathname);
    }
    void (async () => {
      if (isSessionValid()) {
        if (!cancelled) setSession('authed');
        return;
      }
      if (await refreshAccessToken()) {
        if (!cancelled) setSession('authed');
        return;
      }
      if (!cancelled) setSession('anon');
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // dash-03: any in-flight request whose session cannot be recovered (a 401
  // after a failed refresh, or a revocation/block 403) lands back on the login
  // screen with a one-time notice instead of a dead shell.
  useEffect(() => onSessionExpired(() => {
    setSupportActive(false);
    setSupportShopSlug('');
    setReauthNotice(true);
    setUser(null);
    setSession('anon');
  }), []);

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    localStorage.setItem('cm-theme', dark ? 'dark' : 'light');
  }, [dark]);

  const exitSupportSession = () => {
    void logoutSession();
    setSupportActive(false);
    window.location.reload();
  };

  const signOut = () => {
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

  // dash-15: owner-only Settings area. The access JWT carries the role and
  // scoped claims signed at login; the server re-validates them per request,
  // so this is a UI-hiding aid only (see lib/role.ts).
  const { isOwner, canMutate } = getSessionRole();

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
        <button className={'side-link' + (tab === 'today' ? ' active' : '')} onClick={() => setTab('today')}>⌂ {t('nav.today')}</button>
        <button className={'side-link' + (tab === 'pos' ? ' active' : '')} onClick={() => setTab('pos')}>＋ {t('nav.pos')}</button>
        <button className={'side-link' + (tab === 'catalog' ? ' active' : '')} onClick={() => setTab('catalog')}>▦ {t('nav.catalog')}</button>
        <button className={'side-link' + (tab === 'orders' ? ' active' : '')} onClick={() => setTab('orders')}>▤ {t('nav.orders')}</button>
        <button className={'side-link' + (tab === 'returns' ? ' active' : '')} onClick={() => setTab('returns')}>↩ {t('nav.returns')}</button>
        <button className={'side-link' + (tab === 'customers' ? ' active' : '')} onClick={() => setTab('customers')}>👥 {t('nav.customers')}</button>
        <button className={'side-link' + (tab === 'shipping' ? ' active' : '')} onClick={() => setTab('shipping')}>🚚 {t('nav.shipping')}</button>
        <button className={'side-link' + (tab === 'security' ? ' active' : '')} onClick={() => setTab('security')}>⚙ {t('nav.security')}</button>
        {isOwner && (
          <button className={'side-link' + (tab === 'settings' ? ' active' : '')} onClick={() => setTab('settings')}>🛠 {t('nav.settings')}</button>
        )}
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
      <main className="content" key={user?.tenant_id ?? 'no-tenant'}>
        {supportActive && (
          <div className="notice info" style={{ marginBottom: 14, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="small">{supportShopSlug ? t('app.supportBannerForShop', { shop: supportShopSlug }) : t('app.supportBanner')}</span>
            <button className="btn small" onClick={exitSupportSession}>{t('app.exitSupportSession')}</button>
          </div>
        )}
        {tab === 'pos' && <PosScreen />}
        {tab === 'catalog' && <CatalogScreen />}
        {tab === 'customers' && <CustomersScreen />}
        {tab === 'today' && <TodayScreen onNavigate={(next) => setTab(next)} />}
        {tab === 'orders' && <OrdersScreen />}
        {tab === 'shipping' && <ShippingScreen />}
        {tab === 'returns' && <ReturnsScreen />}
        {tab === 'security' && <SecurityScreen />}
        {tab === 'settings' && isOwner && <SettingsScreen canMutate={canMutate} />}
      </main>
    </div>
  );
}
