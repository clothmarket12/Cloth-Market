// SYS3-WEB-003: crypto.randomUUID() only exists in secure contexts (HTTPS or
// localhost). A storefront served over plain HTTP from a non-localhost host
// would throw a TypeError on checkout mount (the idempotency key is minted in
// a useState initializer). Provide a single id generator that falls back to a
// getRandomValues-based v4 UUID (getRandomValues is available off secure
// contexts), so checkout never crashes on a non-secure origin.
export function randomId(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c && typeof c.randomUUID === 'function') {
    return c.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (c && typeof c.getRandomValues === 'function') {
    c.getRandomValues(bytes);
  } else {
    // No Web Crypto at all (defensive; effectively unreachable in browsers).
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  // RFC 4122 v4 layout: version nibble 4, variant nibble 10xx.
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0'));
  return (
    hex.slice(0, 4).join('') +
    '-' +
    hex.slice(4, 6).join('') +
    '-' +
    hex.slice(6, 8).join('') +
    '-' +
    hex.slice(8, 10).join('') +
    '-' +
    hex.slice(10, 16).join('')
  );
}
