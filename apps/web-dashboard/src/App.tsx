import { useEffect, useState } from 'react';
import { setAuthToken } from './lib/api';
import CatalogScreen from './screens/CatalogScreen';
import CustomersScreen from './screens/CustomersScreen';
import OrdersScreen from './screens/OrdersScreen';
import PosScreen from './screens/PosScreen';
import ReturnsScreen from './screens/ReturnsScreen';
import SecurityScreen from './screens/SecurityScreen';
import ShippingScreen from './screens/ShippingScreen';
import TodayScreen from './screens/TodayScreen';

export default function App() {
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
        <div className="sbrand"><span className="mark">C</span> ClothMarket · Shop</div>
        <button className={'side-link' + (tab === 'today' ? ' active' : '')} onClick={() => setTab('today')}>⌂ Today</button>
        <button className={'side-link' + (tab === 'pos' ? ' active' : '')} onClick={() => setTab('pos')}>＋ Point of sale</button>
        <button className={'side-link' + (tab === 'catalog' ? ' active' : '')} onClick={() => setTab('catalog')}>▦ Catalog</button>
        <button className={'side-link' + (tab === 'orders' ? ' active' : '')} onClick={() => setTab('orders')}>▤ Orders</button>
        <button className={'side-link' + (tab === 'returns' ? ' active' : '')} onClick={() => setTab('returns')}>↩ Returns</button>
        <button className={'side-link' + (tab === 'customers' ? ' active' : '')} onClick={() => setTab('customers')}>👥 Customers</button>
        <button className={'side-link' + (tab === 'shipping' ? ' active' : '')} onClick={() => setTab('shipping')}>🚚 Shipping</button>
        <button className={'side-link' + (tab === 'security' ? ' active' : '')} onClick={() => setTab('security')}>⚙ Security</button>
        <div className="side-foot">
          <button className="side-link" onClick={() => setDark(!dark)}>
            {dark ? '☀️ Light mode' : '🌙 Dark mode'}
          </button>
          <div className="notice warn">
            <span>⚠</span>
            <span className="small"><b>{supportActive ? 'Support session' : 'Demo mode'}</b><br/>{supportActive ? 'Read-only JWT active' : 'Dev identity headers enabled'}</span>
          </div>
          <div className="row2 side-user">
            <span className="avatar">A</span>
            <span><b className="side-name">Ayesha Owner</b><span className="small">Demo Clothing Store</span></span>
          </div>
        </div>
      </aside>
      <main className="content">
        {supportActive && (
          <div className="notice info" style={{ marginBottom: 14, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="small">🔒 Viewing shop via a read-only Support Session token (mutations are blocked).</span>
            <button className="btn small" onClick={exitSupportSession}>Exit support session</button>
          </div>
        )}
        {tab === 'pos' && <PosScreen />}
        {tab === 'catalog' && <CatalogScreen />}
        {tab === 'customers' && <CustomersScreen />}
        {tab === 'today' && <TodayScreen />}
        {tab === 'orders' && <OrdersScreen />}
        {tab === 'shipping' && <ShippingScreen />}
        {tab === 'returns' && <ReturnsScreen />}
        {tab === 'security' && <SecurityScreen />}
      </main>
    </div>
  );
}
