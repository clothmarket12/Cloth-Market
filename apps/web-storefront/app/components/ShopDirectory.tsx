'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { API_BASE } from '@/lib/api';

interface Shop {
  slug: string;
  shop_name: string;
  city: string | null;
  product_count: string;
}

export default function ShopDirectory() {
  const [shops, setShops] = useState<Shop[]>([]);

  useEffect(() => {
    fetch(API_BASE + '/marketplace/shops')
      .then((r) => r.json())
      .then(setShops)
      .catch(() => {});
  }, []);

  if (shops.length === 0) return null;

  return (
    <section>
      <div className="section-head">
        <h2>Shops on ClothMarket</h2>
      </div>
      <div className="grid">
        {shops.map((s) => (
          <div className="card" key={s.slug}>
            <span
              style={{
                width: 46,
                height: 46,
                borderRadius: 14,
                display: 'grid',
                placeItems: 'center',
                color: '#fff',
                fontFamily: 'var(--font-display)',
                fontWeight: 800,
                fontSize: 19,
                background: 'linear-gradient(135deg, var(--primary), #17a596)'
              }}
            >
              {(s.shop_name[0] ?? 'S').toUpperCase()}
            </span>
            <h3>{s.shop_name}</h3>
            <span className="muted">
              {s.city ? s.city + ' · ' : ''}{s.product_count} items
            </span>
            <Link className="btn" href={'/s/' + s.slug}>
              Browse shop
            </Link>
          </div>
        ))}
      </div>
    </section>
  );
}
