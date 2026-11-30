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

// AUD-C2-018: write paths mirror loadCart's defensive try/catch. Storage can
// be blocked, quota-exceeded, or disabled by policy; a write must never throw
// out of a click handler (or out of CheckoutClient.submit after the order was
// already created). Returns true when the write persisted, false otherwise.
export function saveCart(lines: CartLine[], slug = ''): boolean {
  // SSR-safe guard (parity with loadCart): cart writes only happen in the browser.
  if (typeof window === 'undefined') return false;
  try {
    localStorage.setItem(cacheKey(slug), JSON.stringify(lines));
    return true;
  } catch {
    return false;
  }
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

// AUD-C2-018: persistence is delegated to the guarded saveCart; the in-memory
// result is still returned so the caller can render the new cart immediately.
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

// AUD-C2-018: guarded removeItem (see saveCart). Returns true when the key was
// cleared (including the SSR no-op, where there is nothing to clear), false on
// a storage exception.
export function clearCart(slug = ''): boolean {
  if (typeof window === 'undefined') return true;
  try {
    localStorage.removeItem(cacheKey(slug));
    return true;
  } catch {
    return false;
  }
}
