// AUD-C1-043: the plan/subscribe form modals share useModalA11y — initial
// focus, Escape close, and a real Tab trap (no focus escaping behind the
// backdrop), replacing their hand-rolled Escape listeners.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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
