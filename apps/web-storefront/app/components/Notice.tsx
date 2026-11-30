import type { CSSProperties, ReactNode } from 'react';

export type NoticeKind = 'info' | 'ok' | 'warn' | 'err';

/**
 * SYS-UX-001 (WCAG 4.1.3 / 3.3.1): one shared asynchronous-feedback banner.
 * - role="alert"  → failures the customer must act on (assertive).
 * - role="status" → confirmations/progress (OTP sent, quote refreshed, cart
 *   count) announced politely.
 * The explicit aria-live mirrors the role (some AT only honours aria-live) and
 * aria-atomic reads the whole message, not just the changed text node.
 */
export default function Notice({
  kind = 'info',
  role = 'status',
  live,
  id,
  style,
  className,
  children
}: {
  kind?: NoticeKind;
  role?: 'alert' | 'status';
  live?: 'polite' | 'assertive';
  id?: string;
  style?: CSSProperties;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={'notice ' + kind + (className ? ' ' + className : '')}
      role={role}
      aria-live={live ?? (role === 'alert' ? 'assertive' : 'polite')}
      aria-atomic="true"
      id={id}
      style={style}
    >
      {children}
    </div>
  );
}

/**
 * SYS-UX-001: a visually-hidden polite live region for state that is rendered
 * elsewhere in the UI (e.g. the cart count in the header link).
 */
export function LiveStatus({ children }: { children: ReactNode }) {
  return (
    <span className="sr-only" aria-live="polite" aria-atomic="true">
      {children}
    </span>
  );
}
