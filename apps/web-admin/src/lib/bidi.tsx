import type { ReactElement, ReactNode } from 'react';

/**
 * SYS4-ADM-003: bidirectional isolation for user-supplied text in the admin
 * console. The operator chrome is English (LTR), but the data it renders —
 * shop names, customer names, suspension reasons, report reasons, phone
 * numbers, addresses — is authored by an Urdu/RTL merchant base. Without
 * isolation, an RTL run inside a fixed LTR document can scramble digit runs
 * and phone numbers. `<bdi>` isolates the direction of each value so embedded
 * RTL text renders correctly without affecting the surrounding LTR chrome.
 * Mirrors apps/web-dashboard/src/lib/bidi.tsx.
 */
export function Bdi({ children }: { children: ReactNode }): ReactElement {
  return <bdi>{children}</bdi>;
}
