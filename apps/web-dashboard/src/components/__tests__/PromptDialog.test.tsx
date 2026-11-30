// AUD-C1-044: PromptDialog/AlertDialog replace window.prompt/window.alert with
// themed, keyboard-accessible dialogs (same string/null contract as prompt).
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../lib/i18n';
import PromptDialog from '../PromptDialog';
import AlertDialog from '../AlertDialog';

afterEach(() => cleanup());

describe('PromptDialog (AUD-C1-044)', () => {
  it('pre-fills the default, submits the typed value, and traps Escape as cancel', () => {
    const onSubmit = vi.fn();
    const onCancel = vi.fn();
    render(
      <I18nProvider>
        <PromptDialog title="Courier (tcs / leopard / self):" defaultValue="tcs" onSubmit={onSubmit} onCancel={onCancel} />
      </I18nProvider>
    );
    const dialog = screen.getByRole('dialog', { name: 'Courier (tcs / leopard / self):' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    const input = screen.getByRole('textbox', {
      name: 'Courier (tcs / leopard / self):'
    }) as HTMLInputElement;
    expect(input.value).toBe('tcs');
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: 'leopard' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(onSubmit).toHaveBeenCalledWith('leopard');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('cancels from the Cancel button (resolves null at the call site)', () => {
    const onCancel = vi.fn();
    render(
      <I18nProvider>
        <PromptDialog title="Tracking number:" onSubmit={vi.fn()} onCancel={onCancel} />
      </I18nProvider>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe('AlertDialog (AUD-C1-044)', () => {
  it('renders an alertdialog with the message and closes via OK', () => {
    const onClose = vi.fn();
    render(
      <I18nProvider>
        <AlertDialog title="Pickup OTP" message="Pickup code issued: 4821." onClose={onClose} />
      </I18nProvider>
    );
    const dialog = screen.getByRole('alertdialog', { name: 'Pickup OTP' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(screen.getByText('Pickup code issued: 4821.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
