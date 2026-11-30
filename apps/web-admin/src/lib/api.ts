/* oxlint-disable react/only-export-components */
import { ADMIN_TOKEN_KEY, ApiError, buildAdminHeaders, fetchWithRefresh } from './session';
import { safeStorageGet } from './safeStorage';

// Shared JSON API helper (ARCH-008): every tab/handler issues admin requests
// through this one wrapper so refresh/401 semantics stay in a single place.
export async function api(path: string, method = 'GET', body?: unknown, token?: string): Promise<unknown> {
  // adm-03: only requests that carried the stored admin JWT may trigger a
  // refresh; /auth/* endpoints and explicit-token flows (TOTP enroll) never do.
  // AUD-C3-027: guarded storage read (blocked storage means "no stored token").
  const usedStoredToken = token === undefined && Boolean(safeStorageGet(ADMIN_TOKEN_KEY));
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
  // AUD-C1-047: never call res.json() before checking res.ok — a gateway HTML
  // 502 (or any empty body) would throw a SyntaxError that masks the real
  // problem code/message. Read text first, parse only when non-empty, and let
  // ApiError carry whatever the body was (undefined for empty/non-JSON).
  const text = await res.text();
  let json: unknown;
  if (text !== '') {
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
  }
  if (!res.ok) throw new ApiError(res.status, json);
  return json;
}

export { ApiError };
// AUD-C1-040: shared integer-math money formatter, re-exported so money-
// rendering tabs import it alongside api() without an extra import line.
export { formatPaisa, formatPktDateTime } from '@clothmarket/shared';
export { toHundredths } from './decimal';
