# Wireframes — ClothMarket Key Screens

Low-fidelity wireframes for the screens that carry the product (POS hero flows first). Each screen lists its elements, behaviors, and the SRS requirements it realizes. Device reference: phone 360×800 dp; POS tablet variant noted where relevant. Urdu (RTL): all screens mirror horizontally when Urdu is active; numbers and prices stay LTR.

---

## W1 · Mobile POS — Scan & Sell (hero screen)

Realizes: FR-POS-001/002/004, FR-BAR-001/002, NFR-001, NFR-026.

    ┌──────────────────────────────────┐
    │ [Shop logo]  Scan & Sell    [⚙] │  ← 1
    │ Today: Rs 84,500  ● 7 sales     │  ← 2
    ├──────────────────────────────────┤
    │  ┌────────────────────────────┐  │
    │  │        ╔══════════╗        │  │
    │  │        ║ ████████ ║        │  │  ← 3 viewfinder + torch [🔦]
    │  │        ║ ████████ ║        │  │
    │  │        ╚══════════╝        │  │
    │  │  Point camera at barcode   │  │
    │  └────────────────────────────┘  │
    │  ┌─────────────────────────────┐ │
    │  │ Embroidered Kameez · M      │ │  ← 4 cart line
    │  │ Rs 2,500      − 2 +    [✕]  │ │
    │  │ Embroidered Kameez · L      │ │
    │  │ Rs 2,500      − 1 +    [✕]  │ │
    │  └─────────────────────────────┘ │
    │  Subtotal            Rs 7,500    │
    │  Discount −10%  −Rs 750  (PIN)   │  ← 5 PIN badge on discount
    ├──────────────────────────────────┤
    │ 👤 +92 300 1234567      [Hold]   │  ← 6 customer · 7 hold
    │ [ Total Rs 6,750  →  Charge ]    │  ← 8 CTA
    └──────────────────────────────────┘

1. Header — shop identity + settings. 2. Live shift summary. 3. Camera viewfinder, always on in scan-first mode; torch button. 4. Cart lines with steppers; swipe to remove. 5. Discount row; a padlock icon means the discount exceeded the threshold and required PIN. 6. Customer attach by phone (quick-create). 7. Hold → parked carts tray. 8. Charge CTA opens W2.

**Behaviors:** scan → item lands in cart in < 1 s with a toast + haptic (NFR-001); unknown code → bottom sheet "Create product from this code?" (FR-BAR-002); stock shortfall → inline red banner, no silent block (FR-POS, BR-05).

---

## W2 · Mobile POS — Payment & Receipt

Realizes: FR-POS-003/005/007, FR-INV-002/005, BR-04/10.

    ┌──────────────────────────────────┐
    │ ← Back          Payment          │
    │          Total  Rs 6,750         │
    │ ┌──────────────────────────────┐ │
    │ │ ◉ Cash   ○ Card  ○ JazzCash  │ │  ← 1 method picker
    │ │ ○ Easypaisa      [+ Split]   │ │  ← 2 split payment
    │ │                              │ │
    │ │ Cash received  [ 7000 ]      │ │  ← 3 received field
    │ │ Quick: 7k  7.5k  10k   Exact │ │  ← 4 quick chips
    │ │ Change due     Rs 250        │ │
    │ └──────────────────────────────┘ │
    │ ── Split ─────────────────────── │
    │ Cash Rs 4,000  +  Card Rs 2,750  │
    ├──────────────────────────────────┤
    │  [ ✓ Complete sale ]             │
    │  ▸ Receipt: Print · WhatsApp ·   │  ← 5 share row (post-sale)
    │    SMS · Email                   │
    └──────────────────────────────────┘

1. Method picker with large targets; card/wallet methods open the gateway sheet. 2. Split adds a second payment row; the outstanding amount must reach zero (BR-04). 3. Cash received with change calculator. 4. Quick amount chips for note denomination. 5. After completion: receipt printing (Bluetooth) and sharing options; WhatsApp is the default share (Pakistan-first, FR-INV-002).

