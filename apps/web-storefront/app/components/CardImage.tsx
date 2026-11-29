import Image from 'next/image';
import { isOptimizableImageUrl } from '@/lib/image-host';

/**
 * Product image through the Next image pipeline (cms-017): fill + sizes
 * produce a responsive srcset. URLs outside the optimizer allowlist render
 * unoptimized (raw URL, same behaviour as the old <img>) because the product
 * DTO accepts any http/https host. onBroken keeps the existing placeholder
 * fallback.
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
