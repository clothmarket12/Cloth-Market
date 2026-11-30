// AUD-C1-043: the plan/subscribe form modals share useModalA11y — initial
// focus, Escape close, and a real Tab trap (no focus escaping behind the
// backdrop), replacing their hand-rolled Escape listeners.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PlanFormModal from './PlanFormModal';
import SubscribeFormModal from './SubscribeFormModal';
import type { Shop } from '../types';

afterEach(() => cleanup());

const SHOP: Shop = {
  id: 'shop-1',
  slug: 'demo',
  name: 'Demo Clothing Store',
  city: 'Lahore',
  status: 'approved',
  planName: 'Pro',
  mrrPaisa: 0,
  suspendedReason: null,
  createdAt: '2026-11-01T00:00:00Z'
};

describe('PlanFormModal (AUD-C1-043)', () => {
  it('closes on Escape and traps Tab between its controls', () => {
    const onCancel = vi.fn();
    render(<PlanFormModal plan={null} onSave={async () => null} onCancel={onCancel} />);
    const dialog = screen.getByRole('dialog');
    const inputs = dialog.querySelectorAll<HTMLElement>('input, button');
    const first = inputs[0];
    const last = inputs[inputs.length - 1];
    // Initial focus lands on the first control (the plan name input).
    expect(document.activeElement).toBe(first);
    // Tab on the last control wraps to the first.
    last.focus();
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(document.activeElement).toBe(first);
    // Escape closes.
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('converts three-decimal rupees/percent to paisa/bps without float drift (AUD-C2-027)', async () => {
    const onSave = vi.fn().mockResolvedValue(null);
    render(<PlanFormModal plan={null} onSave={onSave} onCancel={() => {}} />);
    fireEvent.change(screen.getByLabelText('Plan name'), { target: { value: 'Pro' } });
    fireEvent.change(screen.getByLabelText('Monthly (Rs)'), { target: { value: '1.005' } });
    fireEvent.change(screen.getByLabelText('Yearly (Rs)'), { target: { value: '10.015' } });
    fireEvent.change(screen.getByLabelText('Commission (%)'), { target: { value: '1.005' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    // 1.005 * 100 rounds half-up to 101, not the float-drifted 100.
    expect(onSave.mock.calls[0][0]).toMatchObject({
      monthly_price_paisa: 101,
      yearly_price_paisa: 1002,
      commission_bps: 101
    });
  });
});

describe('useModalA11y focus containment (AUD-C2-028)', () => {
  it('pulls focus back into the modal when it has escaped to an outside control', () => {
    render(<PlanFormModal plan={null} onSave={async () => null} onCancel={() => {}} />);
    const dialog = screen.getByRole('dialog');
    // Simulate focus having escaped the dialog (e.g. Safari handing focus to
    // <body> after a click on the dialog's text) by focusing an outside button.
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    outside.focus();
    expect(dialog.contains(document.activeElement)).toBe(false);
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(dialog.contains(document.activeElement)).toBe(true);
    outside.remove();
  });
});

describe('SubscribeFormModal (AUD-C1-043)', () => {
  it('closes on Escape and traps Tab between its controls', () => {
    const onCancel = vi.fn();
    render(
      <SubscribeFormModal
        shop={SHOP}
        plans={[{ id: 'p-1', name: 'Pro', monthlyPricePaisa: 499000, yearlyPricePaisa: 4990000, commissionBps: 100, commissionCapPaisa: null, limits: {}, active: true }]}
        onSave={async () => null}
        onCancel={onCancel}
      />
    );
    const dialog = screen.getByRole('dialog');
    const controls = dialog.querySelectorAll<HTMLElement>('select, input, button');
    expect(document.activeElement).toBe(controls[0]);
    controls[controls.length - 1].focus();
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(document.activeElement).toBe(controls[0]);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
