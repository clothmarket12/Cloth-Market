import Link from 'next/link';
import { Suspense } from 'react';
import AccountForm from './AccountForm';

export default function AccountPage() {
  return (
    <main className="container">
      <header className="header">
        <span className="brand"><span className="mark">C</span> ClothMarket</span>
        <nav className="links">
          <Link href="/">Shops</Link>
          <Link href="/track">Track order</Link>
        </nav>
      </header>
      <Suspense fallback={<p>Loading…</p>}>
        <AccountForm />
      </Suspense>
    </main>
  );
}
