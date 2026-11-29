/* oxlint-disable react/only-export-components */
import { ADMIN_TOKEN_KEY, ApiError, buildAdminHeaders, fetchWithRefresh } from './session';

// Shared JSON API helper (ARCH-008): every tab/handler issues admin requests
// through this one wrapper so refresh/401 semantics stay in a single place.
export async function api(path: string, method = 'GET', body?: unknown, token?: string): Promise<unknown> {
  // adm-03: only requests that carried the stored admin JWT may trigger a
  // refresh; /auth/* endpoints and explicit-token flows (TOTP enroll) never do.
  const usedStoredToken =
    token === undefined && Boolean(typeof window !== 'undefined' && localStorage.getItem(ADMIN_TOKEN_KEY));
  const res = await fetchWithRefresh(
    path,
    {
      method,
      headers: token
        ? { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }
        : buildAdminHeaders(),
      body: body === undefined ? undefined : JSON.stringify(body)
    },
    usedStoredToken && !path.startsWith('/auth/')
  );
  const json = await res.json();
  if (!res.ok) throw new ApiError(res.status, json);
  return json;
}

export { ApiError };
