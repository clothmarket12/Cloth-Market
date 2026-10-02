import { useEffect, useState } from 'react';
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

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    localStorage.setItem('cm-theme', dark ? 'dark' : 'light');
  }, [dark]);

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
            <span className="small"><b>Demo mode</b><br/>Dev identity headers enabled</span>
          </div>
          <div className="row2 side-user">
            <span className="avatar">A</span>
            <span><b className="side-name">Ayesha Owner</b><span className="small">Demo Clothing Store</span></span>
          </div>
        </div>
      </aside>
      <main className="content">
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
