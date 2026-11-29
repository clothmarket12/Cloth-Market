// Global fallback for paths that never match a [locale] (or errors above the
// [locale] layout). Next's builtin global-not-found shell provides the
// <html>/<head>/<body> plus the automatic robots noindex; this component only
// renders the body content (English-only, no globals.css above [locale]).
import Link from 'next/link';

export default function RootNotFound() {
  return (
    <main
      style={{
        textAlign: 'center',
        paddingTop: 64,
        paddingInline: 24,
        fontFamily: 'system-ui, -apple-system, sans-serif'
      }}
    >
      <h1>Page not found</h1>
      <p>The shop or page you requested could not be found.</p>
      <div style={{ display: 'flex', gap: 12, justifyContent: 'center', marginTop: 18 }}>
        <Link
          href="/"
          style={{
            padding: '10px 16px',
            background: '#c73e57',
            color: '#fff',
            borderRadius: 8,
            textDecoration: 'none'
          }}
        >
          Browse shops
        </Link>
        <Link
          href="/track"
          style={{
            padding: '10px 16px',
            border: '1px solid #ccc',
            borderRadius: 8,
            textDecoration: 'none',
            color: 'inherit'
          }}
        >
          Track an order
        </Link>
      </div>
    </main>
  );
}
