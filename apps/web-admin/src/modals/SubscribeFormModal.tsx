// adm-12: subscribe form — plan select (ACTIVE plans only, no free-text
// lookup), cycle select (kills the silent invalid-cycle no-op), and a
// required reason whenever the shop currently holds an effective
// subscription (the reason is recorded in the audit log and on the retired
// row). Server errors keep the modal open (PlanFormModal pattern).
import { useState } from 'react';
import type { Plan, Shop } from '../types';
import { useModalA11y } from './useModalA11y';

export default function SubscribeFormModal(props: {
  shop: Shop;
  plans: Plan[];
  onSave: (body: { plan_id: string; cycle: 'monthly' | 'yearly'; reason?: string }) => Promise<string | null>;
  onCancel: () => void;
}) {
  const activePlans = props.plans.filter((p) => p.active);
  const needsReason = ['active', 'trial', 'dunning'].includes(props.shop.subscriptionStatus ?? '');
  const [planId, setPlanId] = useState(activePlans[0]?.id ?? '');
  const [cycle, setCycle] = useState<'monthly' | 'yearly'>(
    props.shop.subscriptionCycle === 'yearly' ? 'yearly' : 'monthly'
  );
  const [reason, setReason] = useState('');
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  // AUD-C1-043: shared modal a11y (focus trap, initial focus, Escape, focus
  // restore to the trigger) — replaces the hand-rolled Escape listener.
  const ref = useModalA11y<HTMLFormElement>(props.onCancel);

  const submit = async () => {
    if (!planId) {
      setFormError('Choose an active plan.');
      return;
    }
    if (needsReason && reason.trim() === '') {
      setFormError('A cancellation reason for the current subscription is required.');
      return;
    }
    setFormError('');
    setSaving(true);
    const err = await props.onSave({
      plan_id: planId,
      cycle,
      ...(needsReason ? { reason: reason.trim() } : {})
    });
    if (err) {
      setFormError(err);
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && props.onCancel()}>
      <form
        ref={ref}
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="subscribe-modal-title"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <h3 id="subscribe-modal-title">Subscribe {props.shop.name}</h3>
        <label>
          Plan
          <select value={planId} onChange={(e) => setPlanId(e.target.value)} autoFocus>
            {activePlans.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Cycle
          <select value={cycle} onChange={(e) => setCycle(e.target.value as 'monthly' | 'yearly')}>
            <option value="monthly">Monthly</option>
            <option value="yearly">Yearly</option>
          </select>
        </label>
        {needsReason && (
          <label>
            Cancellation reason for the current subscription (recorded in the audit log)
            <input value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
        )}
        {formError && <p className="error" role="alert">{formError}</p>}
        <div className="modal-actions">
          <button type="button" className="btn small ghost" onClick={props.onCancel}>
            Cancel
          </button>
          <button type="submit" className="btn small" disabled={saving}>
            {saving ? 'Saving…' : 'Subscribe'}
          </button>
        </div>
      </form>
    </div>
  );
}
