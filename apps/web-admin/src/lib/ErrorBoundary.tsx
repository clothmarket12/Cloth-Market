import { Component, type ReactNode } from 'react';
import { clearAdminSession } from './session';

// AUD-C1-041: crash boundary around the whole admin console (ported from the
// dashboard's dash-03 boundary). A render crash in any tab shows a recovery
// card instead of a blank page; "Sign out" clears the stored session first so
// the next boot lands on the login screen. English-only by policy (AUD-C1-035).

function Fallback({ error }: { error: Error }) {
  return (
    <div className="shell">
      <main className="content">
        <div className="card" style={{ maxWidth: 480, margin: '40px auto' }} role="alert">
          <h3>Something went wrong</h3>
          <p className="muted">An unexpected error occurred while rendering the admin console.</p>
          <p className="error">{String(error.message ?? error)}</p>
          <div className="row2" style={{ marginTop: 12 }}>
            <button type="button" className="btn" onClick={() => window.location.reload()}>
              Reload
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                clearAdminSession();
                window.location.reload();
              }}
            >
              Sign out
            </button>
          </div>
        </div>
      </main>
    </div>
  );
}

export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: unknown): { error: Error } {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  render() {
    if (this.state.error) return <Fallback error={this.state.error} />;
    return this.props.children;
  }
}
