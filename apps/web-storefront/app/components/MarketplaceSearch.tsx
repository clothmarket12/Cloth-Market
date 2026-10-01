'use client';

import Link from 'next/link';
import { useState } from 'react';
import { API_BASE, formatPaisa } from '@/lib/api';

interface Result {
  product_id: string;
  product_name: string;
  sku: string;
  price_paisa: number;
  shop_slug: string;
  shop_name: string;
  city: string | null;
  image: string | null;
}

export default function MarketplaceSearch() {
  const [q, setQ] = useState('');
  const [city, setCity] = useState('');
  const [results, setResults] = useState<Result[]>([]);
  const [searched, setSearched] = useState(false);
  const [busy, setBusy] = useState(false);

  const search = async () => {
    setBusy(true);
    try {
      // FR-MKT-003: city filter runs in SQL on the API (migration 014).
      const res = await fetch(
        API_BASE +
          '/marketplace/search?q=' +
          encodeURIComponent(q) +
          '&city=' +
          encodeURIComponent(city.trim())
      );
      setResults((await res.json()) as Result[]);
      setSearched(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="search-row">
        <input
          placeholder="Search all shops — e.g. kameez, SHL-M-WHT"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void search()}
        />
        <input
          placeholder="City (optional)"
          value={city}
          onChange={(e) => setCity(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void search()}
        />
        <button className="btn" disabled={busy} onClick={() => void search()}>
          Search
        </button>
      </div>
      {searched && (
        <div className="grid" style={{ marginTop: 16 }}>
          {results.length === 0 && <p className="muted">No items found across shops.</p>}
          {results.map((r) => (
            // Results are per variant (one row per SKU), so the key must be
            // unique across variants of the same product.
            <div className="card" key={r.product_id + '-' + r.sku}>
              {r.image ? (
                <img className="card-img" src={r.image} alt={r.product_name} />
              ) : (
                <div className="ph">{r.sku}</div>
              )}
              <h3>{r.product_name}</h3>
              <span className="price">{formatPaisa(r.price_paisa)}</span>
              <span className="muted">
                {r.sku} · {r.shop_name}
                {r.city ? ' · ' + r.city : ''}
              </span>
              {/* FR-MKT-003: deep link to the product on the source shop. */}
              <Link className="btn" href={'/s/' + r.shop_slug + '?product=' + r.product_id}>
                View on {r.shop_name}
              </Link>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