**Behaviors:** complete → atomic stock + invoice + receipt (FR-POS-005); refunds/payment reversal from here require the X-Pos-Elevation PIN (BR-10); staff can pull the Z-report from the overflow menu (FR-POS-007).

---

## W3 · Mobile — Product Detail & Label Printing

Realizes: FR-CAT-002/003, FR-BAR-003/005/006.

    ┌──────────────────────────────────┐
    │ ← Back   Embroidered Kameez   ✎ │
    │ ┌──────────────────────────────┐ │
    │ │       [ product image ]      │ │  ← 1 image gallery (≤ 8)
    │ └──────────────────────────────┘ │
    │ Variants  size × color          │
    │ ┌──────────────────────────────┐ │
    │ │        M     L     XL        │ │  ← 2 variant matrix
    │ │ Red   12  ·  5  ·  0 ⚠       │ │
    │ │ Blue   0 ⚠ ·  8  ·  3        │ │
    │ └──────────────────────────────┘ │
    │ SKU KAM-M-RED · Rs 2,500        │
    │ ┌──────────────────────────────┐ │
    │ │ ██▆▆█▆██▆▆█▆█  (barcode)     │ │  ← 3 barcode preview
    │ │ KAM-M-RED   Rs 2,500         │ │
    │ └──────────────────────────────┘ │
    │ [ Print labels ]  copies [5]  ▾ │  ← 4 print action
    │    template: 40×25 · 30×20 · A4 │
    │ [ ± Adjust stock ] [ More ⋮ ]   │
    └──────────────────────────────────┘

1. Gallery with camera capture. 2. Variant matrix with stock chips; ⚠ = low/zero stock (FR-CAT-005). 3. Live label preview (Code 128, BR-07). 4. Print to paired Bluetooth printer or PDF; copies and template selector (FR-BAR-003/005).

---

## W4 · Shop Dashboard (web) — Today

Realizes: FR-RPT-001, FR-CAT-005, FR-SUB-003.

    ┌────────────────────────────────────────────────────────────┐
    │ [Shop] Dashboard  Inventory  POS  Orders  Customers  Reports│  ← 1 nav
    │ Trial: 9 days left  → Upgrade            [EN|اردو]  [👤]   │  ← 2 trial banner
    ├────────────────────────────────────────────────────────────┤
    │ ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌──────────┐       │
    │ │Sales today│ │ Orders   │ │ Avg order│ │Low stock │       │  ← 3 KPI cards
    │ │Rs 84,500 ▲│ │  7       │ │ Rs 12,071│ │  3 ⚠    │       │
    │ └──────────┘ └──────────┘ └──────────┘ └──────────┘       │
    │ ┌───────────────────────────┐ ┌──────────────────────────┐ │
    │ │ Sales (7 days)  ▂▄▃▆▅▇    │ │ Low stock               │ │  ← 4 chart
    │ │                           │ │ · Kameez L Red (2 left) │ │  ← 5 low-stock list
    │ │                           │ │ · Dupatta M (1 left)    │ │
    │ └───────────────────────────┘ └──────────────────────────┘ │
    │ Recent orders                  [ New sale ] [ + Product ]  │  ← 6 quick actions
    │ # ORD-123 · Rs 6,750 · Paid ✓ · Delivered                  │
    │ # ORD-122 · Rs 3,200 · COD · Shipped                       │
    └────────────────────────────────────────────────────────────┘

1. Main navigation (all modules). 2. Trial/subscription banner with countdown (FR-SUB-003). 3. KPI cards. 4. 7-day sales chart. 5. Low-stock list linking to the variant. 6. Quick actions: New sale (web POS), Add product.

---

## W5 · Customer Storefront — Product & Checkout

