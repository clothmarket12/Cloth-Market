// SYS2-SF-003: the account OTP flow must authenticate against a real tenant.
// The old default shipped the dev tenant slug 'demo-shop' as the initial state,
// so a customer who submitted before choosing a shop (or while the shop list
// failed to load) requested an OTP for a suspended/wrong tenant.
//
// The slug now starts empty and is only accepted when it is one of the shops
// the API returned; a single shop is auto-selected. The remembered slug is
// reused only while it still exists in the live list.

export interface ShopOption {
  slug: string;
  shop_name: string;
}

/** Slugs are generated lowercase kebab-case (admin-shop.service.ts). */
export const TENANT_SLUG_PATTERN = /^[a-z0-9-]+$/;

export function isTenantSlug(value: string): boolean {
  return TENANT_SLUG_PATTERN.test(value.trim());
}

/**
 * Resolve the slug to keep after the shop list loads (or is remembered).
 * - No list yet: keep whatever is remembered (it was earned by a successful
 *   sign-in; the free-text fallback covers a failed list request).
 * - List present: keep `current` only when it is one of the shops; otherwise
 *   auto-select a sole shop, and force an explicit choice when several exist.
 */
export function resolveTenantSlug(current: string, shops: readonly ShopOption[]): string {
  const slug = current.trim();
  if (shops.length === 0) return slug;
  if (slug && shops.some((shop) => shop.slug === slug)) return slug;
  return shops.length === 1 ? shops[0].slug : '';
}
