// adm-10: create/edit form for the admin plan catalogue (POST/PATCH /admin/plans).
// Inputs are rupees and percent; the request body carries paisa and basis
// points so it satisfies AdminPlanDto exactly. onSave returns an error string
// on failure (modal stays open) or null on success (App closes it).
// Review folds: blank price/limit inputs are rejected (Number('') === 0 must
// never silently create a 0-paisa plan or 0-limits). In no-database dev mode
// the toggle does not persist (in-memory catalogue stays active-only) — the
// server-side listAllPlans is DB-backed in all real deployments.
import { useState } from 'react';
import { toHundredths } from '../lib/decimal';
import type { Plan } from '../types';
import { useModalA11y } from './useModalA11y';

export default function PlanFormModal(props: {
  plan: Plan | null;
  onSave: (body: Record<string, unknown>) => Promise<string | null>;
  onCancel: () => void;
}) {
  const init = props.plan;
  const [name, setName] = useState(init?.name ?? '');
  const [monthlyRs, setMonthlyRs] = useState(init ? String(init.monthlyPricePaisa / 100) : '');
  const [yearlyRs, setYearlyRs] = useState(init ? String(init.yearlyPricePaisa / 100) : '');
  const [commissionPct, setCommissionPct] = useState(init ? String(init.commissionBps / 100) : '0');
  const [capRs, setCapRs] = useState(
    init && init.commissionCapPaisa != null ? String(init.commissionCapPaisa / 100) : ''
  );
  const [products, setProducts] = useState(String(init?.limits?.products ?? 500));
  const [staff, setStaff] = useState(String(init?.limits?.staff ?? 5));
  const [active, setActive] = useState(init?.active ?? true);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  // AUD-C1-043: shared modal a11y (focus trap, initial focus, Escape, focus
  // restore to the trigger) — replaces the hand-rolled Escape listener.
  const ref = useModalA11y<HTMLFormElement>(props.onCancel);

  const submit = async () => {
    const trimmed = name.trim();
    if (monthlyRs.trim() === '') {
      setFormError('Monthly price is required.');
      return;
    }
    if (yearlyRs.trim() === '') {
      setFormError('Yearly price is required.');
      return;
    }
    if (products.trim() === '') {
      setFormError('Product limit is required.');
      return;
    }
    if (staff.trim() === '') {
      setFormError('Staff limit is required.');
      return;
    }
    // dash-10 review fix: Number('') === 0 — a cleared commission field must
    // never silently zero an existing plan's commission_bps.
    if (commissionPct.trim() === '') {
      setFormError('Commission is required.');
      return;
    }
    // AUD-C2-027: convert rupees/percent text straight to integer paisa/bps via
    // decimal-string parsing — never a float multiply (see lib/decimal.ts).
    const monthlyPaisa = toHundredths(monthlyRs);
    const yearlyPaisa = toHundredths(yearlyRs);
    const commissionBps = toHundredths(commissionPct);
    const capPaisa = capRs.trim() === '' ? null : toHundredths(capRs);
    const productLimit = Number(products);
    const staffLimit = Number(staff);
    if (!trimmed) {
      setFormError('Plan name is required.');
      return;
    }
    if (!Number.isFinite(monthlyPaisa) || monthlyPaisa < 0) {
      setFormError('Monthly price must be a non-negative number.');
      return;
    }
    if (!Number.isFinite(yearlyPaisa) || yearlyPaisa < 0) {
      setFormError('Yearly price must be a non-negative number.');
      return;
    }
    if (!Number.isFinite(commissionBps) || commissionBps < 0 || commissionBps > 10_000) {
      setFormError('Commission must be between 0 and 100%.');
      return;
    }
    if (capPaisa !== null && (!Number.isFinite(capPaisa) || capPaisa < 0)) {
      setFormError('Commission cap must be empty or a non-negative number.');
      return;
    }
    if (!Number.isInteger(productLimit) || productLimit < 0) {
      setFormError('Product limit must be a whole number 0 or more.');
      return;
    }
    if (!Number.isInteger(staffLimit) || staffLimit < 0) {
      setFormError('Staff limit must be a whole number 0 or more.');
      return;
    }
    setFormError('');
    setSaving(true);
    const err = await props.onSave({
      name: trimmed,
      monthly_price_paisa: monthlyPaisa,
      yearly_price_paisa: yearlyPaisa,
      commission_bps: commissionBps,
      commission_cap_paisa: capPaisa,
      // PATCH replaces the limits jsonb wholesale (COALESCE on the column), so
      // spread the existing object to preserve keys the form does not show.
      limits: { ...(init?.limits ?? {}), products: productLimit, staff: staffLimit },
      active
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
        aria-labelledby="plan-modal-title"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <h3 id="plan-modal-title">{init ? 'Edit plan' : 'New plan'}</h3>
        <div className="row2">
          <label>
            Plan name
            <input value={name} onChange={(e) => setName(e.target.value)} autoFocus />
          </label>
          <label>
            Monthly (Rs)
            <input inputMode="decimal" value={monthlyRs} onChange={(e) => setMonthlyRs(e.target.value)} />
          </label>
        </div>
        <div className="row2">
          <label>
            Yearly (Rs)
            <input inputMode="decimal" value={yearlyRs} onChange={(e) => setYearlyRs(e.target.value)} />
          </label>
          <label>
            Commission (%)
            <input inputMode="decimal" value={commissionPct} onChange={(e) => setCommissionPct(e.target.value)} />
          </label>
        </div>
        <div className="row2">
          <label>
            Commission cap (Rs, optional)
            <input inputMode="decimal" value={capRs} onChange={(e) => setCapRs(e.target.value)} />
          </label>
          <label>
            Product limit
            <input inputMode="numeric" value={products} onChange={(e) => setProducts(e.target.value)} />
          </label>
          <label>
            Staff limit
            <input inputMode="numeric" value={staff} onChange={(e) => setStaff(e.target.value)} />
          </label>
        </div>
        <label className="check">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
          Active (visible in the public catalogue)
        </label>
        {formError && <p className="error" role="alert">{formError}</p>}
        <div className="modal-actions">
          <button type="button" className="btn small ghost" onClick={props.onCancel}>
            Cancel
          </button>
          <button type="submit" className="btn small" disabled={saving}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </form>
    </div>
  );
}
