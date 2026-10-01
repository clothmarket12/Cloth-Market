import { useState } from 'react';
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

  return (
    <div className="page">
      <header className="top">
        <span className="brand">ClothMarket · Shop</span>
        <nav className="tabs">
          <button className={'tab' + (tab === 'pos' ? ' active' : '')} onClick={() => setTab('pos')}>POS</button>
          <button className={'tab' + (tab === 'catalog' ? ' active' : '')} onClick={() => setTab('catalog')}>Catalog</button>
          <button className={'tab' + (tab === 'customers' ? ' active' : '')} onClick={() => setTab('customers')}>Customers</button>
          <button className={'tab' + (tab === 'today' ? ' active' : '')} onClick={() => setTab('today')}>Today</button>
          <button className={'tab' + (tab === 'orders' ? ' active' : '')} onClick={() => setTab('orders')}>Orders</button>
          <button className={'tab' + (tab === 'shipping' ? ' active' : '')} onClick={() => setTab('shipping')}>Shipping</button>
          <button className={'tab' + (tab === 'returns' ? ' active' : '')} onClick={() => setTab('returns')}>Returns</button>
          <button className={'tab' + (tab === 'security' ? ' active' : '')} onClick={() => setTab('security')}>Security</button>
        </nav>
      </header>
      {tab === 'pos' && <PosScreen />}
      {tab === 'catalog' && <CatalogScreen />}
      {tab === 'customers' && <CustomersScreen />}
      {tab === 'today' && <TodayScreen />}
      {tab === 'orders' && <OrdersScreen />}
      {tab === 'shipping' && <ShippingScreen />}
      {tab === 'returns' && <ReturnsScreen />}
      {tab === 'security' && <SecurityScreen />}
    </div>
  );
}
