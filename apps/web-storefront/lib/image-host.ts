// cms-017 (4.25): image-optimizer allowlist shared by next.config.ts (build)
// and CardImage (client bundle). NEXT_PUBLIC_S3_ENDPOINT is a hostname, not a
// secret. Mirrors the API's isSecureEndpoint rule (catalog.service.ts).
const raw = process.env.NEXT_PUBLIC_S3_ENDPOINT ?? 'storage.clothmarket.pk';

export const IMAGE_HOST = raw.replace(/^https?:\/\//, '').split(':')[0];
export const IMAGE_PROTOCOL =
  raw.startsWith('https://') || !raw.includes('localhost')
    ? ('https' as const)
    : ('http' as const);

export interface OptimizableOrigin {
  protocol: 'http' | 'https';
  hostname: string;
}

function parseOrigin(value: string | undefined): OptimizableOrigin | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return {
      protocol: url.protocol === 'http:' ? 'http' : 'https',
      hostname: url.hostname
    };
  } catch {
    return null;
  }
}

// SYS-PERF-010: when local media is enabled the API serves uploads from its
// own origin (PUBLIC_MEDIA_BASE_URL or the request host), not the S3/CDN host.
// Those URLs must also pass the optimizer or CardImage falls back to the
// unoptimized original. The API origin is already known to the storefront via
// NEXT_PUBLIC_API_BASE; NEXT_PUBLIC_MEDIA_BASE_URL covers a separate media host.
const extraOrigins = [
  parseOrigin(process.env.NEXT_PUBLIC_MEDIA_BASE_URL),
  parseOrigin(process.env.NEXT_PUBLIC_API_BASE ?? 'http://localhost:3000/api/v1')
].filter((o): o is OptimizableOrigin => o !== null);

const originKey = (o: OptimizableOrigin) => `${o.protocol}://${o.hostname}`;

const allOrigins: OptimizableOrigin[] = [
  { protocol: IMAGE_PROTOCOL, hostname: IMAGE_HOST },
  { protocol: 'http', hostname: 'localhost' },
  ...extraOrigins
];

/** Remote patterns for next.config images.remotePatterns (SYS-PERF-010). */
export const OPTIMIZABLE_IMAGE_ORIGINS: OptimizableOrigin[] = allOrigins.filter(
  (o, i, all) => all.findIndex((x) => originKey(x) === originKey(o)) === i
);

const OPTIMIZABLE_IMAGE_HOSTS = Array.from(
  new Set(OPTIMIZABLE_IMAGE_ORIGINS.map((o) => o.hostname))
);

/** True when the URL's host can go through the Next image optimizer. */
export function isOptimizableImageUrl(url: string): boolean {
  try {
    return OPTIMIZABLE_IMAGE_HOSTS.includes(new URL(url).hostname);
  } catch {
    return false;
  }
}

/**
 * AUD-C1-026: true only for an absolute http(s) URL. Social crawlers fetch
 * og:image themselves and do not resolve relative paths against metadataBase,
 * so relative merchant URLs must be rejected rather than emitted.
 */
export function isAbsoluteHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}
