// ARCH-008 (6.1): shared admin helpers extracted from admin.service.ts so the
// split service files can share them without a dependency cycle.

/** Resolves an actor label to a platform user id (UUID passthrough / seeded admin). */
export function resolveAdminActorId(actor: string): string | null {
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(actor)) return actor;
  // Dev-admin identities ('admin-1') map to the seeded platform admin user.
  if (actor.startsWith('admin')) return '00000000-0000-4000-8000-000000000001';
  return null;
}
