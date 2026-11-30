import { useEffect, useRef } from 'react';

/**
 * AUD-C1-044: shared modal accessibility for the dashboard dialogs — first
 * control focused on open, Escape closes, Tab trapped inside the dialog (and
 * pulled back if focus escapes), focus restored to the pre-modal trigger on
 * close. Mirrors the admin console's modals/useModalA11y semantics and the
 * hand-rolled behavior ConfirmDialog shipped with dash-14.
 */
export function useModalA11y<T extends HTMLElement>(onClose: () => void) {
  const ref = useRef<T>(null);
  // Capture the trigger during RENDER: by the time effects run React has
  // already applied the dialog's autoFocus, which would otherwise become the
  // "trigger" to restore focus to on close.
  const triggerRef = useRef<HTMLElement | null>(
    typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null
  );
  const onCloseRef = useRef(onClose);
  // Keep the latest onClose without re-subscribing the keydown listener (the
  // trigger is captured once at mount, so is the handler identity). Writing
  // the ref in an effect (not during render) keeps this render-pure.
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const node = ref.current;
    const trigger = triggerRef.current;
    const focusables = () =>
      Array.from(
        node?.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
        ) ?? []
      ).filter((el) => !el.hasAttribute('disabled'));
    focusables()[0]?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab' || !node) return;
      const els = focusables();
      if (els.length === 0) return;
      const first = els[0];
      const last = els[els.length - 1];
      const active = document.activeElement;
      if (event.shiftKey) {
        if (active === first || !node.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !node.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      trigger?.focus();
    };
  }, []);

  return ref;
}
