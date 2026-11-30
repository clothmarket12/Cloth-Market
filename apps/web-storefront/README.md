# ClothMarket · Storefront (web-storefront)

Customer storefront (Next.js 16, App Router): server-rendered shop pages with
per-shop metadata (ISR revalidate 60s), a server-rendered home page
(cms-008, fetch-level revalidate 300), cart/checkout (COD), order tracking,
token-based returns and marketplace search. See docs/SRS-ClothMarket.md.

## Run (dev)

    pnpm --filter @clothmarket/web-storefront dev   # http://localhost:3001

This is a pnpm workspace package — run it from the repo root with
`pnpm --filter ...` (no npm/yarn/bun, no Vercel deploy needed).

## Environment (build-time, Next.js)

| Variable | Default | Purpose |
| --- | --- | --- |
| NEXT_PUBLIC_API_BASE | http://localhost:3000/api/v1 | API base baked into client and server bundles |
| NEXT_PUBLIC_SITE_URL | https://clothmarket.pk | Canonical site URL for robots.txt / sitemap.xml |
| NEXT_PUBLIC_S3_ENDPOINT | storage.clothmarket.pk | Image CDN host for product media |
| NEXT_PUBLIC_MEDIA_BASE_URL | (unset) | Optional local-media origin; when set, its host is added to the image-optimizer allowlist (the API origin is always allowed) |

## Rendering & caching

- `/s/[slug]` is a server component: first paint carries the shop's name,
  description and catalog, with ISR `revalidate = 60`.
- The home page (`/`) is server-rendered with fetch-level `revalidate = 300`.
- Checkout is a server-rendered shell; the cart and checkout steps hydrate on top.
- `pnpm --filter @clothmarket/web-storefront test:prerender` asserts the
  static/ISR page set stays prerendered (CI gate).

## Tests

    pnpm --filter @clothmarket/web-storefront test   # vitest (lib/ units)
    pnpm --filter @clothmarket/web-storefront lint   # tsc --noEmit
    pnpm --filter @clothmarket/web-storefront build  # next build
