import type { ReactElement, ReactNode } from 'react';

/**
 * Bidi-safe wrapper: renders children inside `<bdi>` so prices, SKUs, phone
 * numbers and other directionally-neutral data stay left-to-right inside
 * right-to-left (Urdu) layouts.
 */
export function Ltr({ children }: { children: ReactNode }): ReactElement {
  return <bdi>{children}</bdi>;
}
