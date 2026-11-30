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
