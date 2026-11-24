import { useEffect, useState } from 'react';
import NotificationBell from './components/NotificationBell';
import PlanPill from './components/PlanPill';
import { setAuthToken } from './lib/api';
import { useI18n } from './lib/i18n';
import CatalogScreen from './screens/CatalogScreen';
import CustomersScreen from './screens/CustomersScreen';
import OrdersScreen from './screens/OrdersScreen';
import PosScreen from './screens/PosScreen';
import ReturnsScreen from './screens/ReturnsScreen';
import SecurityScreen from './screens/SecurityScreen';
import ShippingScreen from './screens/ShippingScreen';
import TodayScreen from './screens/TodayScreen';

export default function App() {
  const { t, lang, setLang } = useI18n();
  const [tab, setTab] = useState<'pos' | 'catalog' | 'customers' | 'today' | 'orders' | 'shipping' | 'returns' | 'security'>('today');
  const [dark, setDark] = useState(() => localStorage.getItem('cm-theme') === 'dark');
  const [supportActive, setSupportActive] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    const supportToken = params.get('support_token');
    if (supportToken) {
      setAuthToken(supportToken);
      window.history.replaceState({}, '', window.location.pathname);
      return true;
    }
    return Boolean(localStorage.getItem('cm-dashboard-token'));
  });

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    localStorage.setItem('cm-theme', dark ? 'dark' : 'light');
  }, [dark]);

  const exitSupportSession = () => {
    setAuthToken(null);
    setSupportActive(false);
    window.location.reload();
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
        <div className="side-foot">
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
          <div className="notice warn">
            <span>⚠</span>
            <span className="small"><b>{supportActive ? t('app.supportSession') : t('app.demoMode')}</b><br/>{supportActive ? t('app.readOnlyJwt') : t('app.devIdentity')}</span>
          </div>
          <div className="row2 side-user">
            <span className="avatar">A</span>
            <span><b className="side-name">{t('app.ownerName')}</b><span className="small">{t('app.demoShopName')}</span></span>
          </div>
        </div>
      </aside>
      <main className="content">
        {supportActive && (
          <div className="notice info" style={{ marginBottom: 14, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="small">{t('app.supportBanner')}</span>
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
      </main>
    </div>
  );
}
