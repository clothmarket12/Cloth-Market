import { OPTIMIZABLE_IMAGE_ORIGINS } from './image-host';

// cms-011: baseline response security headers for every storefront route.
// SYS4-SEC-005: the CSP is now ENFORCED in production (Content-Security-Policy)
// so the guest-PII / order-tracking surface gets real blocking for
// default-src/connect-src/form-action/base-uri/object-src/frame-ancestors
// instead of report-only telemetry. Development stays Report-Only because
// `next dev` serves over http://localhost and its Fast-Refresh WebSocket
// (ws://localhost) is not in connect-src — enforcing there would break HMR.
// 'unsafe-inline' remains in script-src/style-src because the static/ISR
// contract emits inline bootstrap scripts and React inline style attributes;
// removing it requires per-request nonces (Next 16 forces dynamic rendering),
// which would regress the Phase 4 ISR/static contract (4.15, 4.24, 4.25) and
// is deferred to a deliberate nonce-migration pass. AUD-C1-021: violations
// are delivered — `report-uri` (universal) and `report-to csp` (CSP3, driven
// by the Reporting-Endpoints header) point at the collector in
// app/api/csp-report/route.ts, and report-uri/report-to keep working on an
// enforced policy (blocked violations are still reported). frame-ancestors
// enforcement is doubled by X-Frame-Options: DENY.

// AUD-C1-021: collector route served by this app (relative to the document
// origin). Kept relative so the header is valid on every deployment host.
export const CSP_REPORT_PATH = '/api/csp-report';

const API_ORIGIN = (process.env.NEXT_PUBLIC_API_BASE ?? 'http://localhost:3000/api/v1')
  .replace(/\/api\/v1\/?$/, '');
// SYS3-SEC-006: derive img-src from the single optimizer allowlist (the same
// OPTIMIZABLE_IMAGE_ORIGINS CardImage and next.config.images.remotePatterns
// use) so promoting the Report-Only CSP to enforced cannot block local-media
// images served from the API/media origin. The two lists can no longer drift.
const IMG_ORIGINS = OPTIMIZABLE_IMAGE_ORIGINS.map((o) => `${o.protocol}://${o.hostname}`);

export function securityHeaders() {
  const isDev = process.env.NODE_ENV === 'development';
  const csp = [
    "default-src 'self'",
    // SYS4-SEC-005: Next's app router ships the RSC bootstrap as INLINE
    // <script> blocks, which cannot be nonced from middleware, so
    // script-src-elem keeps 'unsafe-inline'. The primary XSS vector — inline
    // event handlers and javascript: URLs — is killed by
    // script-src-attr 'none'; style ATTRIBUTES remain allowed (React renders
    // them) while <style> tags are self-only. The nonce migration stays a
    // documented follow-up (see DECISIONS_AND_ASSUMPTIONS.md).
    `script-src-elem 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ''}`,
    "script-src-attr 'none'",
    "style-src-elem 'self' 'unsafe-inline'",
    "style-src-attr 'unsafe-inline'",
    `img-src 'self' data: blob: ${IMG_ORIGINS.join(' ')}`,
    "font-src 'self'",
    `connect-src 'self' ${API_ORIGIN}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    // Inert under Report-Only (CSP3 non-fetch directive) but active once
    // enforced in production; a no-op on the already-HTTPS host.
    'upgrade-insecure-requests',
    // AUD-C1-021: deliver violations to the same-origin collector. report-uri
    // covers non-Chromium engines; report-to covers CSP3 user agents that
    // resolve the group via the Reporting-Endpoints response header below.
    `report-uri ${CSP_REPORT_PATH}`,
    'report-to csp'
  ].join('; ');
  return [
    {
      source: '/:path*',
      headers: [
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        { key: 'X-Frame-Options', value: 'DENY' },
        { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
        // AUD-C1-021: names the `csp` group referenced by report-to.
        { key: 'Reporting-Endpoints', value: `csp="${CSP_REPORT_PATH}"` },
        // SYS4-SEC-005: enforce in production; keep Report-Only in dev so HMR
        // (ws://localhost) is not blocked.
        { key: isDev ? 'Content-Security-Policy-Report-Only' : 'Content-Security-Policy', value: csp }
      ]
    }
  ];
}
