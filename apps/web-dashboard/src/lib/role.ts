// dash-15: client-side role context for owner-only gating. The access JWT
// already carries the role and scoped claims signed at login
// (auth.controller payload.role); the server re-validates them per request
// (tenant.middleware synchronizes ctx.role with role_assignments), so this
// is a UI-hiding aid only — never an access-control boundary. OwnerGuard
// semantics: owner/admin pass; scoped support sessions are read-only.
// NOTE: real support tokens are signed with role 'owner' + scoped: true
// (admin.service openSupportSession) — not role 'admin'.
import { decodeJwtPayload, getSupportToken } from './api';
import { safeStorageGet } from './safeStorage';

export interface SessionRoleInfo {
  /** Raw role claim ('owner' | 'manager' | 'staff' | 'admin' | null). */
  role: string | null;
  /** True when the token is a read-only support session (scoped claim). */
  scoped: boolean;
  /** OwnerGuard-equivalent visibility: owner or platform admin. */
  isOwner: boolean;
  /** Mutations allowed: owner/admin and not a scoped support session. */
  canMutate: boolean;
}

/** adm-06: the support token lives in module memory (never localStorage) —
 *  role reads must prefer it, or a support session would render the stored
 *  OWNER token's mutation controls and never show the read-only banner. */
function activeToken(): string | null {
  // AUD-C3-027: guarded read (blocked storage must not crash the boot render).
  return getSupportToken() ?? safeStorageGet('cm-dashboard-token');
}

export function getSessionRole(): SessionRoleInfo {
  if (typeof window === 'undefined') {
    return { role: null, scoped: false, isOwner: false, canMutate: false };
  }
  const token = activeToken();
  const payload = token ? decodeJwtPayload(token) : null;
  const role = payload && typeof payload.role === 'string' ? payload.role : null;
  const scoped = payload?.scoped === true;
  const isOwner = role === 'owner' || role === 'admin';
  return { role, scoped, isOwner, canMutate: isOwner && !scoped };
}

export function getSessionUserId(): string | null {
  if (typeof window === 'undefined') return null;
  const token = activeToken();
  const payload = token ? decodeJwtPayload(token) : null;
  return payload && typeof payload.sub === 'string' ? payload.sub : null;
}
