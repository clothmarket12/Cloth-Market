import { ImageResponse } from 'next/og';
import { serverFetchShop } from '@/lib/server-catalog';

export const alt = 'Shop';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

// cms-006: per-shop social card (shop name + city). Uses the default
// ImageResponse font — it has no Urdu glyph coverage, but shop names are
// usually Latin; a custom font is deferred to avoid gold-plating.
export default async function Image({
  params
}: {
  params: Promise<{ locale: string; slug: string }>;
}) {
  const { slug } = await params;
  const res = await serverFetchShop(String(slug));
  const shopName = res.status === 'ok' ? res.shop.name : 'Shop';
  const city = res.status === 'ok' && res.shop.city ? res.shop.city : '';
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'linear-gradient(135deg, #0e6f66, #1d8f84)',
          color: '#fff',
          fontFamily: 'sans-serif',
          textAlign: 'center',
          padding: 60
        }}
      >
        <div style={{ fontSize: 40, opacity: 0.85 }}>ClothMarket</div>
        <div style={{ fontSize: 72, fontWeight: 800, marginTop: 24 }}>{shopName}</div>
        {city ? <div style={{ fontSize: 36, marginTop: 16, opacity: 0.9 }}>{city}</div> : null}
      </div>
    ),
    { ...size }
  );
}
