# ClothMarket · Shop Dashboard (web-dashboard)

Shop-owner/staff dashboard (JWT + OTP sign-in, EN/UR with RTL) for POS,
catalog, orders, returns, customers, shipping, security and settings — with
owner/staff role gating and read-only admin support sessions. See
docs/SRS-ClothMarket.md (dash-* requirements).

## Run (dev)

    pnpm --filter @clothmarket/web-dashboard dev   # http://localhost:3003

## Environment (build-time, Vite)

| Variable | Default | Purpose |
| --- | --- | --- |
| VITE_API_URL | http://localhost:3000/api/v1 | API base for every dashboard request |

Set it for any non-local deployment (build with `pnpm build`, serve dist/
statically).

## URL contract

Tab state lives in the URL (`?tab=pos|catalog|customers|today|orders|shipping|returns|security|settings`);
the catalog low-stock drill-down from the Today screen lands on
`?tab=catalog&low=1`. See `src/lib/useTabRoute.ts`.

## Tests

    pnpm --filter @clothmarket/web-dashboard test   # vitest + jsdom
    pnpm --filter @clothmarket/web-dashboard lint   # oxlint
