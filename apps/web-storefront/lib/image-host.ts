// cms-017 (4.25): image-optimizer allowlist shared by next.config.ts (build)
// and CardImage (client bundle). NEXT_PUBLIC_S3_ENDPOINT is a hostname, not a
// secret. Mirrors the API's isSecureEndpoint rule (catalog.service.ts).
const raw = process.env.NEXT_PUBLIC_S3_ENDPOINT ?? 'storage.clothmarket.pk';

export const IMAGE_HOST = raw.replace(/^https?:\/\//, '').split(':')[0];
export const IMAGE_PROTOCOL =
  raw.startsWith('https://') || !raw.includes('localhost')
    ? ('https' as const)
    : ('http' as const);

const OPTIMIZABLE_IMAGE_HOSTS = [IMAGE_HOST, 'localhost'];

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
