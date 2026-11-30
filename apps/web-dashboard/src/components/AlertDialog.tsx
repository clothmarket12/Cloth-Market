import { useI18n } from '../lib/i18n';
import { useModalA11y } from '../lib/useModalA11y';

interface Props {
  title: string;
  message: string;
  onClose: () => void;
}

/**
 * AUD-C1-044: styled in-app replacement for window.alert (a non-blocking
 * notice with one OK button). Shares the dialog a11y semantics with
 * ConfirmDialog/PromptDialog.
 */
export default function AlertDialog({ title, message, onClose }: Props) {
  const { t } = useI18n();
  const ref = useModalA11y<HTMLDivElement>(onClose);

  return (
    <div
      className="dialog-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div ref={ref} className="dialog" role="alertdialog" aria-modal="true" aria-label={title}>
        <div className="dialog-head">
          <span className="dialog-title">{title}</span>
        </div>
        <p>{message}</p>
        <div className="row2">
          <button type="button" className="btn" autoFocus onClick={onClose}>
            {t('common.ok')}
          </button>
        </div>
      </div>
    </div>
  );
}
