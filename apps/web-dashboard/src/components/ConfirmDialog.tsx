import { useI18n } from '../lib/i18n';
import { useModalA11y } from '../lib/useModalA11y';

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
  // AUD-C1-044: the trap/Escape/restore logic now lives in the shared hook so
  // ConfirmDialog, PromptDialog and AlertDialog behave identically.
  const dialogRef = useModalA11y<HTMLDivElement>(onCancel);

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
