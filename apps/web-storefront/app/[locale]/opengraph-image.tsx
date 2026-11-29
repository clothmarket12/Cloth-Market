import { ImageResponse } from 'next/og';

export const alt = 'ClothMarket — Pakistan neighbourhood fashion & boutiques online';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

// cms-006: site social card. Latin-only on purpose — ImageResponse's default
// font has no Urdu glyph coverage, so an Urdu tagline here would render as
// tofu. The page-level <title>/description (from the [locale] layout) are the
// localized signals; this card is the shared brand image.
export default function Image() {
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
          background: 'linear-gradient(135deg, #1c1c28, #c73e57)',
          color: '#fff',
          fontFamily: 'sans-serif',
          textAlign: 'center',
          padding: 60
        }}
      >
        <div style={{ fontSize: 96, fontWeight: 800, letterSpacing: -2 }}>ClothMarket</div>
        <div style={{ fontSize: 34, marginTop: 20, opacity: 0.92 }}>
          Pakistan&apos;s neighbourhood fashion, online
        </div>
      </div>
    ),
    { ...size }
  );
}
