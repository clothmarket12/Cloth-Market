// DEV-011 (6.23): in-process HTTP metrics — zero-dependency counters exposed
// in Prometheus text format behind the METRICS_ENABLED gate. Deliberately NOT
// the OpenTelemetry SDK: counters are cheap to record on every request, and
// the OTel SDK is adopted only once a collector endpoint exists (6.23
// recommendedDecision). Counters are per-process by design; a multi-instance
// deployment aggregates them at the Prometheus scrape layer.

export interface MetricsSnapshot {
  requestsTotal: number;
  inFlight: number;
  status4xx: number;
  status5xx: number;
  byRoute: Record<string, number>;
}

const counters = {
  requestsTotal: 0,
  inFlight: 0,
  status4xx: 0,
  status5xx: 0
};
const byRoute = new Map<string, number>();

/** METRICS_ENABLED=true serves GET /api/v1/metrics; anything else hides it (404). */
export function isMetricsEnabled(): boolean {
  return process.env.METRICS_ENABLED === 'true';
}

// UUID path segments (and bare numeric segments) collapse to :id so the
// per-route counter stays bounded instead of minting a series per resource.
const UUID_SEGMENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUMERIC_SEGMENT = /^\d+$/;
// AUD-C2-033 / AUD-C3-030: order/invoice/credit-note/RMA numbers are
// per-resource identifiers. Generalize the prefix to any 2-8 uppercase letters
// so a tenant-configurable invoice_prefix (F-055) is collapsed too, rather than
// only the built-in ORD/INV/CRN/RMA/ADJ.
const DOC_NUMBER_SEGMENT = /^[A-Z]{2,8}-\d{4}-\d{6}$/i;
const MD5_SEGMENT = /^[0-9a-f]{32}$/i;
// AUD-C3-030 / AUD-C4-028: public storefront routes live at /s/<slug>/... and
// are fully unauthenticated. Without collapsing the slug the byRoute map
// mints one series per slug an anonymous requester invents (the
// requestFinished hook fires on every response, including 404s). Collapse
// POSITIONALLY — any non-empty segment immediately after 's' — instead of
// matching the raw segment against a DNS-label regex: percent-encoded
// (demo%2dshop), unicode (d%C3%A9mo) and encoded-slash variants bypassed the
// regex and each minted a distinct series.
export function normalizeRoutePath(path: string): string {
  const clean = (path ?? '').split('?')[0];
  const segments = clean.split('/');
  // AUD-C5-008: Express matches routes case-insensitively by default, so
  // '/S/...' and '/%73/...' reach the same handler as '/s/...' — decode each
  // segment (guarded) and run the positional check on the DECODED forms so
  // encoded variants collapse too.
  const decodedSegments = segments.map((seg) => {
    try {
      return decodeURIComponent(seg);
    } catch {
      return seg;
    }
  });
  return decodedSegments
    .map((decoded, i) => {
      // The slug occupies the /s/ position (decodedSegments[i-1] is 's',
      // case-insensitive). Any non-empty segment there is treated as a slug —
      // checking it first so a numeric/uuid-looking slug is not mistaken for
      // :id.
      if (i > 0 && decodedSegments[i - 1].toLowerCase() === 's' && decoded !== '') return ':slug';
      return UUID_SEGMENT.test(decoded) || NUMERIC_SEGMENT.test(decoded) || DOC_NUMBER_SEGMENT.test(decoded) || MD5_SEGMENT.test(decoded)
        ? ':id'
        : decoded;
    })
    .join('/');
}

export function requestStarted(): void {
  counters.inFlight += 1;
}

export function requestFinished(method: string, path: string, statusCode: number): void {
  counters.inFlight = Math.max(0, counters.inFlight - 1);
  counters.requestsTotal += 1;
  if (statusCode >= 500) counters.status5xx += 1;
  else if (statusCode >= 400) counters.status4xx += 1;
  const key = String(method ?? 'GET').toUpperCase() + ' ' + normalizeRoutePath(path);
  // AUD-C5-007: normalization collapses the known shapes, but any OTHER
  // free-form segment (and every unmatched 404 path) still mints its own
  // series — an anonymous requester can grow this map without bound. Cap
  // the series count and fold overflow into a catch-all bucket.
  if (byRoute.has(key) || byRoute.size < 1000) {
    byRoute.set(key, (byRoute.get(key) ?? 0) + 1);
  } else {
    byRoute.set('<other>', (byRoute.get('<other>') ?? 0) + 1);
  }
}

/** Read-only snapshot (used by tests and the renderer). */
export function getMetricsSnapshot(): MetricsSnapshot {
  return {
    requestsTotal: counters.requestsTotal,
    inFlight: counters.inFlight,
    status4xx: counters.status4xx,
    status5xx: counters.status5xx,
    byRoute: Object.fromEntries([...byRoute.entries()].sort((a, b) => a[0].localeCompare(b[0])))
  };
}

// Prometheus label values escape backslash, double quote and newline.
function escapeLabelValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

/** Prometheus text exposition format (version 0.0.4). */
export function renderMetrics(): string {
  const snap = getMetricsSnapshot();
  const lines = [
    '# HELP clothmarket_http_requests_total Total HTTP requests handled by this API process.',
    '# TYPE clothmarket_http_requests_total counter',
    'clothmarket_http_requests_total ' + snap.requestsTotal,
    '# HELP clothmarket_http_requests_in_flight Requests currently being processed.',
    '# TYPE clothmarket_http_requests_in_flight gauge',
    'clothmarket_http_requests_in_flight ' + snap.inFlight,
    '# HELP clothmarket_http_responses_4xx_total Responses with a 4xx status code.',
    '# TYPE clothmarket_http_responses_4xx_total counter',
    'clothmarket_http_responses_4xx_total ' + snap.status4xx,
    '# HELP clothmarket_http_responses_5xx_total Responses with a 5xx status code.',
    '# TYPE clothmarket_http_responses_5xx_total counter',
    'clothmarket_http_responses_5xx_total ' + snap.status5xx,
    '# HELP clothmarket_http_requests_by_route_total Requests per normalized route (path ids collapsed).',
    '# TYPE clothmarket_http_requests_by_route_total counter'
  ];
  for (const [route, count] of Object.entries(snap.byRoute)) {
    lines.push('clothmarket_http_requests_by_route_total{route="' + escapeLabelValue(route) + '"} ' + count);
  }
  return lines.join('\n') + '\n';
}
