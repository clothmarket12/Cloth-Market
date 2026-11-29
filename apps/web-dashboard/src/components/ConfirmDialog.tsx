import { useEffect, useRef } from 'react';
import { useI18n } from '../lib/i18n';

interface Props {
  title: string;
  message: string;
  confirmLabel?: string;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

// dash-14: one shared confirmation pattern for destructive actions, mirroring
// the CatalogScreen archive dialog: role=alertdialog, aria-modal, Escape
// closes, Tab trapped, Cancel auto-focused, focus restored to the trigger.
export default function ConfirmDialog({ title, message, confirmLabel, busy, onConfirm, onCancel }: Props) {
  const { t } = useI18n();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLElement | null>(document.activeElement as HTMLElement | null);
  const onCancelRef = useRef(onCancel);
  // Keep the latest onCancel without re-subscribing the keydown listener
  // (the trigger ref is captured once at mount, so is the handler identity).
  useEffect(() => {
    onCancelRef.current = onCancel;
  }, [onCancel]);

  useEffect(() => {
    const dialog = dialogRef.current;
    // Capture the trigger once at mount (it never changes across the dialog's
    // lifetime); the cleanup restores focus to it.
    const trigger = triggerRef.current;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onCancelRef.current();
        return;
      }
      if (event.key !== 'Tab' || !dialog) return;
      const focusables = dialog.querySelectorAll<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
      );
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (event.shiftKey) {
        if (active === first || !dialog.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !dialog.contains(active)) {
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

  return (
    <div
      className="dialog-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div ref={dialogRef} className="dialog" role="alertdialog" aria-modal="true" aria-label={title} tabIndex={-1}>
        <div className="dialog-head">
          <span className="dialog-title">{title}</span>
        </div>
        <p>{message}</p>
        <div className="row2">
          <button type="button" className="btn small ghost" autoFocus disabled={busy} onClick={onCancel}>
            {t('common.cancel')}
          </button>
          <button type="button" className="btn danger" disabled={busy} onClick={onConfirm}>
            {confirmLabel ?? t('common.confirm')}
          </button>
        </div>
      </div>
    </div>
  );
}
