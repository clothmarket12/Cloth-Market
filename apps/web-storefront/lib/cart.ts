export interface CartLine {
  variantId: string;
  sku: string;
  name: string;
  size?: string;
  color?: string;
  qty: number;
  unitPricePaisa: number;
  taxClass?: string;
  maxStock?: number;
}

const KEY = 'clothmarket-cart';

// Cart is scoped per shop (slug) so items from different shops never mix (M-03).
const cacheKey = (slug: string) => KEY + ':' + (slug || 'default');

export function loadCart(slug = ''): CartLine[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(cacheKey(slug));
    return raw ? (JSON.parse(raw) as CartLine[]) : [];
  } catch {
    return [];
  }
}

export function saveCart(lines: CartLine[], slug = ''): void {
  // SSR-safe guard (parity with loadCart): cart writes only happen in the browser.
  if (typeof window === 'undefined') return;
  localStorage.setItem(cacheKey(slug), JSON.stringify(lines));
}

export function addToCart(line: CartLine, slug = ''): void {
  const cart = loadCart(slug);
  const found = cart.find((l) => l.variantId === line.variantId);
  if (found) {
    const cap = line.maxStock ?? found.maxStock;
    if (cap !== undefined) found.maxStock = cap;
    found.qty = cap !== undefined ? Math.min(cap, found.qty + line.qty) : found.qty + line.qty;
  } else {
    cart.push(
      line.maxStock !== undefined ? { ...line, qty: Math.min(line.maxStock, line.qty) } : line
    );
  }
  saveCart(cart, slug);
}

export function updateCartQty(variantId: string, qty: number, slug = ''): CartLine[] {
  const cart = loadCart(slug);
  const next = qty <= 0
    ? cart.filter((l) => l.variantId !== variantId)
    : cart.map((l) => {
        if (l.variantId !== variantId) return l;
        const capped = l.maxStock !== undefined ? Math.min(l.maxStock, qty) : qty;
        return { ...l, qty: capped };
      });
  saveCart(next, slug);
  return next;
}

export function clearCart(slug = ''): void {
  localStorage.removeItem(cacheKey(slug));
}
