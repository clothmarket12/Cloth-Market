/* oxlint-disable react/only-export-components */
import { useEffect, useRef } from 'react';

// adm-21: shared modal accessibility — first control focused on open, Escape
// closes, Tab trapped, focus restored to the pre-modal trigger on close.
// Review fix: the pre-modal trigger is captured ONCE on mount and onClose is
// held in a ref, so a mid-modal re-render (e.g. a background refresh setting
// the error banner) can never re-capture a node INSIDE the modal and break
// the focus restore.
export function useModalA11y<T extends HTMLElement>(onClose: () => void) {
  const ref = useRef<T>(null);
  const prevRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const node = ref.current;
    const prev = (document.activeElement as HTMLElement | null) ?? null;
    prevRef.current = prev;
    const focusable = () =>
      Array.from(
        node?.querySelectorAll<HTMLElement>(
          'button, input, select, textarea, [href], [tabindex]:not([tabindex="-1"])'
        ) ?? []
      ).filter((el) => !el.hasAttribute('disabled'));
    focusable()[0]?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const els = focusable();
      if (els.length === 0) return;
      const first = els[0];
      const last = els[els.length - 1];
      const active = document.activeElement;
      // AUD-C2-028: also pull focus back when it has escaped the modal (e.g.
      // Safari hands focus to <body> after clicking the dialog's text), not
      // only when it sits on the first/last control.
      if (e.shiftKey) {
        if (active === first || !node?.contains(active)) {
          e.preventDefault();
          last.focus();
        }
      } else if (active === last || !node?.contains(active)) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      prevRef.current?.focus();
    };
  }, []);
  return ref;
}
