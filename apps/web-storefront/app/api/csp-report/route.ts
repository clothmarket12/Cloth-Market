// AUD-C1-021: minimal same-origin CSP violation collector. Both the
// `report-uri /api/csp-report` and `report-to csp` directives (see
// lib/security-headers.ts) post here. Reports are capped, reduced to a
// whitelisted directive name, and never stored.
import type { NextRequest } from 'next/server';
import { readCspDirective } from '@/lib/csp-report';

// Keep in step with the cap documented in the collector note.
export const MAX_REPORT_BYTES = 16 * 1024;

const NO_CONTENT = { status: 204, headers: { 'Cache-Control': 'no-store' } } as const;

export async function POST(request: NextRequest) {
  // Reject oversized reports from their declared length before buffering; a
  // missing/lying Content-Length is bounded by the slice below.
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > MAX_REPORT_BYTES) {
    return new Response(null, NO_CONTENT);
  }
  const body = (await request.text()).slice(0, MAX_REPORT_BYTES);
  const directive = readCspDirective(body);
  if (directive) console.warn(`[csp-report] ${directive}`);
  // Always 204: reporting must never influence page behaviour or trigger
  // browser retry loops on malformed payloads.
  return new Response(null, NO_CONTENT);
}