Realizes: FR-STF-001…006, FR-SHP-001.

    ┌──────────────────────────────────┐
    │ 🔍 Search…        [Shop banner]  │
    │ Men · Women · Unstitched · Kids  │  ← 1 categories
    │ ┌──────────────────────────────┐ │
    │ │      [ product image ]       │ │
    │ └──────────────────────────────┘ │
    │ Embroidered Kameez  Rs 2,500     │
    │ Size: M L XL      Color: ● ● ●   │  ← 2 variant picker
    │ In stock · Delivery: Lahore 1–2d │  ← 3 delivery estimate
    │ [ + Add to cart ]                │  ← 4 sticky CTA
    ├──────────────────────────────────┤
    │ Cart (2) · Subtotal Rs 4,900     │
    │ ┌ Checkout ────────────────────┐ │
    │ │ Name  [________]  Phone [___]│ │  ← 5 guest checkout
    │ │ Address [______________]     │ │
    │ │ Zone: [ Lahore · Rs 200 ▾ ]  │ │  ← 6 zone & charge
    │ │ Payment: ● COD  ○ Prepaid    │ │
    │ │ Total Rs 5,100               │ │
    │ │ [ Place order ]              │ │
    │ └──────────────────────────────┘ │
    └──────────────────────────────────┘

1. Category tabs + shop identity. 2. Size/color picker drives stock. 3. Per-zone delivery estimate (FR-SHP-001). 4. Sticky add-to-cart. 5. Guest checkout with just name + phone + address (Pakistan-first). 6. Zone dropdown computes the charge; COD default, prepaid opens the gateway (FR-STF-004).

**Post-checkout:** success screen with order number, "Track order" link, and WhatsApp contact (FR-STF-005).

---

## W6 · Admin Panel — Shop Support View

Realizes: FR-ADM-001/002/005, BR-03.

    ┌────────────────────────────────────────────────────────────┐
    │ Admin · Shops · Users · Disputes · Moderation · Settings   │
    │ Shop: Kashmir Embroidery (Lahore)   Status: ● Active      │  ← 1 shop identity
    │ ⚠ Support session — reason: "order dispute ORD-987" · 12:04│  ← 2 audit banner
    │ [Overview][Products][Orders][Invoices][Customers][Settings]│
    │ ┌──────────────────────┐ ┌───────────────────────────────┐ │
    │ │ Plan: Growth · monthly│ │ Dispute #D-44 · ORD-987       │ │
    │ │ Since: Jan 2025       │ │ Customer claims wrong size    │ │
    │ │ MRR contribution Rs 3k│ │ [Refund] [Cancel] [Rule shop] │ │  ← 3 actions
    │ └──────────────────────┘ └───────────────────────────────┘ │
    │ Recent orders: ORD-987 · Rs 6,750 · COD · Shipped          │
    │ Audit trail: 12:04 admin@ support-session (reason logged) │  ← 4 live audit
    └────────────────────────────────────────────────────────────┘

1. Shop identity + status pills. 2. Persistent banner showing the active support session and its logged reason (BR-03). 3. Dispute panel with resolution actions (FR-ADM-005). 4. Inline audit trail so admin actions on tenant data are visibly recorded (FR-ADM-008).

---

## Design Notes (apply to all screens)

- **Urdu RTL:** layout mirrors; prices/numbers/phone stay LTR; font stack supports Nastaliq/Naskh fallback (FR-LOC-001).
- **POS tablet variant:** W1/W2 side-by-side (cart left, scan/pay right) on ≥ 900 dp width (FR-APP-006).
- **Touch targets:** ≥ 48 dp; payment methods are full-width rows (NFR-026).
- **Connectivity:** every action has a visible retry on failure; P2 adds the offline badge and queue count (BR-15).
- **Print:** thermal 80 mm for receipts (W2), 40×25/30×20 mm labels (W3); A4 PDF always available (SRS §5.2).
