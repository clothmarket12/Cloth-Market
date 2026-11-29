// dash-14: the shared destructive-confirmation dialog — alertdialog role,
// Escape close, Tab trap, auto-focused Cancel, focus restore to the trigger.
// (No jest-dom in this suite — focus/disabled are asserted via plain DOM.)
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../lib/i18n';
import ConfirmDialog from '../ConfirmDialog';

afterEach(() => cleanup());

function renderDialog(overrides: Partial<Parameters<typeof ConfirmDialog>[0]> = {}) {
  const props = {
    title: 'Delete zone?',
    message: 'This cannot be undone.',
    confirmLabel: 'Yes, delete',
    onConfirm: vi.fn(),
    onCancel: vi.fn(),
    ...overrides
  };
  render(
    <I18nProvider>
      <ConfirmDialog {...props} />
    </I18nProvider>
  );
  return props;
}

describe('ConfirmDialog (dash-14)', () => {
  it('renders as an alertdialog with the title and message', () => {
    renderDialog();
    const dialog = screen.getByRole('alertdialog', { name: 'Delete zone?' });
    expect(dialog).toBeTruthy();
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(screen.getByText('This cannot be undone.')).toBeTruthy();
  });

  it('auto-focuses the Cancel button', () => {
    renderDialog();
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    expect(document.activeElement).toBe(cancel);
  });

  it('traps Tab focus inside the dialog (wrap edges)', () => {
    renderDialog();
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    const confirm = screen.getByRole('button', { name: 'Yes, delete' });
    // Tab on the last control wraps back to the first (the browser moves
    // focus natively between the two; the trap only fixes the edges).
    confirm.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(cancel);
    // Shift+Tab on the first control wraps to the last.
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(confirm);
    // Focus escaping the dialog (e.g. programmatic) is pulled back on Tab.
    document.body.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(cancel);
  });

  it('confirms via the confirm button', () => {
    const props = renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete' }));
    expect(props.onConfirm).toHaveBeenCalledTimes(1);
  });

  it('returns focus to the trigger after close', () => {
    const trigger = document.createElement('button');
    document.body.appendChild(trigger);
    trigger.focus();
    expect(document.activeElement).toBe(trigger);
    renderDialog();
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    expect(document.activeElement).toBe(cancel);
    cleanup();
    expect(document.activeElement).toBe(trigger);
    document.body.removeChild(trigger);
  });

  it('disables both buttons while busy', () => {
    renderDialog({ busy: true });
    expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Yes, delete' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
