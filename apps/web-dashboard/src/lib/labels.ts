// UX-012: display labels for raw API enums. The dashboard used to print
// lowercase internal codes ('storefront', 'cash', 'manager') inside the
// otherwise translated EN/UR UI. Every helper falls back to the raw value so
// a new server enum never renders as a missing-key string.

/** Minimal translate signature accepted by the label helpers. */
export type Translator = (key: string, vars?: Record<string, string | number>) => string;

const SOURCE_KEYS: Record<string, string> = {
  pos: 'source.pos',
  storefront: 'source.storefront',
  marketplace: 'source.marketplace'
};

const PAYMENT_KEYS: Record<string, string> = {
  cash: 'paymethod.cash',
  card: 'paymethod.card',
  jazzcash: 'paymethod.jazzcash',
  easypaisa: 'paymethod.easypaisa',
  cod: 'paymethod.cod'
};

const ROLE_KEYS: Record<string, string> = {
  owner: 'role.owner',
  manager: 'role.manager',
  staff: 'role.staff',
  admin: 'role.admin',
  customer: 'role.customer'
};

function label(t: Translator, keys: Record<string, string>, value: string | null | undefined): string {
  if (!value) return '';
  const key = keys[value];
  return key ? t(key) : value;
}

/** Order source: pos / storefront / marketplace. */
export function sourceLabel(t: Translator, value: string | null | undefined): string {
  return label(t, SOURCE_KEYS, value);
}

/** Payment method: cash / card / jazzcash / easypaisa / cod. */
export function paymentMethodLabel(t: Translator, value: string | null | undefined): string {
  return label(t, PAYMENT_KEYS, value);
}

/** Membership role: owner / manager / staff / admin / customer. */
export function roleLabel(t: Translator, value: string | null | undefined): string {
  return label(t, ROLE_KEYS, value);
}
