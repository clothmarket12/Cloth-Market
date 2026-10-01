import Link from 'next/link';
import { Suspense } from 'react';
import TrackForm from './TrackForm';

export default function TrackPage() {
  return (
    <main className="container">
      <header className="header">
        <span className="brand">ClothMarket</span>
        <nav className="links">
          <Link href="/">Home</Link>
          <Link href="/account">Account</Link>
        </nav>
      </header>
      <Suspense fallback={<p>Loading…</p>}>
        <TrackForm />
      </Suspense>
    </main>
  );
}
