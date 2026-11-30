import { useState } from 'react';
import { useI18n } from '../lib/i18n';
import { useModalA11y } from '../lib/useModalA11y';

interface Props {
  /** The prompt text (window.prompt's message) — also the dialog's name. */
  title: string;
  defaultValue?: string;
  confirmLabel?: string;
  /** Resolves with the entered string; Cancel/Escape resolves null. */
  onSubmit: (value: string) => void;
  onCancel: () => void;
}

/**
 * AUD-C1-044: styled in-app replacement for window.prompt. Mirrors
 * window.prompt's contract (string on OK, null on cancel) while honoring the
 * dashboard's dialog a11y (role=dialog, aria-modal, focus trap, Escape,
 * focus restore) and the active theme/lang.
 */
export default function PromptDialog({ title, defaultValue, confirmLabel, onSubmit, onCancel }: Props) {
  const { t } = useI18n();
  const [value, setValue] = useState(defaultValue ?? '');
  const ref = useModalA11y<HTMLFormElement>(onCancel);

  return (
    <div
      className="dialog-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <form
        ref={ref}
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="prompt-dialog-title"
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit(value);
        }}
      >
        <div className="dialog-head">
          <span id="prompt-dialog-title" className="dialog-title">
            {title}
          </span>
        </div>
        <input
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value)}
          aria-label={title}
        />
        <div className="row2">
          <button type="button" className="btn small ghost" onClick={onCancel}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn">
            {confirmLabel ?? t('common.confirm')}
          </button>
        </div>
      </form>
    </div>
  );
}
