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
// AUD-C2-033: order/invoice/credit-note/RMA numbers and md5-shaped tokens
// (track/by-token) are also per-resource identifiers — collapse them so the
// public tracking routes do not create unbounded metrics cardinality.
const DOC_NUMBER_SEGMENT = /^(ORD|INV|CRN|RMA|ADJ)-\d{4}-\d{6}$/i;
const MD5_SEGMENT = /^[0-9a-f]{32}$/i;

export function normalizeRoutePath(path: string): string {
  const clean = (path ?? '').split('?')[0];
  return clean
    .split('/')
    .map((seg) =>
      UUID_SEGMENT.test(seg) || NUMERIC_SEGMENT.test(seg) || DOC_NUMBER_SEGMENT.test(seg) || MD5_SEGMENT.test(seg)
        ? ':id'
        : seg
    )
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
  byRoute.set(key, (byRoute.get(key) ?? 0) + 1);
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
