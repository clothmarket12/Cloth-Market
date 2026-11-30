// AUD-C1-021: CSP violation report parsing for the same-origin collector
// (app/api/csp-report/route.ts). Only a whitelisted directive name is ever
// returned, so document/blocked URLs (which can carry query-string PII) are
// never written to logs.

const MAX_REPORTS = 5;
const DIRECTIVE = /^[a-z-]{1,48}$/i;

type ReportBody = {
  effectiveDirective?: unknown;
  violatedDirective?: unknown;
  'effective-directive'?: unknown;
  'violated-directive'?: unknown;
};

function collect(body: ReportBody): unknown[] {
  return [
    body.effectiveDirective,
    body.violatedDirective,
    body['effective-directive'],
    body['violated-directive']
  ];
}

/**
 * Extracts the violated directive from either wire format:
 * - report-to (CSP3): `[{ type: 'csp-violation', body: { effectiveDirective } }]`
 * - report-uri (legacy): `{ 'csp-report': { 'effective-directive' } }`
 * Returns null for malformed payloads or unrecognised directive names.
 */
export function readCspDirective(raw: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  const candidates: unknown[] = [];
  if (Array.isArray(parsed)) {
    for (const entry of parsed.slice(0, MAX_REPORTS)) {
      if (entry && typeof entry === 'object') {
        const body = (entry as { body?: unknown }).body;
        if (body && typeof body === 'object') candidates.push(...collect(body as ReportBody));
      }
    }
  } else if (parsed && typeof parsed === 'object') {
    const report = (parsed as { 'csp-report'?: unknown })['csp-report'];
    if (report && typeof report === 'object') candidates.push(...collect(report as ReportBody));
  }

  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    // A violated-directive can carry the full policy fragment ("img-src
    // 'self' ..."); keep only the directive name.
    const name = candidate.trim().split(/\s+/)[0];
    if (DIRECTIVE.test(name)) return name;
  }
  return null;
}
