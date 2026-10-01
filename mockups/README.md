# ClothMarket — UI/UX Redesign Mockups

A complete, standalone mockup set for the ClothMarket redesign. Every file is plain HTML + one shared
stylesheet — open any file directly in a browser (or serve this folder). Nothing here is wired into the
real apps; it is the design contract to implement against.

## Quick start

- `mockups/index.html` — gallery that links to everything below
- `mockups/assets/design-tokens.css` — the entire design system (tokens + shared components)

## Pages

| File | What it shows |
| --- | --- |
| `storefront-home.html` | Home: hero search, category chips, banner bento, featured shops, trending grid, trust badges |
| `storefront-shop.html` | Shop: hero + stats, filter sidebar (category/size/price), product grid, sticky cart |
| `storefront-checkout.html` | Checkout: 3-step indicator, delivery form, zone shipping, COD/card options, summary, success state |
| `storefront-track.html` | Order tracking timeline (done/now), items, inline return request |
| `storefront-account.html` | Account: OTP sign-in, orders with status badges, returns, addresses |
| `dashboard-overview.html` | Shop dashboard: KPI cards, quick actions, low-stock alerts, week chart, returns queue |
| `dashboard-pos.html` | POS: barcode search, product hits, cart, discount + PIN rule, cash pad, charge |
| `dashboard-catalog.html` | Catalog: product cards, variant table, stock adjust steppers, create-product form |
| `mobile-pos.html` | Flutter app mockup in a phone frame: scan, product cards, sticky cart, cash/charge |
| `admin-console.html` | Platform admin (web-admin): shop approvals, plan catalogue + subscriptions, API keys, gateway mode, audit log — 5 switchable views in one app |

## Design direction

Based on the **Marketplace (P2P)** product profile — *Vibrant & block-based + Flat Design*,
*Micro-interactions + Bento Box Grid* — with the **Fashion Forward** type pairing.

### Palette

| Token | Value | Role |
| --- | --- | --- |
| `--bg` | `#f6f4ef` | Warm sand page background |
| `--surface` | `#fffdf9` | Cream cards / topbars |
| `--surface-2` | `#efece4` | Raised fills, hovers, chips |
| `--ink` | `#161f2b` | Text + dark surfaces (sidebar, footer) |
| `--ink-2` | `#3c4757` | Secondary text |
| `--muted` | `#6b7280` | Meta text |
| `--line` | `#e5e1d6` | Borders, dividers |
| `--primary` | `#0e6f66` | Teal — actions, brand |
| `--primary-strong` | `#0a5952` | Hover / focus |
| `--accent` | `#e8a33d` | Marigold — highlights, urgency dots |
| `--rose` | `#e2556e` | Fashion accent, sale tags |
| `--success` | `#1f9d55` | Paid / delivered / approved |
| `--danger` | `#d64545` | Errors / cancelled / rejected |
| `--warn` | `#c47f17` | Pending / low stock |
| `--info` | `#2f6fb2` | Shipped / in transit |

Status badges always carry a dot prefix: `ok` (green), `warn` (amber), `err` (red), `info` (blue),
`rose`, `neutral`.

### Typography

- **Outfit** (600–800) — display headings, brand, prices, KPI numbers
- **Manrope** (400–800) — body, labels, tables, forms
- Google Fonts, loaded via CDN in each mockup

### Shape, depth, motion

- Radii: 10 / 14 / 18 / 26 px (buttons 10, cards 18, hero blocks 26)
- Shadows: `sm` (subtle) / `md` (hover lift) / `lg` (floating, phone frame)
- Motion: 120–150 ms — hover lift on product cards, press-down on buttons, instant stepper feedback

## Component inventory (all in `design-tokens.css`)

Buttons (`btn`, `primary/dark/accent/ghost/danger`, `sm/lg`) · chips · status badges · cards · KPI ·
forms (`field`, `input`, `stepper`) · tables · product tiles + gradient placeholders · timeline ·
sidebar shell (`shell`, `sidebar`, `side-link`, `count`) · phone frame (`stage`, `phone`, `p-nav`) ·
notices · pill search · avatar · divider.

Product imagery in mockups uses **CSS gradient placeholders** (teal/marigold/rose/blue per category) —
swap for real photos without layout changes.

## Mapping onto the real apps

- **`web-storefront` (Next.js)** — implement `index.css` equivalents of the tokens; topbar = home page
  header; checkout follows the 3-step pattern; track page uses `.timeline`.
- **`web-dashboard` (Vite)** — dark `--ink` sidebar shell with teal active links; KPI row + bento quick
  actions on overview; POS/catalog screens mirror the mockups.
- **`web-admin` (Vite)** — same token file, brand-agnostic admin chrome; mirror the Shops / Billing / Integrations / Audit views from `admin-console.html` (plan names: Free Trial, Starter Rs 3,000, Growth Rs 8,000, Pro Rs 20,000).
- **`mobile` (Flutter)** — translate tokens into a `ThemeData`: `primary = Color(0xFF0E6F66)`,
  scaffold background `0xFFF6F4EF`, rounded 10/18 radii, Outfit via `google_fonts` for headings,
  Manrope for body.

## Suggested rollout order

1. Tokens + fonts into all three web apps (pure CSS swap, biggest visual win).
2. Storefront home + shop restyle.
3. Checkout 3-step + success state.
4. Dashboard sidebar + KPI shell.
5. Track/account pages, then POS and catalog.
