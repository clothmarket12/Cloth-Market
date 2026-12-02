// AUD-C3-027: guarded localStorage access. Browsers may throw SecurityError on
// ANY localStorage call (Chrome "block all cookies", strict privacy/enterprise
// policies). Boot-path reads must never be able to crash first paint, so these
// helpers degrade to null / a no-op instead of throwing (SSR-safe too).

/** Read a stored string, or null when storage is unavailable or the key is absent. */
export function safeStorageGet(key: string): string | null {
  try {
    if (typeof window === 'undefined') return null;
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Persist a value; a blocked store silently keeps the value in-memory only. */
export function safeStorageSet(key: string, value: string): void {
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(key, value);
  } catch {
    // Storage unavailable (private mode / blocked) — value applies this session.
  }
}

/** Remove a key; a blocked store has nothing to clear. */
export function safeStorageRemove(key: string): void {
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.removeItem(key);
  } catch {
    // Storage unavailable — nothing to clear.
  }
}

// SYS4-SEC-004: the long-lived refresh token is the highest-value theft target
// on these surfaces, so it is kept OUT of persistent localStorage and stored in
// sessionStorage instead — it dies with the tab instead of surviving browser
// restarts. These helpers are the guarded sessionStorage equivalents of the
// localStorage helpers above (same SecurityError/SSR degradation).

/** Read a session-scoped string, or null when storage is unavailable or the key is absent. */
export function safeSessionStorageGet(key: string): string | null {
  try {
    if (typeof window === 'undefined') return null;
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Persist a session-scoped value; a blocked store silently keeps it in-memory only. */
export function safeSessionStorageSet(key: string, value: string): void {
  try {
    if (typeof window === 'undefined') return;
    window.sessionStorage.setItem(key, value);
  } catch {
    // Storage unavailable (private mode / blocked) — value applies this session.
  }
}

/** Remove a session-scoped key; a blocked store has nothing to clear. */
export function safeSessionStorageRemove(key: string): void {
  try {
    if (typeof window === 'undefined') return;
    window.sessionStorage.removeItem(key);
  } catch {
    // Storage unavailable — nothing to clear.
  }
}
