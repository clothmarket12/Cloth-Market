// In-app modal replacements for native confirm()/prompt() (cycle-3 deferral).
// Native dialogs block the tab and break the admin theme; these keep the
// exact semantics the call sites rely on (resolve with boolean / string|null).
import { useModalA11y } from './useModalA11y';

export default function ConfirmModal(props: {
  message: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const ref = useModalA11y<HTMLDivElement>(props.onCancel);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && props.onCancel()}>
      <div ref={ref} className="modal-card" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title">
        <h3 id="confirm-title">Confirm action</h3>
        <p>{props.message}</p>
        <div className="modal-actions">
          <button type="button" className="btn small ghost" onClick={props.onCancel}>
            Cancel
          </button>
          <button type="button" className="btn small" onClick={props.onConfirm}>
            Confirm
          </button>
        </div>
      </div>
    </div>
  );
}
