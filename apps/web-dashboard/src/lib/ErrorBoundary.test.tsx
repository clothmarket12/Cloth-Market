// dash-03: ErrorBoundary renders a recovery card instead of a blank screen.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from './i18n';
import { ErrorBoundary } from './ErrorBoundary';

// TS2786 guard: a component that throws must return `never` (never is
// assignable to ReactNode, void is not).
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
});

describe('ErrorBoundary (dash-03)', () => {
  it('renders the fallback card when a child throws', () => {
    render(
      <I18nProvider>
        <ErrorBoundary>
          <Bomb />
        </ErrorBoundary>
      </I18nProvider>
    );
    expect(screen.getByText('Something went wrong')).toBeTruthy();
    expect(screen.getByText(/kaboom/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
  });

  it('clears the stored session when Sign out is clicked in the fallback', () => {
    localStorage.setItem('cm-dashboard-token', 'stale');
    sessionStorage.setItem('cm-dashboard-refresh', 'rt');
    render(
      <I18nProvider>
        <ErrorBoundary>
          <Bomb />
        </ErrorBoundary>
      </I18nProvider>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(localStorage.getItem('cm-dashboard-token')).toBeNull();
    expect(sessionStorage.getItem('cm-dashboard-refresh')).toBeNull();
  });
});
