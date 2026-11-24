import Link from 'next/link';

export default function NotFound() {
  return (
    <main className="container" style={{ textAlign: 'center', paddingTop: 64 }}>
      <h1>Page not found</h1>
      <p className="muted">The shop or page you requested could not be found.</p>
      <div className="row" style={{ justifyContent: 'center', marginTop: 18 }}>
        <Link className="btn" href="/">
          Browse shops
        </Link>
        <Link className="btn ghost" href="/track">
          Track an order
        </Link>
      </div>
    </main>
  );
}
