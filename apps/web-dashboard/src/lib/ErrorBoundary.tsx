import { Component, type ReactNode } from 'react';
import { clearSession } from './api';
import { useI18n } from './i18n';

// dash-03: crash boundary around the whole shell. A render crash shows a
// recovery card instead of a blank page; "Sign out" clears the stored session
// first so the next boot lands on the login screen.

function Fallback({ error }: { error: Error }) {
  const { t } = useI18n();
  return (
    <div className="shell">
      <main className="content">
        <div className="card" style={{ maxWidth: 480, margin: '40px auto' }}>
          <h3>{t('app.errorTitle')}</h3>
          <p className="muted">{t('app.errorHint')}</p>
          <p className="error">{String(error.message ?? error)}</p>
          <div className="row2" style={{ marginTop: 12 }}>
            <button type="button" className="btn" onClick={() => window.location.reload()}>
              {t('app.errorReload')}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                clearSession();
                window.location.reload();
              }}
            >
              {t('app.errorSignOut')}
            </button>
          </div>
        </div>
      </main>
    </div>
  );
}

export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error): { error: Error | null } {
    return { error };
  }

  render() {
    if (this.state.error) return <Fallback error={this.state.error} />;
    return this.props.children;
  }
}
