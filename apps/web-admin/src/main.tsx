// AUD-C1-035 (accepted limitation): the platform-admin console is intentionally
// English-only — its sole operator is the platform owner, so no en/ur
// dictionary pair (unlike web-dashboard/storefront/mobile) is wired here.
// See README "Language policy" before adding any i18n layer.
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { ErrorBoundary } from './lib/ErrorBoundary'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)
