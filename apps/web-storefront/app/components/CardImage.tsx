import Image from 'next/image';
import { isOptimizableImageUrl } from '@/lib/image-host';

/**
 * Product image through the Next image pipeline (cms-017): fill + sizes
 * produce a responsive srcset. The product-image allowlist is enforced end to
 * end: the API rejects non-allowlisted hosts, the production CSP img-src
 * (lib/security-headers.ts) blocks any URL outside the same allowlist, and
 * the optimizer itself only serves allowlisted hosts. An off-allowlist URL can
 * therefore no longer render raw — the blocked request fires onError and the
 * onBroken placeholder shows. `unoptimized` remains as the last guard so a URL
 * that still reaches the browser (e.g. dev's Report-Only CSP) skips the
 * optimizer's remotePatterns rejection instead of producing a 400.
 */
export default function CardImage(props: { src: string; alt: string; onBroken: () => void }) {
  return (
    <Image
      className="card-img"
      src={props.src}
      alt={props.alt}
      fill
      sizes="(max-width: 640px) 90vw, 25vw"
      unoptimized={!isOptimizableImageUrl(props.src)}
      onError={props.onBroken}
    />
  );
}
