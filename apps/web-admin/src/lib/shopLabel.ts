import type { Shop } from '../types';

/**
 * UX-019: outbox/ops rows carry only a tenant UUID. Resolve it against the
 * loaded shops list (listShops maps a shop's id to its tenant id) so an
 * operator sees the shop name/slug instead of an opaque id fragment.
 */
export function findShopByTenant(
  shops: readonly Shop[],
  tenantId: string | null | undefined
): Shop | undefined {
  if (!tenantId) return undefined;
  return shops.find((s) => s.id === tenantId || s.slug === tenantId);
}
