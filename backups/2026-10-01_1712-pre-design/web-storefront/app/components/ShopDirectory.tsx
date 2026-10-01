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
    <section style={{ marginTop: 32 }}>
      <h2>Shops on ClothMarket</h2>
      <div className="grid">
        {shops.map((s) => (
          <div className="card" key={s.slug}>
            <h3>{s.shop_name}</h3>
            <span className="muted">
              {s.city ?? '—'} · {s.product_count} items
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
