'use client';

import Link from 'next/link';

export default function GlobalError({
  error,
  reset
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main className="container" style={{ textAlign: 'center', paddingTop: 64 }}>
      <h1>Something went wrong</h1>
      <p className="muted">{error.message || 'An unexpected error occurred while loading this page.'}</p>
      <div className="row" style={{ justifyContent: 'center', marginTop: 18 }}>
        <button type="button" className="btn" onClick={() => reset()}>
          Try again
        </button>
        <Link className="btn ghost" href="/">
          Back to shops
        </Link>
      </div>
    </main>
  );
}
