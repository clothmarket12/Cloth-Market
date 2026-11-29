import { useState } from 'react';
import { useModalA11y } from './useModalA11y';

export default function PromptModal(props: {
  message: string;
  defaultValue?: string;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(props.defaultValue ?? '');
  const ref = useModalA11y<HTMLFormElement>(props.onCancel);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && props.onCancel()}>
      <form
        ref={ref}
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="prompt-title"
        onSubmit={(e) => {
          e.preventDefault();
          props.onSubmit(value);
        }}
      >
        <h3 id="prompt-title">Input required</h3>
        <p>{props.message}</p>
        <input
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value)}
          aria-label="Input value"
        />
        <div className="modal-actions">
          <button type="button" className="btn small ghost" onClick={props.onCancel}>
            Cancel
          </button>
          <button type="submit" className="btn small">
            OK
          </button>
        </div>
      </form>
    </div>
  );
}
