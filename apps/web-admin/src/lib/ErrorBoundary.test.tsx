// AUD-C1-041: the admin ErrorBoundary renders a recovery card instead of a
// blank page, and its Sign out action clears the stored admin session.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from './ErrorBoundary';

// TS2786 guard: a component that throws must return `never`.
function Bomb(): never {
  throw new Error('kaboom');
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

describe('ErrorBoundary (AUD-C1-041)', () => {
  it('renders the fallback card when a child throws', () => {
    render(
      <ErrorBoundary>
        <Bomb />
      </ErrorBoundary>
    );
    expect(screen.getByText('Something went wrong')).toBeTruthy();
    expect(screen.getByText(/kaboom/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
  });

  it('clears the stored admin session when Sign out is clicked', () => {
    localStorage.setItem('cm-admin-token', 'stale');
    sessionStorage.setItem('cm-admin-refresh', 'rt');
    render(
      <ErrorBoundary>
        <Bomb />
      </ErrorBoundary>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(localStorage.getItem('cm-admin-token')).toBeNull();
    expect(sessionStorage.getItem('cm-admin-refresh')).toBeNull();
  });
});
