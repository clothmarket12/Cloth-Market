export interface CartLine {
  variantId: string;
  sku: string;
  name: string;
  size?: string;
  color?: string;
  qty: number;
  unitPricePaisa: number;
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
  localStorage.setItem(cacheKey(slug), JSON.stringify(lines));
}

export function addToCart(line: CartLine, slug = ''): void {
  const cart = loadCart(slug);
  const found = cart.find((l) => l.variantId === line.variantId);
  if (found) found.qty += line.qty;
  else cart.push(line);
  saveCart(cart, slug);
}

export function clearCart(slug = ''): void {
  localStorage.removeItem(cacheKey(slug));
}
